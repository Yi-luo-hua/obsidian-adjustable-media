import assert from "node:assert/strict";
import { test } from "node:test";

import { mockedModule } from "./support/mockedModule.ts";
import { hasExportableContent } from "../src/export/sourcePlan.ts";
import type { ExportApiV1 } from "../src/export/contract.ts";
import type { ExportPngRunOptions, ExportSnapshot } from "../src/commands/exportPng.ts";
import type { PngCaptureOptions, PngCapturePart } from "../src/desktop/capturePng.ts";
import type { DesktopFileSaveBridge, SaveDialogResult } from "../src/desktop/electronCapture.ts";
import * as pngSettingsMod from "../src/export/pngSettings.ts";
import type { ExportPngModalState, ExportPngSettings } from "../src/export/pngSettings.ts";
import type {
  PrintPreviewModalOptions,
  PrintPreviewSnapshot,
} from "../src/view/printPreviewModal.ts";

interface WriteBackExportModule {
  allocateExportPaths: (
    app: unknown,
    sourcePath: string,
    baseName: string,
    partCount: number,
    ext?: string,
  ) => Promise<string[]>;
  writeExportBinary: (app: unknown, vaultPath: string, data: Uint8Array<ArrayBuffer>) => Promise<{ path: string }>;
}

interface ExportPngModule {
  extractNoteCssClasses(frontmatter: Record<string, unknown> | undefined): string[];
  captureExportSnapshot(app: unknown, view: unknown): ExportSnapshot | null;
  exportSnapshotAsPng(
    app: unknown,
    snapshot: ExportSnapshot,
    exportV1: ExportApiV1,
    options?: ExportPngRunOptions,
  ): Promise<readonly string[] | null>;
  registerExportPngCommand(
    plugin: unknown,
    exportV1: ExportApiV1,
  ): {
    createPngExportHandler?: (view: unknown) => ((settings: ExportPngSettings, state: ExportPngModalState) => void) | undefined;
    getInitialPngState?: () => Partial<ExportPngModalState> | undefined;
    onPngStateChange?: (state: ExportPngModalState) => void;
  } | undefined;
}

class FakeMarkdownView {
  file: { path: string; basename: string } | null;
  mode: "source" | "preview";
  viewData: string;
  editorValue: string;
  selectionFrom: { line: number; ch: number };
  selectionTo: { line: number; ch: number };
  editorAccessed = false;
  containerEl: {
    ownerDocument: unknown;
    getAttribute(name: string): string | null;
  };
  contentEl: {
    getAttribute(name: string): string | null;
  };

  constructor(opts: {
    file: { path: string; basename: string } | null;
    mode: "source" | "preview";
    viewData: string;
    editorValue?: string;
    selectionFrom?: { line: number; ch: number };
    selectionTo?: { line: number; ch: number };
    doc: unknown;
    dir?: string | null;
  }) {
    this.file = opts.file;
    this.mode = opts.mode;
    this.viewData = opts.viewData;
    this.editorValue = opts.editorValue ?? opts.viewData;
    this.selectionFrom = opts.selectionFrom ?? { line: 0, ch: 0 };
    this.selectionTo = opts.selectionTo ?? { line: 0, ch: 0 };
    this.containerEl = {
      ownerDocument: opts.doc,
      getAttribute: (name: string) => (name === "dir" ? (opts.dir ?? null) : null),
    };
    this.contentEl = { getAttribute: () => null };
  }

  getMode(): "source" | "preview" {
    return this.mode;
  }

  getViewData(): string {
    return this.viewData;
  }

  get editor(): {
    getValue(): string;
    getCursor(which?: "from" | "to"): { line: number; ch: number };
  } {
    this.editorAccessed = true;
    return {
      getValue: () => this.editorValue,
      getCursor: (which) => (which === "to" ? this.selectionTo : this.selectionFrom),
    };
  }
}

function makeFakeDoc(winName: string, rtl = false, computedRtl = false): { win: Window; doc: Document } {
  const win = {
    name: winName,
    getComputedStyle: () => ({ direction: computedRtl ? "rtl" : "ltr" }),
  } as unknown as Window;
  const doc = {
    defaultView: win,
    documentElement: { getAttribute: () => (rtl ? "rtl" : null) },
    body: { classList: { contains: (cls: string) => rtl && cls === "mod-rtl" } },
  } as unknown as Document;
  return { win, doc };
}

async function loadWriteBack(): Promise<WriteBackExportModule> {
  return mockedModule<WriteBackExportModule>(new URL("../src/layout/writeBack.ts", import.meta.url), {
    obsidian: {
      MarkdownView: FakeMarkdownView,
      Platform: { isMobileApp: false, isDesktopApp: true },
      editorInfoField: {},
      editorLivePreviewField: {},
      normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, ""),
    },
    "@codemirror/view": { EditorView: class {} },
    "../view/canvas.ts": { canvasEditor: () => null },
    "./edits.ts": { applyEditsToEditor: () => ({ ok: true }), applyEditsToText: () => ({ ok: true }) },
    "./editorTransaction.ts": { applyEditsToView: () => ({ ok: true }) },
    "./blockIdentity.ts": { bindBlockEdits: () => ({ ok: true, edits: [] }) },
    "./documentSnapshot.ts": { snapshotForState: () => null },
  }, { Uint8Array, ArrayBuffer });
}

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

