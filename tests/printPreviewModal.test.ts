import assert from "node:assert/strict";
import { test } from "node:test";

import * as editorInfoMod from "../src/editor/editorInfo.ts";
import type { StaticExportHandle, StaticExportRequest } from "../src/export/contract.ts";
import * as paperPresetsMod from "../src/export/paperPresets.ts";
import * as sourcePlanMod from "../src/export/sourcePlan.ts";
import * as floatOrderMod from "../src/layout/floatOrder.ts";
import * as modelMod from "../src/layout/model.ts";
import * as crossrefMod from "../src/markdown/crossref.ts";
import * as printMod from "../src/markdown/print.ts";
import type { PrintPaginationReport } from "../src/view/printPagination.ts";
import type {
  PrintPreviewModalOptions,
  PrintPreviewSnapshot,
} from "../src/view/printPreviewModal.ts";
import { mockedModule } from "./support/mockedModule.ts";

interface FakeWin {
  getComputedStyle: (el: PreviewDom) => { display: string; fontSize: string; lineHeight: string; direction: string };
  setTimeout: (callback: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
  timers: Map<number, { callback: () => void; ms: number }>;
  flushTimers: (maxMs?: number) => number;
  ResizeObserver: new (cb: () => void) => FakeResizeObserver;
  resizeObservers: FakeResizeObserver[];
}

interface FakeDoc {
  defaultView: FakeWin | null;
  documentElement: { getAttribute(name: string): string | null };
  body: { classList: { contains(cls: string): boolean } };
  fonts?: { ready: Promise<void> };
}

class FakeResizeObserver {
  callback: () => void;
  observed: PreviewDom[] = [];
  disconnected = false;

  constructor(callback: () => void) {
    this.callback = callback;
  }

  observe(target: PreviewDom): void {
    this.observed.push(target);
  }

  disconnect(): void {
    this.disconnected = true;
  }

  trigger(): void {
    if (!this.disconnected) {
      this.callback();
    }
  }
}

class PreviewDom {
  nodeType = 1;
  tagName: string;
  children: PreviewDom[] = [];
  parentElement: PreviewDom | null = null;
  classes = new Set<string>();
  attributes: Record<string, string> = {};
  props: Record<string, string> = {};
  text = "";
  value = "";
  checked = false;
  disabled = false;
  display = "block";
  fontSize = "16px";
  lineHeight = "24px";
  direction = "ltr";
  isConnected = true;
  clientWidthValue = 0;
  scrollWidthValue = 0;
  offsetWidthValue = 0;
  offsetHeightValue = 0;
  rect: { width: number; height: number } | ((el: PreviewDom) => { width: number; height: number }) = (el) => {
    const cssWidth = parseFloat(el.props["--vml-preview-width"] ?? "");
    const width = Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : (el.offsetWidthValue || 800);
    return { width, height: el.offsetHeightValue || 100 };
  };
  listeners = new Map<string, Set<(event?: unknown) => void>>();
  scrollIntoViewCalls: unknown[] = [];
  win: FakeWin;
  doc: FakeDoc;
  ownerDocument: FakeDoc;

  complete = true;
  naturalWidth = 0;
  readyState = 0;
  error: unknown = null;

  constructor(tag: string, win: FakeWin, doc: FakeDoc) {
    this.tagName = tag.toUpperCase();
    this.win = win;
    this.doc = doc;
    this.ownerDocument = doc;
  }

  get id(): string {
    return this.attributes.id ?? "";
  }

  set id(value: string) {
    this.attributes.id = value;
  }

  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join("");
  }

  get clientWidth(): number {
    return this.clientWidthValue;
  }

  get scrollWidth(): number {
    return this.scrollWidthValue;
  }

  get offsetWidth(): number {
    return this.offsetWidthValue;
  }

  get offsetHeight(): number {
    return this.offsetHeightValue;
  }

  getBoundingClientRect(): { width: number; height: number } {
    return typeof this.rect === "function" ? this.rect(this) : this.rect;
  }

  setText(value: string): void {
    this.text = value;
  }

  empty(): void {
    for (const child of this.children) {
      child.parentElement = null;
    }
    this.children = [];
    this.text = "";
  }

  addClass(...names: string[]): void {
    for (const name of names) {
      for (const token of name.split(/\s+/)) {
        if (token) this.classes.add(token);
      }
    }
  }

  removeClass(...names: string[]): void {
    for (const name of names) {
      this.classes.delete(name);
    }
  }

  hasClass(name: string): boolean {
    return this.classes.has(name);
  }

  toggleClass(name: string, enabled: boolean): void {
    if (enabled) this.classes.add(name);
    else this.classes.delete(name);
  }

  setCssProps(props: Record<string, string>): void {
    Object.assign(this.props, props);
  }

