import { Notice, editorInfoField, type Plugin } from "obsidian";
import { Prec, Transaction, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

import { mediaKindOf, readEmbedRow } from "../format/v2.ts";
import { lineChangeEdit } from "../commands/plans.ts";
import { writeBlockEdits } from "../layout/writeBack.ts";
import { reportWriteError, t } from "../view/messages.ts";
import { fileOfEditor } from "../view/obsidianInternals.ts";
import { planWrap, type SingleImageDefaults } from "./insertion.ts";

const WINDOW_MS = 10_000;
/** Files dragged from Obsidian's own file list are inserted right away. */
const INTERNAL_WINDOW_MS = 2_000;
const INTERNAL_SETTLE_MS = 300;

interface Pending {
  /** Embeds to wait for; null when the drop doesn't say, as with files from Obsidian's file list. */
  expected: number | null;
  seen: number;
  /** Start of each inserted embed line, kept mapped through later changes. */
  positions: number[];
  deadline: number;
  view: EditorView;
  timer: number | null;
}

/** Only a contiguous paste consisting entirely of complete image lines can be wrapped. */
function pastedImageLines(tr: Transaction): number[] {
  const lines: number[] = [];
  let changes = 0;
  tr.changes.iterChanges((_fromA, _toA, from, _to, inserted) => {
    if (++changes > 1) return;
    const first = tr.newDoc.lineAt(from).number;
    for (let i = 1; i <= inserted.lines; i++) {
      const text = inserted.line(i).text;
      if (!text.trim()) continue;
      const line = first + i - 1;
      // A pre-existing embed on either side must not become part of the new layout.
      if (!text.startsWith("![") || tr.newDoc.line(line).text !== text
        || !readEmbedRow(text, line - 1, true)?.every(embed => embed.kind === "image")) {
        lines.length = 0;
        return;
      }
      lines.push(line - 1);
    }
  });
  return changes === 1 ? lines : [];
}

/**
 * Automatic conversion. How Obsidian inserts dropped and pasted files: docs/DESIGN.md, section 4.
 *
 * A drop or paste of media files records how many embeds to expect in that note (a drag from
 * Obsidian's own file list doesn't say, so it waits a short while instead). Obsidian then
 * stores each file and inserts its embed with a transaction that carries no user event. Those
 * insertions are collected and, once all have arrived, wrapped in a layout or appended to the
 * layout right above them. Typing, undo and everything else in the note are never touched.
 * Off by default (setting).
 */
export function autoConvert(plugin: Plugin, options: () => {
  enabled: boolean;
  mergeSingleImageWithPrevious: boolean;
  appendLimit: number;
  defaults: SingleImageDefaults;
}): Extension {
  const pending = new Map<string, Pending>();
  let unloaded = false;
  const fileOf = (view: EditorView) => {
    const info = view.state.field(editorInfoField, false);
    return info?.file ?? fileOfEditor(plugin.app, info?.editor);
  };

  const forget = (path: string, entry: Pending): void => {
    if (entry.timer !== null) {
      window.clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (pending.get(path) === entry) {
      pending.delete(path);
    }
  };
  // Cancel queued conversions and file timers when the plugin unloads.
  plugin.register(() => {
    unloaded = true;
    for (const [path, entry] of Array.from(pending)) {
      forget(path, entry);
    }
  });

  const collected = (entry: Pending): boolean => entry.expected === null || entry.seen >= entry.expected;

  const expect = (view: EditorView, expected: number | null, windowMs: number): void => {
    const path = fileOf(view)?.path;
    if (!options().enabled || !path) {
      return;
    }
    const previous = pending.get(path);
    if (previous) {
      // Finish a completed insertion before the next paste can join its line or discard its timer.
      if (previous.view === view && previous.seen > 0 && collected(previous)) convert(path, previous);
      else forget(path, previous);
    }
    pending.set(path, { expected, seen: 0, positions: [], deadline: Date.now() + windowMs, view, timer: null });
  };
  const mediaCount = (files: FileList | null | undefined): number => Array.from(files ?? []).filter((file) => (
    mediaKindOf(file.name) !== null || file.type.startsWith("image/") || file.type.startsWith("video/")
  )).length;

  // Only take note of the drop or paste: Obsidian still stores the file and inserts its embed, so
  // the event is neither handled nor prevented here. Highest precedence runs this before any
  // editor handler that might stop the event.
  const watchInput = Prec.highest(EditorView.domEventHandlers({
    drop: (evt, view) => {
      const files = evt.dataTransfer?.files;
      if (files && files.length > 0) {
        const count = mediaCount(files);
        if (count > 0) {
          expect(view, count, WINDOW_MS);
        }
      } else {
        // A drag from Obsidian's own file list carries no files: Obsidian inserts the embeds itself,
        // without a user event, as it does for files from outside. Anything else it drops is no embed.
        expect(view, null, INTERNAL_WINDOW_MS);
      }
      return false;
    },
    paste: (evt, view) => {
      const count = mediaCount(evt.clipboardData?.files);
      if (count > 0) {
        expect(view, count, WINDOW_MS);
      }
      return false;
    },
  }));

  const wrap = (view: EditorView, path: string, lineNumbers: number[],
    pasteScroll?: ReturnType<EditorView["scrollSnapshot"]>): void => {
    const { enabled, mergeSingleImageWithPrevious, appendLimit, defaults } = options();
    if (!enabled) {
      return;
    }

    const file = fileOf(view);
    if (file?.path !== path) return;
    const lines = view.state.doc.toString().split("\n");
    const change = planWrap(lines, lineNumbers, { mergeWithPrevious: true, mergeSingleImageWithPrevious, appendLimit, defaults });
    if (!change) {
      return;
    }

    void writeBlockEdits(plugin.app, file, [lineChangeEdit(lines, change)], { view, finishWrapping: true, pasteScroll }).then(result => {
      if (!result.ok) new Notice(t("writeNotFound"));
    }).catch(reportWriteError);
  };

  const convert = (path: string, entry: Pending): void => {
    forget(path, entry);
    const view = entry.view;
    const doc = view.state.doc;
    const lineNumbers = entry.positions
      .filter((position) => position <= doc.length)
      .map((position) => doc.lineAt(position).number - 1);
    wrap(view, path, lineNumbers);
  };

  const schedule = (path: string, entry: Pending): void => {
    if (entry.timer !== null) {
      window.clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (entry.expected !== null && collected(entry)) {
      // All files are in the document. Dispatch right after the current CodeMirror update.
      const doc = entry.view.state.doc;
      queueMicrotask(() => {
        if (pending.get(path) !== entry) return;
        if (entry.view.state.doc !== doc) forget(path, entry);
        else convert(path, entry);
      });
      return;
    }
    // Internal drops have no file count. Only those need a quiet interval to group the batch.
    const wait = entry.expected === null ? INTERNAL_SETTLE_MS : Math.max(0, entry.deadline - Date.now());
    entry.timer = window.setTimeout(() => convert(path, entry), wait);
  };

  const collect = EditorView.updateListener.of((update) => {
    if (!update.docChanged) {
      return;
    }
    const path = fileOf(update.view)?.path;
    if (!path) return;
    // Text embeds arrive as a single CodeMirror paste, without a file event. Wait until the
    // editor has finished its update, then only wrap the exact document that received the paste.
    const paste = update.transactions.find(tr => tr.docChanged && tr.isUserEvent("input.paste"));
    if (paste && options().enabled) {
      const { view } = update;
      const lines = pastedImageLines(paste);
      if (lines.length) {
        // Capture before CodeMirror scrolls to the temporary embed. By the time the
        // microtask runs it may have moved a whole image height past the layout.
        const pasteScroll = view.scrollSnapshot?.();
        queueMicrotask(() => {
          if (!unloaded && view.state.doc === paste.newDoc) wrap(view, path, lines, pasteScroll);
        });
      }
    }
    const entry = pending.get(path);
    if (!entry) {
      return;
    }
    if (Date.now() > entry.deadline && entry.seen === 0) {
      forget(path, entry);
      return;
    }
    // The same note may be open in another pane; follow only the editor that received the drop.
    if (entry.view !== update.view) {
      return;
    }

    let found = false;
    for (const tr of update.transactions) {
      if (!tr.docChanged) {
        continue;
      }
      entry.positions = entry.positions.map((position) => tr.changes.mapPos(position));
      // Typing, undo and our own conversion all carry a user event; Obsidian's insertion does not.
      if (tr.annotation(Transaction.userEvent) !== undefined) {
        continue;
      }
      tr.changes.iterChanges((_fromA, _toA, fromB, _toB, inserted) => {
        let offset = fromB;
        for (const text of inserted.toString().split("\n")) {
          const embeds = text.trim() === "" ? null : readEmbedRow(text, 0, true);
          if (embeds) {
            entry.positions.push(offset);
            entry.seen += embeds.length;
            found = true;
          }
          offset += text.length + 1;
        }
      });
    }

    if (found) schedule(path, entry);
  });

  return [watchInput, collect];
}