test("allocateExportPaths supports 1.5.7+ attachment resolver, 1.5.0 fallback, and collision-free multi-part bases", async () => {
  const { allocateExportPaths, writeExportBinary } = await loadWriteBack();

  // 1. With getAvailablePathForAttachment (Obsidian 1.5.7+)
  {
    const existing = new Set<string>(["attachments/Note-002.png"]);
    const createdFolders: string[] = [];
    const createdBinaries: Array<{ path: string; bytes: number[] }> = [];
    let noteMutations = 0;

    const app = {
      fileManager: {
        async getAvailablePathForAttachment(filename: string) {
          const base = `attachments/${filename}`;
          if (!existing.has(base)) return base;
          const dot = filename.lastIndexOf(".");
          return `attachments/${filename.slice(0, dot)} 1${filename.slice(dot)}`;
        },
      },
      vault: {
        getAbstractFileByPath(path: string) {
          return existing.has(path) ? { path } : null;
        },
        async createFolder(path: string) {
          createdFolders.push(path);
          existing.add(path);
        },
        async createBinary(path: string, data: ArrayBuffer) {
          createdBinaries.push({ path, bytes: [...new Uint8Array(data)] });
          existing.add(path);
          return { path };
        },
        async modify() { noteMutations += 1; },
        async process() { noteMutations += 1; },
      },
    };

    // Single part uses attachment resolver directly.
    assert.deepEqual(plain(await allocateExportPaths(app, "notes/Note.md", "Note", 1)), ["attachments/Note.png"]);

    // Multi-part detects collision on part 2 (Note-002.png) and advances ALL parts to "Note 2".
    const multi = await allocateExportPaths(app, "notes/Note.md", "Note", 3);
    assert.deepEqual(plain(multi), [
      "attachments/Note 2-001.png",
      "attachments/Note 2-002.png",
      "attachments/Note 2-003.png",
    ]);

    // Multi-part where part 1 collides via resolver probe also advances ALL parts consistently.
    existing.add("attachments/Other-001.png");
    const probeCollision = await allocateExportPaths(app, "notes/Other.md", "Other", 2);
    assert.deepEqual(plain(probeCollision), [
      "attachments/Other 2-001.png",
      "attachments/Other 2-002.png",
    ]);

    // writeExportBinary creates nested folders and slices exact subarray bytes without touching notes.
    const backing = new Uint8Array([99, 1, 2, 3, 88]);
    const sub = backing.subarray(1, 4);
    const saved = await writeExportBinary(app, "exports/nested/Shot.png", sub);
    assert.equal(saved.path, "exports/nested/Shot.png");
    assert.deepEqual(createdFolders, ["exports", "exports/nested"]);
    assert.deepEqual(createdBinaries, [{ path: "exports/nested/Shot.png", bytes: [1, 2, 3] }]);
    assert.equal(noteMutations, 0);
  }

  // 2. Without getAvailablePathForAttachment (Obsidian 1.5.0–1.5.6 fallback)
  {
    const existing = new Set<string>(["docs/Guide.png", "docs/Tall-001.png"]);
    const app = {
      fileManager: {},
      vault: {
        getAbstractFileByPath(path: string) {
          return existing.has(path) ? { path } : null;
        },
      },
    };

    assert.deepEqual(plain(await allocateExportPaths(app, "docs/Guide.md", "Guide", 1)), ["docs/Guide 2.png"]);
    assert.deepEqual(plain(await allocateExportPaths(app, "RootNote.md", "RootNote", 1)), ["RootNote.png"]);
    assert.deepEqual(plain(await allocateExportPaths(app, "docs/Tall.md", "Tall", 2)), [
      "docs/Tall 2-001.png",
      "docs/Tall 2-002.png",
    ]);
  }

  // 3. Case-insensitive / unindexed disk collision via vault.adapter.exists + missing subfolder creation (OQ2)
  {
    const diskFiles = new Set<string>(["notes/attachments/case-002.png"]);
    const createdFolders: string[] = [];
    const createdFiles: string[] = [];
    const app = {
      fileManager: {
        async getAvailablePathForAttachment(filename: string) {
          return `notes/attachments/${filename}`;
        },
      },
      vault: {
        adapter: {
          async exists(p: string) {
            return diskFiles.has(p.toLowerCase());
          },
        },
        getAbstractFileByPath() {
          return null; // Simulate unindexed or case-different file not found in vault index
        },
        async createFolder(path: string) {
          createdFolders.push(path);
          diskFiles.add(path.toLowerCase());
        },
        async createBinary(path: string) {
          createdFiles.push(path);
          diskFiles.add(path.toLowerCase());
          return { path };
        },
      },
    };

    const allocated = await allocateExportPaths(app, "notes/Case.md", "Case", 2);
    assert.deepEqual(plain(allocated), [
      "notes/attachments/Case 2-001.png",
      "notes/attachments/Case 2-002.png",
    ]);

    // First export into a non-existent "Subfolder under current folder" creates parent folders before createBinary.
    await writeExportBinary(app, allocated[0], new Uint8Array([137, 80]));
    assert.deepEqual(createdFolders, ["notes", "notes/attachments"]);
    assert.deepEqual(createdFiles, ["notes/attachments/Case 2-001.png"]);
  }
});