  hasAttribute(name: string): boolean {
    return name in this.attributes;
  }

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }

  appendChild(child: PreviewDom): PreviewDom {
    return this.insertBefore(child, null);
  }

  insertBefore(child: PreviewDom, before: PreviewDom | null): PreviewDom {
    if (child.parentElement) child.remove();
    const at = before ? this.children.indexOf(before) : this.children.length;
    this.children.splice(at < 0 ? this.children.length : at, 0, child);
    child.parentElement = this;
    return child;
  }

  after(node: PreviewDom): void {
    const parent = this.parentElement;
    if (!parent) return;
    if (node.parentElement) node.remove();
    const index = parent.children.indexOf(this);
    parent.children.splice(index + 1, 0, node);
    node.parentElement = parent;
  }

  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  scrollIntoView(arg?: unknown): void {
    this.scrollIntoViewCalls.push(arg ?? true);
  }

  private makeChild(
    tag: string,
    opts?: { cls?: string | string[]; attr?: Record<string, string>; text?: string; value?: string },
  ): PreviewDom {
    const el = new PreviewDom(tag, this.win, this.doc);
    if (typeof opts?.cls === "string") {
      el.addClass(opts.cls);
    } else if (Array.isArray(opts?.cls)) {
      for (const token of opts.cls) el.addClass(token);
    }
    if (opts?.attr) Object.assign(el.attributes, opts.attr);
    if (opts?.text !== undefined) el.text = opts.text;
    if (opts?.value !== undefined) el.value = opts.value;
    return this.appendChild(el);
  }

  createEl(
    tag: string,
    opts?: { cls?: string | string[]; attr?: Record<string, string>; text?: string; value?: string },
  ): PreviewDom {
    return this.makeChild(tag, opts);
  }

  createDiv(opts?: { cls?: string | string[]; attr?: Record<string, string>; text?: string }): PreviewDom {
    return this.makeChild("div", opts);
  }

  createSpan(opts?: { cls?: string | string[]; attr?: Record<string, string>; text?: string }): PreviewDom {
    return this.makeChild("span", opts);
  }

  addEventListener(event: string, listener: (event?: unknown) => void): void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
  }

  removeEventListener(event: string, listener: (event?: unknown) => void): void {
    this.listeners.get(event)?.delete(listener);
  }

  emit(event: string, payload?: unknown): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      listener(payload);
    }
  }

  matches(selector: string): boolean {
    return selector.split(",").some((part) => matchesCompound(this, part.trim()));
  }

  querySelectorAll(selector: string): PreviewDom[] {
    const parts = selector.split(",").map((part) => part.trim());
    const found: PreviewDom[] = [];
    const seen = new Set<PreviewDom>();
    const add = (el: PreviewDom): void => {
      if (!seen.has(el)) {
        seen.add(el);
        found.push(el);
      }
    };
    const walk = (node: PreviewDom, directOnly: boolean, compound: string): void => {
      for (const child of node.children) {
        if (matchesCompound(child, compound)) add(child);
        if (!directOnly) walk(child, false, compound);
      }
    };
    for (const part of parts) {
      if (part.startsWith(":scope >")) {
        walk(this, true, part.slice(":scope >".length).trim());
      } else {
        walk(this, false, part);
      }
    }
    return found;
  }

  querySelector(selector: string): PreviewDom | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matchesCompound(el: PreviewDom, raw: string): boolean {
  let rest = raw;
  const notMatches: string[] = [];
  rest = rest.replace(/:not\(([^)]+)\)/g, (_m, inner: string) => {
    notMatches.push(inner.trim());
    return "";
  });
  for (const negated of notMatches) {
    if (matchesCompound(el, negated)) return false;
  }
  const attrMatches = [...rest.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
  for (const match of attrMatches) {
    const name = match[1];
    const expected = match[2];
    if (!el.hasAttribute(name)) return false;
    if (expected !== undefined && el.getAttribute(name) !== expected) return false;
  }
  rest = rest.replace(/\[[^\]]+\]/g, "");
  const tokens = rest.split(".").filter((t, idx) => idx === 0 || t.length > 0);
  const tag = tokens[0];
  if (tag && tag !== "*" && el.tagName !== tag.toUpperCase()) return false;
  for (const cls of tokens.slice(1)) {
    if (!el.hasClass(cls)) return false;
  }
  return true;
}

function createFakeWin(rtlBody = false): { win: FakeWin; doc: FakeDoc } {
  let nextId = 1;
  const timers = new Map<number, { callback: () => void; ms: number }>();
  const resizeObservers: FakeResizeObserver[] = [];

  class TrackedResizeObserver extends FakeResizeObserver {
    constructor(cb: () => void) {
      super(cb);
      resizeObservers.push(this);
    }
  }

  const win: FakeWin = {
    timers,
    resizeObservers,
    ResizeObserver: TrackedResizeObserver,
    getComputedStyle(el: PreviewDom) {
      return {
        display: el.display,
        fontSize: el.fontSize,
        lineHeight: el.lineHeight,
        direction: el.direction,
      };
    },
    setTimeout(callback: () => void, ms: number) {
      const id = nextId++;
      timers.set(id, { callback, ms });
      return id;
    },
    clearTimeout(id: number) {
      timers.delete(id);
    },
    flushTimers(maxMs = Infinity) {
      let ran = 0;
      for (const [id, entry] of [...timers.entries()]) {
        if (entry.ms <= maxMs && timers.has(id)) {
          timers.delete(id);
          entry.callback();
          ran += 1;
        }
      }
      return ran;
    },
  };

  const doc: FakeDoc = {
    defaultView: win,
    documentElement: { getAttribute: () => null },
    body: { classList: { contains: (cls: string) => rtlBody && cls === "mod-rtl" } },
    fonts: { ready: Promise.resolve() },
  };
  return { win, doc };
}

