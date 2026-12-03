import assert from "node:assert/strict";
import { test } from "node:test";

import { mockedModule } from "./support/mockedModule.ts";
import { hasExportableContent } from "../src/export/sourcePlan.ts";
import type { ExportApiV1 } from "../src/export/contract.ts";
import type { ExportSnapshot } from "../src/commands/exportPng.ts";
import type { PngCaptureOptions, PngCapturePart } from "../src/desktop/capturePng.ts";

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
    options?: { signal?: AbortSignal },
  ): Promise<readonly string[] | null>;
  registerExportPngCommand(plugin: unknown, exportV1: ExportApiV1): void;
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
  const registeredCommands: Array<{ id: string; name: string; hotkeys?: unknown; checkCallback?: (checking: boolean) => boolean }> = [];
  const mainFrame = makeFakeDoc("main");
  const popoutFrame = makeFakeDoc("popout", true);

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
    "../editor/editorInfo.ts": editorInfoMod,
    "../export/sourcePlan.ts": { hasExportableContent },
    "../layout/writeBack.ts": writeBackMod,
    "../view/messages.ts": {
      t: (key: string, values: Record<string, string> = {}) =>
        `${key}${Object.keys(values).length ? `:${JSON.stringify(values)}` : ""}`,
    },
  }, { activeWindow: mainFrame.win, AbortController, Uint8Array, ArrayBuffer, console: { error() {} } });

  const existing = new Set<string>();
  let noteMutations = 0;
  let activeView: FakeMarkdownView | null = null;
  const frontmatters = new Map<string, Record<string, unknown>>([
    ["folder/Note.md", { cssclasses: ["wide-page", "paper theme-a"], cssclass: "paper, legacy-cls" }],
  ]);

  const app = {
    workspace: {
      containerEl: { ownerDocument: mainFrame.doc },
      getActiveViewOfType: () => activeView,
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
  const plugin = {
    app,
    register(cb: () => void) {
      unloadCallbacks.push(cb);
    },
    addCommand(cmd: { id: string; name: string; hotkeys?: unknown; checkCallback?: (checking: boolean) => boolean }) {
      registeredCommands.push(cmd);
    },
  };
  const exportV1: ExportApiV1 = {
    version: 1,
    render: () => ({ ready: Promise.resolve(), dispose() {} }),
  };

  loaded.registerExportPngCommand(plugin, exportV1);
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

  // Immediately edit the editor synchronously before the export resolves!
  sourceView.editorValue = "MUTATED AFTER COMMAND";
  sourceView.selectionFrom = { line: 0, ch: 0 };
  sourceView.selectionTo = { line: 0, ch: 5 };

  // Concurrent export while first is running is rejected with busy Notice.
  const busyRes = await loaded.exportSnapshotAsPng(app, loaded.captureExportSnapshot(app, sourceView)!, exportV1);
  assert.equal(busyRes, null);
  assert.equal(notices.at(-1), "exportPngBusy");

  releaseCapture!();
  for (let tick = 0; tick < 30 && notices.length < 2; tick += 1) {
    await Promise.resolve();
  }

  assert.equal(capturedCalls.length, 1);
  assert.equal(capturedCalls[0].source, "First line\nSelected line\nThird line");
  assert.deepEqual(plain(capturedCalls[0].range), { from: { line: 1, ch: 0 }, to: { line: 1, ch: 13 } });
  assert.deepEqual(plain(capturedCalls[0].cssClasses), ["wide-page", "paper", "theme-a", "legacy-cls"]);
  assert.equal(capturedCalls[0].dir, "rtl");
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
  assert.equal(readingSnap.fallbackWin, undefined, "main window needs no fallback");

  // Multi-part save shows exportPngSavedParts Notice.
  nextCaptureOutcome = "multi";
  const multiPaths = await loaded.exportSnapshotAsPng(app, readingSnap, exportV1);
  assert.deepEqual(plain(multiPaths), ["assets/Note-001.png", "assets/Note-002.png"]);
  assert.equal(
    notices.at(-1),
    `exportPngSavedParts:${JSON.stringify({ count: "2", first: "assets/Note-001.png", last: "assets/Note-002.png" })}`,
  );

  // Empty selection & frontmatter-only note short-circuit before capture.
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
  const emptyNoteResult = await loaded.exportSnapshotAsPng(app, loaded.captureExportSnapshot(app, frontmatterOnlyView)!, exportV1);
  assert.equal(emptyNoteResult, null);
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

  // Plugin unload mid-capture aborts the in-flight capture signal and disables the command (B4).
  nextCaptureOutcome = "hold-abortable";
  activeView = readingView;
  const noticesBeforeUnload = notices.length;
  const savedBeforeUnload = savedFiles.length;
  assert.equal(registeredCommands[0].checkCallback?.(false), true);
  const unloadSignal = capturedCalls.at(-1)?.signal;
  assert.ok(unloadSignal && !unloadSignal.aborted);
  for (const cb of unloadCallbacks) cb();
  assert.equal(unloadSignal.aborted, true);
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
    "../editor/editorInfo.ts": editorInfoMod,
    "../export/sourcePlan.ts": { hasExportableContent },
    "../layout/writeBack.ts": writeBackMod,
    "../view/messages.ts": { t: (key: string) => key },
  }, { AbortController });

  mobileExport.registerExportPngCommand(
    { addCommand: (cmd: unknown) => registered.push(cmd) },
    { version: 1, render: () => ({ ready: Promise.resolve(), dispose() {} }) },
  );
  assert.equal(registered.length, 0);
});
