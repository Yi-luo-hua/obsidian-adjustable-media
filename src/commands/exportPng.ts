import { MarkdownView, Notice, Platform, type App, type Plugin } from "obsidian";

import { captureNoteAsPng, createAbortError, isAbortError } from "../desktop/capturePng.ts";
import type { DesktopCaptureBridge } from "../desktop/electronCapture.ts";
import { editorOfInfo } from "../editor/editorInfo.ts";
import type { ExportApiV1, ExportRange } from "../export/contract.ts";
import { hasExportableContent } from "../export/sourcePlan.ts";
import { allocateExportPaths, writeExportBinary } from "../layout/writeBack.ts";
import { t } from "../view/messages.ts";

export interface ExportSnapshot {
  readonly source: string;
  readonly range?: ExportRange;
  readonly sourcePath: string;
  readonly baseName: string;
  readonly cssClasses: readonly string[];
  readonly dir?: "ltr" | "rtl";
  readonly win: Window;
  readonly doc: Document;
  readonly fallbackWin?: Window;
  readonly fallbackDoc?: Document;
}

export interface ExportPngRunOptions {
  readonly signal?: AbortSignal;
  readonly bridge?: DesktopCaptureBridge;
}

let exportInFlight = false;

/** Extract normalized frontmatter `cssclasses` / legacy `cssclass` tokens in order without duplicates. */
export function extractNoteCssClasses(frontmatter: Record<string, unknown> | undefined): string[] {
  if (!frontmatter) return [];
  const rawValues = [frontmatter.cssclasses, frontmatter.cssclass];
  const seen = new Set<string>();
  const result: string[] = [];
  const pushText = (text: string): void => {
    for (const token of text.split(/[\s,]+/)) {
      if (token && !seen.has(token)) {
        seen.add(token);
        result.push(token);
      }
    }
  };
  for (const raw of rawValues) {
    if (typeof raw === "string") {
      pushText(raw);
    } else if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === "string") pushText(item);
      }
    }
  }
  return result;
}

/**
 * Freeze the active note's Markdown text, selection (source/Live Preview only), metadata classes,
 * text direction, and host/fallback windows synchronously before any `await`.
 *
 * Reading View never reads the hidden editor's stale selection: it always exports the full view data.
 */
export function captureExportSnapshot(app: App, view: MarkdownView): ExportSnapshot | null {
  const file = view.file;
  if (!file) return null;

  let source: string;
  let range: ExportRange | undefined;
  if (view.getMode() === "source") {
    const editor = editorOfInfo(view);
    if (editor) {
      source = editor.getValue();
      const from = editor.getCursor("from");
      const to = editor.getCursor("to");
      if (from.line !== to.line || from.ch !== to.ch) {
        range = {
          from: { line: from.line, ch: from.ch },
          to: { line: to.line, ch: to.ch },
        };
      }
    } else {
      source = view.getViewData();
    }
  } else {
    source = view.getViewData();
  }

  const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter;
  const cssClasses = extractNoteCssClasses(frontmatter);

  const doc = view.containerEl.ownerDocument;
  const win = doc.defaultView ?? activeWindow;
  const mainDoc = app.workspace.containerEl?.ownerDocument;
  const mainWin = mainDoc?.defaultView ?? undefined;
  const fallbackWin = mainWin && mainWin !== win ? mainWin : undefined;
  const fallbackDoc = fallbackWin ? mainDoc : undefined;

  const dirAttr = view.containerEl.getAttribute("dir")
    ?? view.contentEl?.getAttribute("dir")
    ?? doc.documentElement?.getAttribute("dir");
  let computedDir: string | undefined;
  if (typeof win.getComputedStyle === "function") {
    try {
      computedDir = win.getComputedStyle(view.contentEl ?? view.containerEl)?.direction;
    } catch {
      computedDir = undefined;
    }
  }
  const isRtl = dirAttr === "rtl"
    || computedDir === "rtl"
    || doc.body?.classList?.contains("mod-rtl") === true;
  const dir: "rtl" | undefined = isRtl ? "rtl" : undefined;

  const baseName = range ? `${file.basename}-selection` : file.basename;
  return {
    source,
    range,
    sourcePath: file.path,
    baseName,
    cssClasses,
    dir,
    win,
    doc,
    fallbackWin,
    fallbackDoc,
  };
}