class FakeMarkdownView {
  file: { path: string; basename: string } | null;
  mode: "source" | "preview";
  viewData: string;
  editorValue: string;
  editorAccessed = false;
  containerEl: PreviewDom;
  contentEl: PreviewDom;

  constructor(opts: {
    file: { path: string; basename: string } | null;
    mode: "source" | "preview";
    viewData: string;
    editorValue?: string;
    win: FakeWin;
    doc: FakeDoc;
    dir?: string;
    computedRtl?: boolean;
  }) {
    this.file = opts.file;
    this.mode = opts.mode;
    this.viewData = opts.viewData;
    this.editorValue = opts.editorValue ?? opts.viewData;
    this.containerEl = new PreviewDom("div", opts.win, opts.doc);
    this.contentEl = new PreviewDom("div", opts.win, opts.doc);
    if (opts.dir) {
      this.containerEl.setAttribute("dir", opts.dir);
    }
    if (opts.computedRtl) {
      this.contentEl.direction = "rtl";
    }
  }

  getMode(): "source" | "preview" {
    return this.mode;
  }

  getViewData(): string {
    return this.viewData;
  }

  get editor(): { getValue(): string } {
    this.editorAccessed = true;
    return { getValue: () => this.editorValue };
  }
}

class FakeRenderChild {
  containerEl: PreviewDom;
  unloaded = false;
  constructor(el: PreviewDom) {
    this.containerEl = el;
  }
  load(): void {}
  unload(): void {
    this.unloaded = true;
  }
}

interface PrintPreviewModule {
  capturePrintPreviewSnapshot(app: unknown, view: unknown): PrintPreviewSnapshot | null;
  PrintPreviewModal: new (
    app: unknown,
    snapshot: PrintPreviewSnapshot,
    options?: PrintPreviewModalOptions,
  ) => {
    modalEl: PreviewDom;
    titleEl: PreviewDom;
    contentEl: PreviewDom;
    opened: boolean;
    closedCalls: number;
    open(): void;
    close(): void;
  };
  registerPrintPreviewCommand(plugin: unknown, options?: Pick<PrintPreviewModalOptions, "renderPreview">): void;
}

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) {
    await Promise.resolve();
  }
};

async function loadPrintPreviewModule(
  win: FakeWin,
  doc: FakeDoc,
  staticExportOverride?: Record<string, unknown>,
): Promise<{
  mod: PrintPreviewModule;
  openedModals: Array<{ close(): void; modalEl: PreviewDom; contentEl: PreviewDom }>;
}> {
  const openedModals: Array<{ close(): void; modalEl: PreviewDom; contentEl: PreviewDom }> = [];

  class FakeModal {
    app: unknown;
    modalEl: PreviewDom;
    titleEl: PreviewDom;
    contentEl: PreviewDom;
    opened = false;
    closedCalls = 0;

    constructor(app: unknown) {
      this.app = app;
      this.modalEl = new PreviewDom("div", win, doc);
      this.titleEl = this.modalEl.createDiv({ cls: "modal-title" });
      this.contentEl = this.modalEl.createDiv({ cls: "modal-content" });
    }

    open(): void {
      this.opened = true;
      openedModals.push(this);
      this.onOpen();
    }

    close(): void {
      this.closedCalls += 1;
      this.onClose();
    }

    onOpen(): void {}
    onClose(): void {}
  }

  const mod = await mockedModule<PrintPreviewModule>(
    new URL("../src/view/printPreviewModal.ts", import.meta.url),
    {
      obsidian: {
        MarkdownView: FakeMarkdownView,
        Modal: FakeModal,
      },
      "../editor/editorInfo.ts": editorInfoMod,
      "../export/paperPresets.ts": paperPresetsMod,
      "../export/sourcePlan.ts": sourcePlanMod,
      "./messages.ts": {
        t: (key: string, values: Record<string, string> = {}) =>
          `${key}${Object.keys(values).length ? `:${JSON.stringify(values)}` : ""}`,
      },
      "./staticExport.ts": staticExportOverride ?? {
        renderPrintPreviewStaticExport: () => ({ ready: Promise.resolve(), dispose() {} }),
      },
    },
    {
      activeWindow: win,
      AbortController,
      Error,
      console: { error() {} },
    },
  );

  return { mod, openedModals };
}