test("captureExportSnapshot freezes source selection synchronously and ignores hidden editor selection in Reading View", async () => {
  const notices: string[] = [];
  const capturedCalls: PngCaptureOptions[] = [];
  const savedFiles: Array<{ path: string; bytes: number[] }> = [];
  const externalFiles: Array<{ path: string; bytes: number[]; exclusive?: boolean }> = [];
  const saveDialogCalls: Array<{ defaultFileName: string; title: string; defaultDir?: string }> = [];
  const registeredCommands: Array<{ id: string; name: string; hotkeys?: unknown; checkCallback?: (checking: boolean) => boolean }> = [];
  const mainFrame = makeFakeDoc("main");
  const popoutFrame = makeFakeDoc("popout", true);

  interface FakeExportModalInstance {
    readonly snapshot: PrintPreviewSnapshot;
    readonly options: PrintPreviewModalOptions;
    opened: boolean;
    closed: boolean;
    confirm(settings: ExportPngSettings, nextState?: ExportPngModalState): void;
    exportPdf(): void;
    close(): void;
  }
  const modalInstances: FakeExportModalInstance[] = [];
  let sharedCloseCalls = 0;
  const executedCommands: string[] = [];
  const openSharedExportPreviewModal = (
    _app: unknown,
    snapshot: PrintPreviewSnapshot,
    options: PrintPreviewModalOptions = {},
  ): FakeExportModalInstance => {
    const inst: FakeExportModalInstance = {
      snapshot,
      options,
      opened: true,
      closed: false,
      close() {
        if (this.closed) return;
        this.closed = true;
        this.options.onClose?.();
      },
      confirm(settings: ExportPngSettings, nextState?: ExportPngModalState) {
        this.close();
        this.options.onExportPng?.(settings, nextState ?? {
          widthPx: settings.sheetWidthCss,
          padCss: settings.padCss,
          destination: settings.destination,
        });
      },
      exportPdf() {
        this.close();
        this.options.onExportPdf?.();
      },
    };
    modalInstances.push(inst);
    return inst;
  };
  const closeActiveExportPreviewModal = (): void => {
    sharedCloseCalls += 1;
    modalInstances.at(-1)?.close();
  };

  let nextSaveDialogResult: SaveDialogResult = { status: "selected", filePath: "C:\\Exports\\Shot.png" };
  const fakeFileSaveBridge: DesktopFileSaveBridge = {
    async pickSavePngPath(_win, defaultFileName, title, defaultDir) {
      saveDialogCalls.push({ defaultFileName, title, defaultDir });
      return nextSaveDialogResult;
    },
    async allocateExternalPartPaths(_win, chosenFilePath, partCount) {
      return pngTilesMod.deriveExternalPartPaths(chosenFilePath, partCount, 1);
    },
    async writeExternalPngFile(_win, filePath, data, exclusive) {
      externalFiles.push({ path: filePath, bytes: [...data], exclusive });
    },
  };

  let releaseCapture: (() => void) | null = null;
  let nextCaptureOutcome:
    | "single"
    | "multi"
    | "abort"
    | "error"
    | "hold"
    | "partial-abort-one"
    | "partial-fail-many"
    | "hold-abortable" = "single";

  const writeBackMod = await loadWriteBack();
  const editorInfoMod = await import("../src/editor/editorInfo.ts");
  const pngTilesMod = await import("../src/desktop/pngTiles.ts");

  const loaded = await mockedModule<ExportPngModule>(new URL("../src/commands/exportPng.ts", import.meta.url), {
    obsidian: {
      MarkdownView: FakeMarkdownView,
      Platform: { isDesktopApp: true },
      Notice: class {
        constructor(message: string) {
          notices.push(message);
        }
      },
    },
    "../desktop/capturePng.ts": {
      createAbortError(message = "canceled") {
        const err = new Error(message);
        err.name = "AbortError";
        return err;
      },
      isAbortError: (err: unknown) => err instanceof Error && err.name === "AbortError",
      async captureNoteAsPng(
        options: PngCaptureOptions,
        _render: ExportApiV1["render"],
        onPart: (part: PngCapturePart) => Promise<void> | void,
      ) {
        capturedCalls.push(options);
        if (nextCaptureOutcome === "hold") {
          await new Promise<void>((resolve) => {
            releaseCapture = resolve;
          });
        }
        if (nextCaptureOutcome === "hold-abortable") {
          await new Promise<void>((_resolve, reject) => {
            options.signal?.addEventListener("abort", () => {
              const err = new Error("unloaded");
              err.name = "AbortError";
              reject(err);
            }, { once: true });
          });
        }
        if (nextCaptureOutcome === "abort") {
          const err = new Error("canceled");
          err.name = "AbortError";
          throw err;
        }
        if (nextCaptureOutcome === "error") {
          throw new Error("capture failed");
        }
        if (nextCaptureOutcome === "partial-abort-one") {
          await onPart({ index: 0, total: 2, widthPx: 800, heightPx: 600, data: new Uint8Array([1]) });
          const err = new Error("canceled mid-parts");
          err.name = "AbortError";
          throw err;
        }
        if (nextCaptureOutcome === "partial-fail-many") {
          await onPart({ index: 0, total: 3, widthPx: 800, heightPx: 600, data: new Uint8Array([1]) });
          await onPart({ index: 1, total: 3, widthPx: 800, heightPx: 600, data: new Uint8Array([2]) });
          throw new Error("part 3 failed");
        }
        const total = nextCaptureOutcome === "multi" ? 2 : 1;
        for (let i = 0; i < total; i += 1) {
          await onPart({
            index: i,
            total,
            widthPx: 800,
            heightPx: 600,
            data: new Uint8Array([10 + i, 20 + i]),
          });
        }
        return { partCount: total };
      },
    },
    "../desktop/electronCapture.ts": { desktopFileSaveBridge: fakeFileSaveBridge },
    "../desktop/pngTiles.ts": pngTilesMod,
    "../editor/editorInfo.ts": editorInfoMod,
    "../export/pngSettings.ts": pngSettingsMod,
    "../export/sourcePlan.ts": { hasExportableContent },
    "../layout/writeBack.ts": writeBackMod,
    "../view/messages.ts": {
      t: (key: string, values: Record<string, string> = {}) =>
        `${key}${Object.keys(values).length ? `:${JSON.stringify(values)}` : ""}`,
    },
    "../view/obsidianInternals.ts": {
      hasCommand: (_app: unknown, id: string) => id === "workspace:export-pdf",
    },
    "../view/printPreviewModal.ts": {
      openSharedExportPreviewModal,
      closeActiveExportPreviewModal,
      openNativePdfExportForView: () => {
        executedCommands.push("workspace:export-pdf");
        return true;
      },
    },
  }, { activeWindow: mainFrame.win, AbortController, Uint8Array, ArrayBuffer, console: { error() {} } });

  const existing = new Set<string>();
  let noteMutations = 0;
  let activeView: FakeMarkdownView | null = null;
  const frontmatters = new Map<string, Record<string, unknown>>([
    ["folder/Note.md", { cssclasses: ["wide-page", "paper theme-a"], cssclass: "paper, legacy-cls" }],
  ]);

  const workspaceEvents = new Map<string, Array<(...args: unknown[]) => void>>();
  const app = {
    workspace: {
      containerEl: { ownerDocument: mainFrame.doc },
      getActiveViewOfType: () => activeView,
      on(name: string, cb: (...args: unknown[]) => void) {
        const list = workspaceEvents.get(name) ?? [];
        list.push(cb);
        workspaceEvents.set(name, list);
        return { name, cb };
      },
    },
    metadataCache: {
      getFileCache: (file: { path: string }) => ({ frontmatter: frontmatters.get(file.path) }),
    },
    fileManager: {
      async getAvailablePathForAttachment(filename: string) {
        return `assets/${filename}`;
      },
    },
    vault: {
      getAbstractFileByPath: (path: string) => (existing.has(path) ? { path } : null),
      async createFolder(path: string) { existing.add(path); },
      async createBinary(path: string, data: ArrayBuffer) {
        existing.add(path);
        savedFiles.push({ path, bytes: [...new Uint8Array(data)] });
        return { path };
      },
      async modify() { noteMutations += 1; },
      async process() { noteMutations += 1; },
    },
  };

  const unloadCallbacks: Array<() => void> = [];
  const registeredEvents: unknown[] = [];
  const plugin = {
    app,
    register(cb: () => void) {
      unloadCallbacks.push(cb);
    },
    registerEvent(ref: unknown) {
      registeredEvents.push(ref);
    },
    addCommand(cmd: { id: string; name: string; hotkeys?: unknown; checkCallback?: (checking: boolean) => boolean }) {
      registeredCommands.push(cmd);
    },
  };
  const exportV1: ExportApiV1 = {
    version: 1,
    render: () => ({ ready: Promise.resolve(), dispose() {} }),
  };

  const previewBridge = loaded.registerExportPngCommand(plugin, exportV1);
  assert.ok(previewBridge?.createPngExportHandler, "desktop registration returns preview bridge for PDF modal");
  assert.equal(registeredCommands.length, 1);
  assert.equal(registeredCommands[0].id, "export-as-png");
  assert.equal(registeredCommands[0].name, "cmdExportPng");
  assert.equal(registeredCommands[0].hotkeys, undefined);
  assert.equal(registeredCommands[0].checkCallback?.(true), false, "disabled when no active markdown view");

  // Source mode with non-empty selection in pop-out window; mutate editor immediately after checkCallback(false).
  const sourceView = new FakeMarkdownView({
    file: { path: "folder/Note.md", basename: "Note" },
    mode: "source",
    viewData: "Stale view data",
    editorValue: "First line\nSelected line\nThird line",
    selectionFrom: { line: 1, ch: 0 },
    selectionTo: { line: 1, ch: 13 },
    doc: popoutFrame.doc,
  });
  activeView = sourceView;
  assert.equal(registeredCommands[0].checkCallback?.(true), true);
  nextCaptureOutcome = "hold";
  assert.equal(registeredCommands[0].checkCallback?.(false), true);
  assert.equal(Number(modalInstances.length), 1, "command opens unified preview modal on PNG tab first");
  assert.equal(modalInstances[0].opened, true);
  assert.equal(modalInstances[0].options.initialTab, "png");
  assert.equal(modalInstances[0].snapshot.title, "Note");
  assert.deepEqual(plain(modalInstances[0].snapshot.range), { from: { line: 1, ch: 0 }, to: { line: 1, ch: 13 } });
  assert.equal(Number(capturedCalls.length), 0, "no capture starts before user confirms modal");

  // Immediately edit the editor synchronously before confirming the modal!
  sourceView.editorValue = "MUTATED AFTER COMMAND";
  sourceView.selectionFrom = { line: 0, ch: 0 };
  sourceView.selectionTo = { line: 0, ch: 5 };

  modalInstances[0].confirm(
    { sheetWidthCss: 1080, padCss: 16, destination: "vault" },
    { widthPx: 1080, padCss: 16, destination: "vault" },
  );

  // Concurrent export while first is running is rejected with busy Notice.
  const busyRes = await loaded.exportSnapshotAsPng(app, loaded.captureExportSnapshot(app, sourceView)!, exportV1);
  assert.equal(busyRes, null);
  assert.equal(notices.at(-1), "exportPngBusy");

  releaseCapture!();
  for (let tick = 0; tick < 30 && notices.length < 2; tick += 1) {
    await Promise.resolve();
  }

  assert.equal(Number(capturedCalls.length), 1);
  assert.equal(capturedCalls[0].source, "First line\nSelected line\nThird line");
  assert.deepEqual(plain(capturedCalls[0].range), { from: { line: 1, ch: 0 }, to: { line: 1, ch: 13 } });
  assert.deepEqual(plain(capturedCalls[0].cssClasses), ["wide-page", "paper", "theme-a", "legacy-cls"]);
  assert.equal(capturedCalls[0].dir, "rtl");
  assert.equal(capturedCalls[0].sheetWidthCss, 1080);
  assert.equal(capturedCalls[0].padXCss, 16);
  assert.equal(capturedCalls[0].padYCss, 16);
  assert.equal(capturedCalls[0].win, popoutFrame.win);
  assert.equal(capturedCalls[0].fallbackWin, mainFrame.win);
  assert.equal(savedFiles.at(-1)?.path, "assets/Note-selection.png");
  assert.equal(notices.at(-1), `exportPngSaved:${JSON.stringify({ path: "assets/Note-selection.png" })}`);

  // Reading View must read getViewData() and NEVER touch hidden editor selection.
  const readingView = new FakeMarkdownView({
    file: { path: "folder/Note.md", basename: "Note" },
    mode: "preview",
    viewData: "# Reading View Body",
    editorValue: "Hidden stale editor text",
    selectionFrom: { line: 0, ch: 0 },
    selectionTo: { line: 0, ch: 10 },
    doc: mainFrame.doc,
  });
  const readingSnap = loaded.captureExportSnapshot(app, readingView)!;
  assert.equal(readingView.editorAccessed, false, "Reading View must never touch hidden editor");
  assert.equal(readingSnap.source, "# Reading View Body");
  assert.equal(readingSnap.range, undefined);
  assert.equal(readingSnap.baseName, "Note");
  assert.equal(readingSnap.noteTitle, "Note");
  assert.equal(readingSnap.fallbackWin, undefined, "main window needs no fallback");

  // Multi-part vault save shows exportPngSavedParts Notice.
  nextCaptureOutcome = "multi";
  const multiPaths = await loaded.exportSnapshotAsPng(app, readingSnap, exportV1);
  assert.deepEqual(plain(multiPaths), ["assets/Note-001.png", "assets/Note-002.png"]);
  assert.equal(
    notices.at(-1),
    `exportPngSavedParts:${JSON.stringify({ count: "2", first: "assets/Note-001.png", last: "assets/Note-002.png" })}`,
  );

  // Save-As dialog destination: single part, multi-part with remembered directory, cancel, and unavailable.
  {
    nextCaptureOutcome = "single";
    nextSaveDialogResult = { status: "selected", filePath: "C:\\Exports\\Single.png" };
    const extSingle = await loaded.exportSnapshotAsPng(app, readingSnap, exportV1, {
      destination: "dialog",
      sheetWidthCss: 640,
      padCss: 0,
    });
    assert.deepEqual(plain(extSingle), ["C:\\Exports\\Single.png"]);
    assert.deepEqual(plain(saveDialogCalls.at(-1)), {
      defaultFileName: "Note.png",
      title: "exportPngDialogTitle",
    });
    assert.equal(externalFiles.at(-1)?.path, "C:\\Exports\\Single.png");
    assert.equal(externalFiles.at(-1)?.exclusive, false, "single-part honors OS Save-As overwrite confirmation");
    assert.equal(notices.at(-1), `exportPngSaved:${JSON.stringify({ path: "C:\\Exports\\Single.png" })}`);

    // Multi-part Save-As remembers lastExportDir ("C:\\Exports"), writes -001/-002 with exclusive create.
    nextCaptureOutcome = "multi";
    nextSaveDialogResult = { status: "selected", filePath: "C:\\Exports\\Long.png" };
    const extMulti = await loaded.exportSnapshotAsPng(app, readingSnap, exportV1, { destination: "dialog" });
    assert.deepEqual(plain(extMulti), ["C:\\Exports\\Long-001.png", "C:\\Exports\\Long-002.png"]);
    assert.equal(saveDialogCalls.at(-1)?.defaultDir, "C:\\Exports");
    assert.deepEqual(
      externalFiles.slice(-2).map((f) => ({ path: f.path, exclusive: f.exclusive })),
      [
        { path: "C:\\Exports\\Long-001.png", exclusive: true },
        { path: "C:\\Exports\\Long-002.png", exclusive: true },
      ],
    );
    assert.equal(
      notices.at(-1),
      `exportPngSavedParts:${JSON.stringify({
        count: "2",
        first: "C:\\Exports\\Long-001.png",
        last: "C:\\Exports\\Long-002.png",
      })}`,
    );

    // Canceling Save-As dialog runs zero captures, writes zero files, and emits no error Notice.
    const capturesBeforeDialogCancel = capturedCalls.length;
    const noticesBeforeDialogCancel = notices.length;
    nextSaveDialogResult = { status: "canceled" };
    const canceledRes = await loaded.exportSnapshotAsPng(app, readingSnap, exportV1, { destination: "dialog" });
    assert.equal(canceledRes, null);
    assert.equal(capturedCalls.length, capturesBeforeDialogCancel);
    assert.equal(notices.length, noticesBeforeDialogCancel);

    // Unavailable Save-As dialog reports exportPngDialogUnavailable without starting capture.
    nextSaveDialogResult = { status: "unavailable" };
    const unavailableRes = await loaded.exportSnapshotAsPng(app, readingSnap, exportV1, { destination: "dialog" });
    assert.equal(unavailableRes, null);
    assert.equal(capturedCalls.length, capturesBeforeDialogCancel);
    assert.equal(notices.at(-1), "exportPngDialogUnavailable");
  }

  // Empty selection & frontmatter-only note short-circuit before capture and before opening modal.
  const capturesBeforeEmpty = capturedCalls.length;
  const emptySelView = new FakeMarkdownView({
    file: { path: "folder/Note.md", basename: "Note" },
    mode: "source",
    viewData: "",
    editorValue: "Hello\n   \nWorld",
    selectionFrom: { line: 1, ch: 0 },
    selectionTo: { line: 1, ch: 3 },
    doc: mainFrame.doc,
  });
  const emptySelResult = await loaded.exportSnapshotAsPng(app, loaded.captureExportSnapshot(app, emptySelView)!, exportV1);
  assert.equal(emptySelResult, null);
  assert.equal(notices.at(-1), "exportPngEmptySelection");
  assert.equal(capturedCalls.length, capturesBeforeEmpty);

  const frontmatterOnlyView = new FakeMarkdownView({
    file: { path: "folder/Empty.md", basename: "Empty" },
    mode: "preview",
    viewData: "---\ntitle: Only frontmatter\n---\n\n",
    doc: mainFrame.doc,
  });
  const modalsBeforeEmptyCmd = modalInstances.length;
  activeView = frontmatterOnlyView;
  assert.equal(registeredCommands[0].checkCallback?.(false), true);
  assert.equal(modalInstances.length, modalsBeforeEmptyCmd, "empty note notifies instead of opening modal");
  assert.equal(notices.at(-1), "exportPngEmpty");
  assert.equal(capturedCalls.length, capturesBeforeEmpty);

  // Canceled and failed captures emit their exact Notices.
  nextCaptureOutcome = "abort";
  assert.equal(await loaded.exportSnapshotAsPng(app, readingSnap, exportV1), null);
  assert.equal(notices.at(-1), "exportPngCanceled");

  nextCaptureOutcome = "error";
  assert.equal(await loaded.exportSnapshotAsPng(app, readingSnap, exportV1), null);
  assert.equal(notices.at(-1), "exportPngFailed");

  // Partial multi-part cancel / failure report the already-created vault PNGs (B5).
  nextCaptureOutcome = "partial-abort-one";
  assert.equal(await loaded.exportSnapshotAsPng(app, readingSnap, exportV1), null);
  assert.equal(
    notices.at(-1),
    `exportPngPartialCanceledOne:${JSON.stringify({ path: "assets/Note 2-001.png" })}`,
  );

  nextCaptureOutcome = "partial-fail-many";
  assert.equal(await loaded.exportSnapshotAsPng(app, readingSnap, exportV1), null);
  assert.equal(
    notices.at(-1),
    `exportPngPartialFailedMany:${JSON.stringify({ count: "2", first: "assets/Note 3-001.png", last: "assets/Note 3-002.png" })}`,
  );

  // CSS-driven RTL detection (NB3).
  const cssRtlFrame = makeFakeDoc("css-rtl", false, true);
  const cssRtlView = new FakeMarkdownView({
    file: { path: "folder/Rtl.md", basename: "Rtl" },
    mode: "preview",
    viewData: "שלום",
    doc: cssRtlFrame.doc,
  });
  assert.equal(loaded.captureExportSnapshot(app, cssRtlView)?.dir, "rtl");

  // Only editor selection context menu is registered here (file-menu has a single unified "Export preview…" entry).
  assert.equal(registeredEvents.length, 1);
  const makeFakeMenu = () => {
    const items: Array<{ title?: string; icon?: string; section?: string; click?: () => void }> = [];
    const menu = {
      addItem(fn: (item: unknown) => unknown) {
        const entry: { title?: string; icon?: string; section?: string; click?: () => void } = {};
        const builder = {
          setTitle(t: string) { entry.title = t; return builder; },
          setIcon(i: string) { entry.icon = i; return builder; },
          setSection(s: string) { entry.section = s; return builder; },
          onClick(cb: () => void) { entry.click = cb; return builder; },
        };
        fn(builder);
        items.push(entry);
        return menu;
      },
    };
    return { menu, items };
  };
  assert.equal((workspaceEvents.get("file-menu") ?? []).length, 0);
  const editorMenuListeners = workspaceEvents.get("editor-menu") ?? [];
  assert.equal(editorMenuListeners.length, 1);

  // editor-menu adds selection-only PNG item when text is selected.
  const emptyEdMenu = makeFakeMenu();
  editorMenuListeners[0](emptyEdMenu.menu, { somethingSelected: () => false }, sourceView);
  assert.equal(emptyEdMenu.items.length, 0);

  const selectedEdMenu = makeFakeMenu();
  editorMenuListeners[0](selectedEdMenu.menu, { somethingSelected: () => true }, sourceView);
  assert.equal(selectedEdMenu.items.length, 1);
  assert.equal(selectedEdMenu.items[0].title, "menuExportSelectionPng");

  nextCaptureOutcome = "single";
  const capturesBeforeMenu = capturedCalls.length;
  const modalsBeforeMenu = modalInstances.length;
  selectedEdMenu.items[0].click?.();
  assert.equal(modalInstances.length, modalsBeforeMenu + 1);
  // Remembers previous modal state (1080 / 16 / vault) from earlier confirmed export.
  assert.deepEqual(plain(modalInstances.at(-1)?.options.initialPngState), {
    widthPx: 1080,
    padCss: 16,
    destination: "vault",
  });
  // Clicking PDF handoff inside PNG-launched modal invokes native workspace:export-pdf without running PNG capture.
  modalInstances.at(-1)?.exportPdf();
  assert.deepEqual(executedCommands, ["workspace:export-pdf"]);
  assert.equal(capturedCalls.length, capturesBeforeMenu);

  // Opening again and confirming runs capture.
  const expectedAfterMenu = capturesBeforeMenu + 1;
  selectedEdMenu.items[0].click?.();
  modalInstances.at(-1)?.confirm({ sheetWidthCss: 800, padCss: 32, destination: "vault" });
  for (let tick = 0; tick < 20 && capturedCalls.length < expectedAfterMenu; tick += 1) {
    await Promise.resolve();
  }
  assert.equal(capturedCalls.length, expectedAfterMenu);
  await new Promise((resolve) => setTimeout(resolve, 0));

  // Print-preview bridge strips selection range so switching from PDF preview to PNG exports the full note.
  const capturesBeforeBridge = capturedCalls.length;
  const fullNoteHandler = previewBridge.createPngExportHandler?.(sourceView);
  assert.ok(fullNoteHandler);
  fullNoteHandler({ sheetWidthCss: 800, padCss: 32, destination: "vault" }, {
    widthPx: 800,
    padCss: 32,
    destination: "vault",
  });
  for (let tick = 0; tick < 20 && capturedCalls.length <= capturesBeforeBridge; tick += 1) {
    await Promise.resolve();
  }
  assert.equal(capturedCalls.at(-1)?.range, undefined, "PDF-tab PNG bridge exports full note");
  await new Promise((resolve) => setTimeout(resolve, 0));

  // Plugin unload mid-capture aborts the in-flight capture signal, closes any open modal, and disables the command (B4).
  nextCaptureOutcome = "hold-abortable";
  activeView = readingView;
  const noticesBeforeUnload = notices.length;
  const savedBeforeUnload = savedFiles.length;
  assert.equal(registeredCommands[0].checkCallback?.(false), true);
  modalInstances.at(-1)?.confirm({ sheetWidthCss: 800, padCss: 32, destination: "vault" });
  const unloadSignal = capturedCalls.at(-1)?.signal;
  assert.ok(unloadSignal && !unloadSignal.aborted);
  for (const cb of unloadCallbacks) cb();
  assert.equal(unloadSignal.aborted, true);
  assert.ok(sharedCloseCalls >= 1, "plugin unload closes shared preview modal");
  for (let tick = 0; tick < 20 && notices.length === noticesBeforeUnload; tick += 1) {
    await Promise.resolve();
  }
  assert.equal(savedFiles.length, savedBeforeUnload, "no files written after unload");
  assert.equal(notices.at(-1), "exportPngCanceled");
  assert.equal(registeredCommands[0].checkCallback?.(true), false, "command disabled after unload");

  assert.equal(noteMutations, 0, "PNG export must never modify any Markdown note");
});