/**
 * Execute a frozen PNG export snapshot, allocating vault paths once part count is known and
 * writing PNG binary assets without ever modifying any Markdown note.
 */
export async function exportSnapshotAsPng(
  app: App,
  snapshot: ExportSnapshot,
  exportV1: ExportApiV1,
  options?: ExportPngRunOptions,
): Promise<readonly string[] | null> {
  if (!Platform.isDesktopApp) {
    new Notice(t("exportPngDesktopOnly"));
    return null;
  }
  if (options?.signal?.aborted) {
    return null;
  }
  if (exportInFlight) {
    new Notice(t("exportPngBusy"));
    return null;
  }
  if (!hasExportableContent(snapshot.source, snapshot.range)) {
    new Notice(t(snapshot.range ? "exportPngEmptySelection" : "exportPngEmpty"));
    return null;
  }

  exportInFlight = true;
  let allocatedPaths: string[] | null = null;
  const savedPaths: string[] = [];

  try {
    await captureNoteAsPng(
      {
        source: snapshot.source,
        range: snapshot.range,
        sourcePath: snapshot.sourcePath,
        cssClasses: snapshot.cssClasses,
        dir: snapshot.dir,
        win: snapshot.win,
        doc: snapshot.doc,
        fallbackWin: snapshot.fallbackWin,
        fallbackDoc: snapshot.fallbackDoc,
        signal: options?.signal,
      },
      (request) => exportV1.render(request),
      async (part) => {
        if (options?.signal?.aborted) {
          throw createAbortError();
        }
        if (!allocatedPaths) {
          allocatedPaths = await allocateExportPaths(app, snapshot.sourcePath, snapshot.baseName, part.total, "png");
        }
        if (options?.signal?.aborted) {
          throw createAbortError();
        }
        const targetPath = allocatedPaths[part.index];
        if (!targetPath) {
          throw new Error(`Missing allocated export path for part ${part.index + 1}.`);
        }
        const created = await writeExportBinary(app, targetPath, part.data);
        savedPaths.push(created.path);
      },
      options?.bridge,
    );

    if (savedPaths.length === 1) {
      new Notice(t("exportPngSaved", { path: savedPaths[0] }));
    } else if (savedPaths.length > 1) {
      new Notice(t("exportPngSavedParts", {
        count: String(savedPaths.length),
        first: savedPaths[0],
        last: savedPaths[savedPaths.length - 1],
      }));
    } else {
      new Notice(t("exportPngFailed"));
      return null;
    }
    return savedPaths;
  } catch (error) {
    if (isAbortError(error)) {
      if (savedPaths.length === 0) {
        new Notice(t("exportPngCanceled"));
      } else if (savedPaths.length === 1) {
        new Notice(t("exportPngPartialCanceledOne", { path: savedPaths[0] }));
      } else {
        new Notice(t("exportPngPartialCanceledMany", {
          count: String(savedPaths.length),
          first: savedPaths[0],
          last: savedPaths[savedPaths.length - 1],
        }));
      }
    } else {
      console.error("Adjustable Media: PNG export failed", error);
      if (savedPaths.length === 0) {
        new Notice(t("exportPngFailed"));
      } else if (savedPaths.length === 1) {
        new Notice(t("exportPngPartialFailedOne", { path: savedPaths[0] }));
      } else {
        new Notice(t("exportPngPartialFailedMany", {
          count: String(savedPaths.length),
          first: savedPaths[0],
          last: savedPaths[savedPaths.length - 1],
        }));
      }
    }
    return null;
  } finally {
    exportInFlight = false;
  }
}

/** Register the desktop-only "Export as PNG" command without a default hotkey. */
export function registerExportPngCommand(plugin: Plugin, exportV1: ExportApiV1): void {
  if (!Platform.isDesktopApp) {
    return;
  }
  const unloadController = new AbortController();
  plugin.register(() => {
    unloadController.abort(createAbortError("Plugin unloaded."));
  });

  plugin.addCommand({
    id: "export-as-png",
    name: t("cmdExportPng"),
    checkCallback: (checking) => {
      if (unloadController.signal.aborted) {
        return false;
      }
      const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
      if (!view?.file) {
        return false;
      }
      if (checking) {
        return true;
      }
      const snapshot = captureExportSnapshot(plugin.app, view);
      if (!snapshot) {
        return false;
      }
      void exportSnapshotAsPng(plugin.app, snapshot, exportV1, { signal: unloadController.signal });
      return true;
    },
  });
}