test("capturePrintPreviewSnapshot freezes source/reading snapshots, cssclasses, RTL, and never mutates notes", async () => {
  const { win, doc } = createFakeWin();
  const { mod } = await loadPrintPreviewModule(win, doc);

  let noteMutations = 0;
  const app = {
    metadataCache: {
      getFileCache: () => ({
        frontmatter: {
          cssclasses: ["academic-paper", "wide-notes"],
          cssclass: "wide-notes, custom-print",
        },
      }),
    },
    vault: {
      async modify() { noteMutations += 1; },
      async process() { noteMutations += 1; },
    },
  };

  // Source / Live Preview reads editor.getValue() synchronously and stays immune to later edits.
  const sourceView = new FakeMarkdownView({
    file: { path: "papers/Draft.md", basename: "Draft" },
    mode: "source",
    viewData: "Stale disk viewData",
    editorValue: "# Live editor text",
    win,
    doc,
    dir: "rtl",
  });
  const sourceSnap = mod.capturePrintPreviewSnapshot(app, sourceView)!;
  sourceView.editorValue = "MUTATED LATER";
  assert.equal(sourceSnap.source, "# Live editor text");
  assert.equal(sourceSnap.sourcePath, "papers/Draft.md");
  assert.equal(sourceSnap.title, "Draft");
  assert.deepEqual([...sourceSnap.cssClasses], ["academic-paper", "wide-notes", "custom-print"]);
  assert.equal(sourceSnap.isRtl, true);

  // Reading View reads getViewData() and NEVER touches hidden editor.
  const readingView = new FakeMarkdownView({
    file: { path: "papers/Draft.md", basename: "Draft" },
    mode: "preview",
    viewData: "# Reading view text",
    editorValue: "Hidden stale editor text",
    win,
    doc,
    computedRtl: true,
  });
  const readingSnap = mod.capturePrintPreviewSnapshot(app, readingView)!;
  assert.equal(readingView.editorAccessed, false);
  assert.equal(readingSnap.source, "# Reading view text");
  assert.equal(readingSnap.isRtl, true);

  // View without a file returns null.
  const emptyView = new FakeMarkdownView({ file: null, mode: "preview", viewData: "", win, doc });
  assert.equal(mod.capturePrintPreviewSnapshot(app, emptyView), null);
  assert.equal(noteMutations, 0);
});