test("registerExportPngCommand does not register the command on mobile", async () => {
  const registered: unknown[] = [];
  const writeBackMod = await loadWriteBack();
  const editorInfoMod = await import("../src/editor/editorInfo.ts");
  const pngTilesMod = await import("../src/desktop/pngTiles.ts");

  const mobileExport = await mockedModule<ExportPngModule>(new URL("../src/commands/exportPng.ts", import.meta.url), {
    obsidian: {
      MarkdownView: FakeMarkdownView,
      Platform: { isDesktopApp: false },
      Notice: class {},
    },
    "../desktop/capturePng.ts": {
      createAbortError: () => new Error("aborted"),
      isAbortError: () => false,
      captureNoteAsPng: async () => {
        throw new Error("should not run on mobile");
      },
    },
    "../desktop/electronCapture.ts": {
      desktopFileSaveBridge: {
        pickSavePngPath: async () => ({ status: "unavailable" }),
        writeExternalPngFile: async () => {
          throw new Error("should not run on mobile");
        },
      },
    },
    "../desktop/pngTiles.ts": pngTilesMod,
    "../editor/editorInfo.ts": editorInfoMod,
    "../export/pngSettings.ts": pngSettingsMod,
    "../export/sourcePlan.ts": { hasExportableContent },
    "../layout/writeBack.ts": writeBackMod,
    "../view/messages.ts": { t: (key: string) => key },
    "../view/obsidianInternals.ts": { hasCommand: () => false },
    "../view/printPreviewModal.ts": {
      openSharedExportPreviewModal: () => {
        throw new Error("should not run on mobile");
      },
      closeActiveExportPreviewModal: () => {},
      openNativePdfExportForView: () => false,
    },
  }, { AbortController });

  const mobileBridge = mobileExport.registerExportPngCommand(
    { addCommand: (cmd: unknown) => registered.push(cmd) },
    { version: 1, render: () => ({ ready: Promise.resolve(), dispose() {} }) },
  );
  assert.equal(mobileBridge, undefined);
  assert.equal(registered.length, 0);
});

test("pngSettings clamps widths, window bounds, and normalizes partial state cleanly", () => {
  assert.equal(pngSettingsMod.clampExportPngWidth(100), 320);
  assert.equal(pngSettingsMod.clampExportPngWidth(2500), 1600);
  assert.equal(pngSettingsMod.clampExportPngWidth(Number.NaN), 800);
  assert.equal(pngSettingsMod.clampPngSheetWidthToWindow(1080, 900), 900);
  assert.equal(pngSettingsMod.clampPngSheetWidthToWindow(800, 1400), 800);
  assert.equal(pngSettingsMod.clampPngSheetWidthToWindow(800, 0), 800);
  assert.deepEqual(pngSettingsMod.normalizeExportPngState({ widthPx: 2000, padCss: 48, destination: "vault" }), {
    widthPx: 1600,
    padCss: 48,
    destination: "vault",
  });
  assert.deepEqual(pngSettingsMod.normalizeExportPngState({ padCss: -5 }), pngSettingsMod.DEFAULT_PNG_EXPORT_STATE);
});
