import { Modal, Notice, Platform, type App, type Editor, type Plugin, type TFile } from "obsidian";

import type { SingleImageDefaults } from "../input/insertion.ts";
import type { ExportApiV1 } from "../export/contract.ts";
import { findV2Blocks, type V2Block } from "../format/v2.ts";
import { isEditable, planUnwrap, planUnwrapAll, type LineChange } from "../layout/edits.ts";
import { writeBlockEdits } from "../layout/writeBack.ts";
import { fileOfEditor } from "../view/obsidianInternals.ts";
import { reportWriteError, t } from "../view/messages.ts";
import { registerPrintPreviewCommand } from "../view/printPreviewModal.ts";
import { addTableCellWrapItem } from "../view/tableMenu.ts";
import { registerExportPngCommand } from "./exportPng.ts";
import { lineChangeEdit, blockAt, planMergeWithNext, planWrapSelection, selectedLines } from "./plans.ts";
import { planTextColumnBreak } from "./textColumnBreak.ts";

export function registerCommands(plugin: Plugin, exportV1?: ExportApiV1, defaults?: () => SingleImageDefaults): void {
  plugin.addCommand({
    id: "insert-column-break",
    name: t("insertColumnBreak"),
    editorCallback: (editor, view) => {
      const edit = editor.somethingSelected() ? null : planTextColumnBreak(editor.getValue().split("\n"), editor.getCursor());
      const file = view.file ?? fileOfEditor(plugin.app, editor);
      if (!edit || !file) { new Notice(t("columnBreakUnavailable")); return; }
      void writeBlockEdits(plugin.app, file, [edit], { editor }).then(result => {
        if (!result.ok) new Notice(t("writeNotFound"));
      }).catch(reportWriteError);
    },
  });
  plugin.registerEvent(plugin.app.workspace.on("editor-menu", (menu, editor, view) => {
    if (addTableCellWrapItem(plugin, menu, editor) || !editor.somethingSelected()) {
      return;
    }
    const original = editor.getValue();
    const { from, to } = selectedLines(editor.getCursor("from"), editor.getCursor("to"));
    if (!planWrapSelection(original.split("\n"), from, to, defaults?.())) {
      return;
    }
    menu.addItem((item) => item.setTitle(t("cmdWrap")).setIcon("layout-grid").onClick(() => {
      // Keep the selection captured when the menu opened; never apply it to changed text.
      if (editor.getValue() !== original) {
        new Notice(t("writeNotFound"));
        return;
      }
      const change = planWrapSelection(original.split("\n"), from, to, defaults?.());
      if (change) {
        writeCommandChange(plugin, editor, view.file, change, true);
      }
    }));
  }));

  plugin.addCommand({
    id: "wrap-selection-in-layout",
    name: t("cmdWrap"),
    editorCallback: (editor, view) => {
      const { from, to } = selectedLines(editor.getCursor("from"), editor.getCursor("to"));
      const change = planWrapSelection(editor.getValue().split("\n"), from, to, defaults?.());
      if (change) {
        writeCommandChange(plugin, editor, view.file, change, true);
      } else {
        new Notice(t("wrapNothing"));
      }
    },
  });

  plugin.addCommand({
    id: "merge-with-next-layout",
    name: t("cmdMerge"),
    editorCallback: (editor, view) => {
      const change = planMergeWithNext(editor.getValue().split("\n"), editor.getCursor().line);
      if (change) {
        writeCommandChange(plugin, editor, view.file, change);
      } else {
        new Notice(t("mergeNothing"));
      }
    },
  });

  plugin.addCommand({
    id: "remove-layout-comments-here",
    name: t("cmdUnwrap"),
    editorCallback: (editor, view) => {
      const block = blockAt(editor.getValue().split("\n"), editor.getCursor().line);
      const edit = block ? planUnwrap(block) : null;
      const file = view.file ?? fileOfEditor(plugin.app, editor);
      if (!edit || !file) {
        new Notice(t(block ? "unreadableSettings" : "unwrapNothing"));
        return;
      }
      void writeBlockEdits(plugin.app, file, [edit], { editor }).then(result => {
        if (!result.ok) new Notice(t("writeNotFound"));
      }).catch(reportWriteError);
    },
  });

  plugin.addCommand({
    id: "remove-all-layout-comments",
    name: t("cmdRemoveAll"),
    callback: () => {
      void openRemoveAll(plugin.app).catch(reportWriteError);
    },
  });

  const pngPreviewBridge = Platform.isDesktopApp && exportV1
    ? registerExportPngCommand(plugin, exportV1)
    : undefined;

  registerPrintPreviewCommand(plugin, pngPreviewBridge);
}

function writeCommandChange(plugin: Plugin, editor: Editor, file: TFile | null, change: LineChange, finishWrapping = false): void {
  file ??= fileOfEditor(plugin.app, editor);
  if (!file) { new Notice(t("writeNotFound")); return; }
  const edit = lineChangeEdit(editor.getValue().split("\n"), change);
  void writeBlockEdits(plugin.app, file, [edit], { editor, finishWrapping }).then(result => {
    if (!result.ok) new Notice(t("writeNotFound"));
  }).catch(reportWriteError);
}

interface NoteLayouts {
  file: TFile;
  blocks: V2Block[];
}

async function openRemoveAll(app: App): Promise<void> {
  const found: NoteLayouts[] = [];
  for (const file of app.vault.getMarkdownFiles()) {
    const text = await app.vault.cachedRead(file);
    if (!text.includes("<!-- vml")) {
      continue;
    }
    const blocks = findV2Blocks(text.split("\n")).filter(isEditable);
    if (blocks.length > 0) {
      found.push({ file, blocks });
    }
  }

  if (found.length === 0) {
    new Notice(t("removeAllNone"));
    return;
  }
  new RemoveAllModal(app, found).open();
}

/** Batch removal shows exactly what will change and does nothing until confirmed. */
class RemoveAllModal extends Modal {
  private readonly notes: NoteLayouts[];

  constructor(app: App, notes: NoteLayouts[]) {
    super(app);
    this.notes = notes;
  }

  override onOpen(): void {
    const blockCount = this.notes.reduce((sum, note) => sum + note.blocks.length, 0);
    this.titleEl.setText(t("removeAllTitle"));
    this.contentEl.createEl("p", {
      text: t("removeAllSummary", { files: String(this.notes.length), blocks: String(blockCount) }),
    });
    const list = this.contentEl.createEl("ul", { cls: "vml-remove-list" });
    for (const note of this.notes) {
      list.createEl("li", { text: `${note.file.path} · ${note.blocks.length}` });
    }

    const footer = this.contentEl.createDiv({ cls: "modal-button-container" });
    footer.createEl("button", { cls: "mod-warning", text: t("removeAllConfirm") }).addEventListener("click", () => {
      this.close();
      void this.removeAll().catch(reportWriteError);
    });
    footer.createEl("button", { text: t("cancel") }).addEventListener("click", () => this.close());
  }

  override onClose(): void {
    this.contentEl.empty();
  }

  private async removeAll(): Promise<void> {
    let files = 0;
    let blocks = 0;
    let failed = 0;
    for (const note of this.notes) {
      // Each block is re-validated against the note's current content before anything is written.
      const result = await writeBlockEdits(this.app, note.file, planUnwrapAll(note.blocks));
      if (result.ok) {
        files += 1;
        blocks += note.blocks.length;
      } else {
        failed += 1;
      }
    }

    new Notice(t("removeAllDone", { files: String(files), blocks: String(blocks) }));
    if (failed > 0) {
      new Notice(t("removeAllFailed", { count: String(failed) }));
    }
  }
}