test("preset changes dispose previous handle, render fresh in paged mode, and ignore stale async resolutions", async () => {
  const { win, doc } = createFakeWin();
  const { mod } = await loadPrintPreviewModule(win, doc);

  interface RecordedCall {
    request: StaticExportRequest;
    onPagination?: (report: PrintPaginationReport) => void;
    disposed: number;
    abortedAtDispose: boolean;
    measuringDuringCall: boolean;
    resolve: () => void;
    reject: (err: unknown) => void;
  }
  const calls: RecordedCall[] = [];

  const renderPreview = (
    _app: unknown,
    request: StaticExportRequest,
    onPagination?: (report: PrintPaginationReport) => void,
  ): StaticExportHandle => {
    let resolve!: () => void;
    let reject!: (err: unknown) => void;
    const ready = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const host = request.container as unknown as PreviewDom;
    const zoomWrap = host.parentElement?.parentElement;
    const staticRoot = host.createDiv({ cls: "vml-static-content vml-static-paged vml-print-content" });
    staticRoot.offsetHeightValue = 2500;

    const record: RecordedCall = {
      request,
      onPagination,
      disposed: 0,
      abortedAtDispose: false,
      measuringDuringCall: Boolean(zoomWrap?.hasClass("vml-print-preview--measuring")),
      resolve,
      reject,
    };
    calls.push(record);

    return {
      ready,
      dispose(): void {
        record.disposed += 1;
        record.abortedAtDispose = Boolean(request.signal?.aborted);
        staticRoot.remove();
      },
    };
  };

  const modal = new mod.PrintPreviewModal(
    {},
    {
      source: "# Paper\n\nBody text",
      sourcePath: "Paper.md",
      cssClasses: ["custom-cls"],
      isRtl: true,
      title: "Paper",
    },
    { renderPreview },
  );

  modal.open();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].request.mode, "paged");
  assert.equal(calls[0].measuringDuringCall, true, "zoom wrap must disable transform while measuring");

  const sheet = modal.contentEl.querySelector(".vml-print-preview__sheet")!;
  const zoomWrap = modal.contentEl.querySelector(".vml-print-preview__zoom-wrap")!;
  const viewport = modal.contentEl.querySelector(".vml-print-preview__viewport")!;
  viewport.clientWidthValue = 500;

  assert.equal(sheet.hasClass("custom-cls"), true);
  assert.equal(sheet.getAttribute("dir"), "rtl");
  assert.equal(sheet.props["--vml-preview-width"], "718.11px");
  assert.equal(sheet.props["--vml-preview-page-height"], "1046.93px");

  // Switch to Landscape while render #1 is STILL IN FLIGHT!
  const landscapeBtn = modal.contentEl.querySelectorAll(".vml-print-preview__seg-btn")[1];
  landscapeBtn.emit("click");

  assert.equal(calls.length, 2, "switching orientation must start a fresh render");
  assert.equal(calls[0].disposed, 1, "previous in-flight handle must be disposed immediately");
  assert.equal(calls[0].abortedAtDispose, true, "previous signal must be aborted");
  assert.equal(sheet.props["--vml-preview-width"], "1046.93px");
  assert.equal(sheet.props["--vml-preview-page-height"], "718.11px");

  // Stale render #1 tries to report downgrades and resolve AFTER render #2 started -> must be ignored!
  const staleBlock = new PreviewDom("div", win, doc);
  calls[0].onPagination?.({
    totalLayouts: 1,
    unfloated: [staleBlock as unknown as HTMLElement],
    stacked: [],
    breakable: [],
    kept: [],
  });
  calls[0].resolve();
  await flushMicrotasks();

  // Render #2 finishes cleanly with zero downgrades.
  calls[1].onPagination?.({
    totalLayouts: 0,
    unfloated: [],
    stacked: [],
    breakable: [],
    kept: [],
  });
  calls[1].resolve();
  await flushMicrotasks();

  assert.equal(zoomWrap.hasClass("vml-print-preview--measuring"), false);
  const summary = modal.contentEl.querySelector(".vml-print-preview__summary")!;
  assert.equal(summary.querySelectorAll(".vml-print-preview__pill").length, 0, "stale render #1 pills must not appear");
  assert.ok(summary.querySelector(".vml-print-preview__badge--clean"));

  // Guides calculated from contentHeight=2500 and landscape pageHeight=718.11 -> 3 guide lines (718.11, 1436.22, 2154.33).
  const guides = modal.contentEl.querySelectorAll(".vml-print-preview__guide-line");
  assert.equal(guides.length, 3);

  // Toggling page guides hides overlay WITHOUT triggering a re-render.
  const guidesCheckbox = modal.contentEl.querySelector(".vml-print-preview__checkbox")!;
  guidesCheckbox.checked = false;
  guidesCheckbox.emit("change");
  assert.equal(calls.length, 2);
  assert.equal(modal.contentEl.querySelector(".vml-print-preview__guides")!.hasClass("vml-print-preview--hidden"), true);

  // Presentation zoom fits narrow viewport WITHOUT altering --vml-preview-width or re-rendering.
  const zoomBefore = Number(zoomWrap.props["--vml-preview-zoom"]);
  assert.ok(zoomBefore > 0 && zoomBefore < 1, `expected zoom < 1 for 500px viewport vs 1047px sheet, got ${zoomBefore}`);
  viewport.clientWidthValue = 1600;
  win.resizeObservers[0].trigger();
  assert.equal(calls.length, 2, "ResizeObserver must never re-render static export");
  assert.equal(zoomWrap.props["--vml-preview-zoom"], "1");
  assert.equal(sheet.props["--vml-preview-width"], "1046.93px", "measured printable width must remain untouched");

  // Switch to Custom paper and commit a clamped width (200 -> clamped to 320).
  const selects = modal.contentEl.querySelectorAll("select");
  const paperSelect = selects[0];
  const marginSelect = selects[1];
  const scaleSelect = selects[2];
  paperSelect.value = "custom";
  paperSelect.emit("change");
  assert.equal(calls.length, 3);
  assert.equal(calls[1].disposed, 1);
  assert.equal(marginSelect.disabled, true);
  assert.equal(scaleSelect.disabled, true);
  assert.equal(sheet.props["--vml-preview-width"], "700px");

  const customInput = modal.contentEl.querySelector(".vml-print-preview__number-input")!;
  customInput.value = "200";
  customInput.emit("change");
  assert.equal(customInput.value, "320");
  assert.equal(calls.length, 4);
  assert.equal(sheet.props["--vml-preview-width"], "320px");

  // onClose() disposes active handle and disconnects ResizeObserver.
  modal.close();
  assert.equal(calls[3].disposed, 1);
  assert.equal(win.resizeObservers[0].disconnected, true);
  assert.equal(modal.contentEl.children.length, 0);
});

test("real printPagination + staticExport distinguishes unfloat-flow & stack-columns from ordinary flow-text", async () => {
  const { win, doc } = createFakeWin();

  const codeLines = Array.from({ length: 20 }, (_, i) => `const line${i} = ${i};`).join("\n");
  const source = [
    // Block 0: Heavy floating text box -> genuinely downgraded to unfloat-flow
    '<!-- vml {"v":2,"type":"text","wrap":"left"} -->',
    "```ts",
    codeLines,
    "```",
    "<!-- /vml -->",
    "",
    // Block 1: Ordinary non-floating long text-only block -> flow-text (carries .vml-print-flow, NOT a downgrade!)
    '<!-- vml {"v":2,"type":"text"} -->',
    "Ordinary long non-floating text block.",
    "<!-- /vml -->",
    "",
    // Block 2: Side-by-side columns with overflowing table -> genuinely downgraded to stack-columns
    '<!-- vml {"v":2,"width":0.4} -->',
    "![[diagram.png]]",
    "Column text with overflowing table.",
    "<!-- /vml -->",
    "",
    // Block 3: Short media layout -> kept together
    "<!-- vml -->",
    "![[short.png]]",
    "<!-- /vml -->",
  ].join("\n");

  const layoutViewDeps = {
    renderLayout: (slot: PreviewDom, opts: { model: modelMod.LayoutModel }) => {
      const root = slot.createDiv({ cls: "vml-layout" });
      if (opts.model.wrap !== null) {
        root.addClass("vml-layout--wrap", `vml-layout--wrap-${opts.model.wrap}`);
      }
      if (modelMod.hasTextColumns(opts.model)) {
        root.addClass("vml-layout--columns");
        root.rect = { width: 600, height: 220 };
        const media = root.createDiv({ cls: "vml-layout__media" });
        media.rect = { width: 220, height: 200 };
        const right = root.createDiv({ cls: "vml-layout__text vml-layout__text--right" });
        right.rect = { width: 240, height: 180 };
        right.clientWidthValue = 240;
        right.scrollWidthValue = 240;
        const table = right.createEl("table");
        table.clientWidthValue = 240;
        table.scrollWidthValue = 420;
      } else if (modelMod.isTextOnly(opts.model)) {
        root.addClass("vml-layout--text-only");
        const textEl = root.createDiv({ cls: "vml-layout__text vml-layout__text--left" });
        if (opts.model.text.left?.includes("```")) {
          root.rect = { width: 320, height: 640 };
          textEl.createEl("pre", { text: codeLines });
        } else {
          // Tall enough (> 288px) to classify as flow-text, NOT keep-block!
          root.rect = { width: 600, height: 420 };
          textEl.createEl("p", { text: opts.model.text.left ?? "" });
        }
      } else {
        root.rect = { width: 600, height: 180 };
        root.createDiv({ cls: "vml-row" });
      }
      return root;
    },
    applySizing: () => {},
  };

  const sharedGlobals = {
    AbortController,
    Error,
    TypeError,
    crypto: { randomUUID: () => "tok" },
    console: { error() {} },
  };

  const printPaginationMod = await mockedModule<Record<string, unknown>>(
    new URL("../src/view/printPagination.ts", import.meta.url),
    {
      "../layout/floatOrder.ts": floatOrderMod,
      "../layout/model.ts": modelMod,
      "../markdown/print.ts": printMod,
      "./layoutView.ts": layoutViewDeps,
    },
    sharedGlobals,
  );

  const staticExportMod = await mockedModule<{
    renderPrintPreviewStaticExport: (
      app: unknown,
      request: StaticExportRequest,
      onPagination?: (report: PrintPaginationReport) => void,
    ) => StaticExportHandle;
  }>(
    new URL("../src/view/staticExport.ts", import.meta.url),
    {
      obsidian: {
        MarkdownRenderChild: FakeRenderChild,
        MarkdownRenderer: {
          async render(_app: unknown, md: string, content: PreviewDom) {
            for (const match of md.matchAll(/<div data-vml-print="([^"]+)"><\/div>/g)) {
              content.createDiv({ attr: { "data-vml-print": match[1] } });
            }
          },
        },
      },
      "../export/sourcePlan.ts": sourcePlanMod,
      "../layout/floatOrder.ts": floatOrderMod,
      "../layout/model.ts": modelMod,
      "../markdown/crossref.ts": crossrefMod,
      "../markdown/print.ts": printMod,
      "./calloutImages.ts": { applyCalloutImageWidths: () => [] },
      "./crossrefView.ts": {
        refContextOf: () => undefined,
        numbered: (md: string) => md,
        markCaptions: () => {},
      },
      "./layoutView.ts": layoutViewDeps,
      "./messages.ts": { blockWarning: () => null },
      "./printPagination.ts": printPaginationMod,
      "./readingLists.ts": { wrapPrintLists: () => () => {} },
    },
    sharedGlobals,
  );

  let latestReport: PrintPaginationReport | null = null;
  const wrappedRenderer: PrintPreviewModalOptions["renderPreview"] = (app, req, onPagination) => (
    staticExportMod.renderPrintPreviewStaticExport(app, req, (report) => {
      latestReport = report;
      onPagination?.(report);
    })
  );

  const { mod } = await loadPrintPreviewModule(win, doc, staticExportMod);
  const modal = new mod.PrintPreviewModal(
    {},
    { source, sourcePath: "Report.md", cssClasses: [], isRtl: false, title: "Report" },
    { renderPreview: wrappedRenderer },
  );

  modal.open();
  await flushMicrotasks();

  assert.ok(latestReport);
  const report = latestReport as PrintPaginationReport;
  assert.equal(report.totalLayouts, 4);
  assert.equal(report.unfloated.length, 1, "only block 0 is genuinely unfloat-flow");
  assert.equal(report.stacked.length, 1, "only block 2 is genuinely stack-columns");
  assert.equal(report.breakable.length, 1, "ordinary flow-text block 1 belongs in breakable, NOT unfloated");
  assert.equal(report.kept.length, 1, "short block 3 is kept");

  // Confirm block 1 DOES have .vml-print-flow in DOM yet was NOT counted as unfloated!
  const slot1Layout = modal.contentEl.querySelector('[data-vml-print="tok-1"]')?.querySelector(".vml-layout");
  assert.equal(slot1Layout?.hasClass("vml-print-flow"), true);
  assert.equal(report.unfloated.includes(slot1Layout as unknown as HTMLElement), false);

  // Summary bar shows 1 unfloated pill + 1 stacked pill = 2 pills total.
  const pills = modal.contentEl.querySelectorAll(".vml-print-preview__pill");
  assert.equal(pills.length, 2);
  assert.equal(pills[0].hasClass("vml-print-preview__pill--unfloated"), true);
  assert.equal(pills[1].hasClass("vml-print-preview__pill--stacked"), true);

  // Clicking pill #1 scrolls to and briefly highlights the unfloated block.
  const unfloatedTarget = report.unfloated[0] as unknown as PreviewDom;
  pills[0].emit("click");
  assert.equal(unfloatedTarget.scrollIntoViewCalls.length, 1);
  assert.equal(unfloatedTarget.hasClass("vml-print-preview__highlight"), true);

  // Clicking pill #2 moves highlight from block 0 to stacked block 2.
  const stackedTarget = report.stacked[0] as unknown as PreviewDom;
  pills[1].emit("click");
  assert.equal(unfloatedTarget.hasClass("vml-print-preview__highlight"), false);
  assert.equal(stackedTarget.scrollIntoViewCalls.length, 1);
  assert.equal(stackedTarget.hasClass("vml-print-preview__highlight"), true);

  // Highlight clears automatically when timer fires.
  win.flushTimers(2500);
  assert.equal(stackedTarget.hasClass("vml-print-preview__highlight"), false);

  modal.close();
});

test("cascade-unfloated companion floats appear in unfloated (not kept), and flow-text alone reports no downgrades", async () => {
  const { win, doc } = createFakeWin();
  const codeLines = Array.from({ length: 20 }, (_, i) => `const line${i} = ${i};`).join("\n");
  const cascadeSource = [
    // Block 0: Medium floating text box that relies on companion text after block 1.
    '<!-- vml {"v":2,"type":"text","wrap":"left"} -->',
    "Medium floating card needing companion text.",
    "<!-- /vml -->",
    // Block 1: Heavy floating code block that unfloats on pass 1, clearing block 0's companion text.
    '<!-- vml {"v":2,"type":"text","wrap":"right"} -->',
    "```ts",
    codeLines,
    "```",
    "<!-- /vml -->",
    "Companion paragraph after both.",
  ].join("\n");

  const sharedGlobals = {
    AbortController,
    Error,
    TypeError,
    crypto: { randomUUID: () => "tok" },
    console: { error() {} },
  };

  let blockIdx = 0;
  const layoutViewDeps = {
    renderLayout: (slot: PreviewDom, opts: { model: modelMod.LayoutModel }) => {
      const idx = blockIdx++;
      const root = slot.createDiv({ cls: "vml-layout vml-layout--text-only" });
      if (opts.model.wrap !== null) {
        root.addClass("vml-layout--wrap", `vml-layout--wrap-${opts.model.wrap}`);
      }
      const textEl = root.createDiv({ cls: "vml-layout__text vml-layout__text--left" });
      if (idx === 0) {
        // Height 320px > shortTextBudget (288px) -> keeps float ONLY while companion exists, then cascade-unfloats!
        root.rect = { width: 300, height: 320 };
        textEl.createEl("p", { text: "Medium floating card needing companion text." });
      } else {
        root.rect = { width: 320, height: 640 };
        textEl.createEl("pre", { text: codeLines });
      }
      return root;
    },
    applySizing: () => {},
  };

  const printPaginationMod = await mockedModule<Record<string, unknown>>(
    new URL("../src/view/printPagination.ts", import.meta.url),
    {
      "../layout/floatOrder.ts": floatOrderMod,
      "../layout/model.ts": modelMod,
      "../markdown/print.ts": printMod,
      "./layoutView.ts": layoutViewDeps,
    },
    sharedGlobals,
  );

  const staticExportMod = await mockedModule<{
    renderPrintPreviewStaticExport: (
      app: unknown,
      request: StaticExportRequest,
      onPagination?: (report: PrintPaginationReport) => void,
    ) => StaticExportHandle;
  }>(
    new URL("../src/view/staticExport.ts", import.meta.url),
    {
      obsidian: {
        MarkdownRenderChild: FakeRenderChild,
        MarkdownRenderer: {
          async render(_app: unknown, md: string, content: PreviewDom) {
            for (const match of md.matchAll(/<div data-vml-print="([^"]+)"><\/div>/g)) {
              content.createDiv({ attr: { "data-vml-print": match[1] } });
            }
            content.createEl("p", { text: "Companion paragraph after both." });
          },
        },
      },
      "../export/sourcePlan.ts": sourcePlanMod,
      "../layout/floatOrder.ts": floatOrderMod,
      "../layout/model.ts": modelMod,
      "../markdown/crossref.ts": crossrefMod,
      "../markdown/print.ts": printMod,
      "./calloutImages.ts": { applyCalloutImageWidths: () => [] },
      "./crossrefView.ts": {
        refContextOf: () => undefined,
        numbered: (md: string) => md,
        markCaptions: () => {},
      },
      "./layoutView.ts": layoutViewDeps,
      "./messages.ts": { blockWarning: () => null },
      "./printPagination.ts": printPaginationMod,
      "./readingLists.ts": { wrapPrintLists: () => () => {} },
    },
    sharedGlobals,
  );

  const host = new PreviewDom("div", win, doc);
  let cascadeReport: PrintPaginationReport | null = null;
  const handle = staticExportMod.renderPrintPreviewStaticExport(
    {},
    { source: cascadeSource, sourcePath: "Cascade.md", container: host as unknown as HTMLElement, mode: "paged" },
    (report) => {
      cascadeReport = report;
    },
  );
  await handle.ready;
  assert.ok(cascadeReport);
  const resolved = cascadeReport as PrintPaginationReport;
  assert.equal(resolved.totalLayouts, 2);
  assert.equal(resolved.unfloated.length, 2, "both primary and cascade-unfloated floats must be reported");
  assert.equal(resolved.kept.length, 0, "cascade-unfloated float must not remain in kept");
  handle.dispose();

  // Ordinary flow-text block alone produces zero downgrades -> clean badge in modal summary.
  const { mod } = await loadPrintPreviewModule(win, doc);
  const flowOnlyModal = new mod.PrintPreviewModal(
    {},
    { source: "# Plain\n\nBody", sourcePath: "Plain.md", cssClasses: [], isRtl: false, title: "Plain" },
    {
      renderPreview: (_app, _req, onPagination) => {
        const flowEl = new PreviewDom("div", win, doc);
        flowEl.addClass("vml-layout", "vml-print-flow");
        onPagination?.({
          totalLayouts: 1,
          unfloated: [],
          stacked: [],
          breakable: [flowEl as unknown as HTMLElement],
          kept: [],
        });
        return { ready: Promise.resolve(), dispose() {} };
      },
    },
  );
  flowOnlyModal.open();
  await flushMicrotasks();
  const summary = flowOnlyModal.contentEl.querySelector(".vml-print-preview__summary")!;
  assert.ok(summary.querySelector(".vml-print-preview__badge--clean"));
  assert.equal(summary.querySelectorAll(".vml-print-preview__pill").length, 0);
  flowOnlyModal.close();
});

test("registerPrintPreviewCommand works without desktop gate, has no default hotkey, and closes open modal on unload", async () => {
  const { win, doc } = createFakeWin();
  const { mod, openedModals } = await loadPrintPreviewModule(win, doc);

  const registeredCommands: Array<{ id: string; name: string; hotkeys?: unknown; checkCallback?: (checking: boolean) => boolean }> = [];
  const unloadCallbacks: Array<() => void> = [];
  let activeView: FakeMarkdownView | null = null;
  let noteMutations = 0;

  const app = {
    workspace: {
      getActiveViewOfType: () => activeView,
    },
    metadataCache: {
      getFileCache: () => null,
    },
    vault: {
      async modify() { noteMutations += 1; },
      async process() { noteMutations += 1; },
    },
  };

  const plugin = {
    app,
    register(cb: () => void) {
      unloadCallbacks.push(cb);
    },
    addCommand(cmd: { id: string; name: string; hotkeys?: unknown; checkCallback?: (checking: boolean) => boolean }) {
      registeredCommands.push(cmd);
    },
  };

  let disposeCount = 0;
  mod.registerPrintPreviewCommand(plugin, {
    renderPreview: () => ({
      ready: new Promise<void>(() => {}),
      dispose() {
        disposeCount += 1;
      },
    }),
  });

  assert.equal(registeredCommands.length, 1);
  const cmd = registeredCommands[0];
  assert.equal(cmd.id, "preview-print-layout");
  assert.equal(cmd.name, "cmdPreviewPrint");
  assert.equal(cmd.hotkeys, undefined);
  assert.equal(cmd.checkCallback?.(true), false, "disabled when no active MarkdownView");

  // Activate a note and open preview modal.
  activeView = new FakeMarkdownView({
    file: { path: "Note.md", basename: "Note" },
    mode: "preview",
    viewData: "# Hello",
    win,
    doc,
  });
  assert.equal(cmd.checkCallback?.(true), true);
  assert.equal(cmd.checkCallback?.(false), true);
  assert.equal(openedModals.length, 1);

  // Plugin unload closes the active modal and disposes its active static export handle!
  for (const cb of unloadCallbacks) cb();
  assert.equal(disposeCount, 1);
  assert.equal(cmd.checkCallback?.(true), false, "command disabled after plugin unload");
  assert.equal(noteMutations, 0);
});

test("empty or frontmatter-only note displays empty state without invoking static export renderer", async () => {
  const { win, doc } = createFakeWin();
  const { mod } = await loadPrintPreviewModule(win, doc);

  let renderCalls = 0;
  const modal = new mod.PrintPreviewModal(
    {},
    {
      source: "---\ntitle: Empty\n---\n\n   \n",
      sourcePath: "Empty.md",
      cssClasses: [],
      isRtl: false,
      title: "Empty",
    },
    {
      renderPreview: () => {
        renderCalls += 1;
        return { ready: Promise.resolve(), dispose() {} };
      },
    },
  );

  modal.open();
  assert.equal(renderCalls, 0);
  const status = modal.contentEl.querySelector(".vml-print-preview__status");
  assert.equal(status?.text, "printPreviewEmpty");
  modal.close();
});
