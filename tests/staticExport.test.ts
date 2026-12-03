import assert from "node:assert/strict";
import { test } from "node:test";

import type { AdjustableMediaApi, StaticExportHandle, StaticExportRequest } from "../src/export/contract.ts";
import * as sourcePlanMod from "../src/export/sourcePlan.ts";
import * as formatV2Mod from "../src/format/v2.ts";
import * as floatOrderMod from "../src/layout/floatOrder.ts";
import * as modelMod from "../src/layout/model.ts";
import * as rowGeometryMod from "../src/layout/rowGeometry.ts";
import * as crossrefMod from "../src/markdown/crossref.ts";
import * as printMod from "../src/markdown/print.ts";
import { mockedModule } from "./support/mockedModule.ts";

interface FakeWin {
  getComputedStyle: (el: ExportDom) => { display: string; fontSize: string; lineHeight: string };
  setTimeout: (callback: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
  timers: Map<number, { callback: () => void; ms: number }>;
  flushTimers: (maxMs?: number) => number;
  Event?: new (type: string, opts?: { bubbles?: boolean }) => { type: string };
  MutationObserver?: new (cb: () => void) => FakeMutationObserver;
}

interface FakeDoc {
  defaultView: FakeWin | null;
  fonts?: { ready: Promise<void> };
}

class FakeMutationObserver {
  static instances: FakeMutationObserver[] = [];
  callback: () => void;
  observed = false;
  disconnected = false;
  constructor(callback: () => void) {
    this.callback = callback;
    FakeMutationObserver.instances.push(this);
  }
  observe(): void {
    this.observed = true;
  }
  disconnect(): void {
    this.disconnected = true;
  }
}

class ExportDom {
  nodeType = 1;
  tagName: string;
  children: ExportDom[] = [];
  parentElement: ExportDom | null = null;
  classes = new Set<string>();
  attributes: Record<string, string> = {};
  props: Record<string, string> = {};
  text = "";
  display = "block";
  fontSize = "16px";
  lineHeight = "24px";
  isConnected = true;
  rect: { width: number; height: number } | ((el: ExportDom) => { width: number; height: number }) = { width: 800, height: 100 };
  clientWidthValue = 0;
  scrollWidthValue = 0;
  listeners = new Map<string, Set<() => void>>();
  win: FakeWin;
  doc: FakeDoc;

  complete = true;
  naturalWidth = 0;
  decode?: () => Promise<void>;
  readyState = 0;
  preload = "metadata";
  controls = false;
  seeking = false;
  currentSrc = "";
  error: unknown = null;
  networkState = 0;
  viewBox?: { baseVal: { width: number; height: number } };

  constructor(tag: string, win: FakeWin, doc: FakeDoc) {
    this.tagName = tag.toUpperCase();
    this.win = win;
    this.doc = doc;
  }

  get id(): string {
    return this.attributes.id ?? "";
  }

  set id(value: string) {
    this.attributes.id = value;
  }

  get dataset(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.attributes)) {
      if (k.startsWith("data-")) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
        out[camel] = v;
      }
    }
    return out;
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

  getBoundingClientRect(): { width: number; height: number } {
    return typeof this.rect === "function" ? this.rect(this) : this.rect;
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

  appendChild(child: ExportDom): ExportDom {
    return this.insertBefore(child, null);
  }

  insertBefore(child: ExportDom, before: ExportDom | null): ExportDom {
    if (child.parentElement) child.remove();
    const at = before ? this.children.indexOf(before) : this.children.length;
    this.children.splice(at < 0 ? this.children.length : at, 0, child);
    child.parentElement = this;
    return child;
  }

  after(node: ExportDom): void {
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

  dispatchEvent(): boolean {
    return true;
  }

  private makeChild(tag: string, opts?: { cls?: string; attr?: Record<string, string>; text?: string }): ExportDom {
    const el = new ExportDom(tag, this.win, this.doc);
    if (opts?.cls) el.addClass(opts.cls);
    if (opts?.attr) Object.assign(el.attributes, opts.attr);
    if (opts?.text) el.text = opts.text;
    return this.appendChild(el);
  }

  createEl(tag: string, opts?: { cls?: string; attr?: Record<string, string>; text?: string }): ExportDom {
    return this.makeChild(tag, opts);
  }

  createDiv(opts?: { cls?: string; attr?: Record<string, string>; text?: string }): ExportDom {
    return this.makeChild("div", opts);
  }

  createSpan(opts?: { cls?: string; attr?: Record<string, string>; text?: string }): ExportDom {
    return this.makeChild("span", opts);
  }

  addEventListener(event: string, listener: () => void): void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
  }

  removeEventListener(event: string, listener: () => void): void {
    this.listeners.get(event)?.delete(listener);
  }

  emit(event: string): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      listener();
    }
  }

  matches(selector: string): boolean {
    return selector.split(",").some((part) => matchesCompound(this, part.trim()));
  }

  querySelectorAll(selector: string): ExportDom[] {
    const parts = selector.split(",").map((part) => part.trim());
    const found: ExportDom[] = [];
    const seen = new Set<ExportDom>();
    const add = (el: ExportDom): void => {
      if (!seen.has(el)) {
        seen.add(el);
        found.push(el);
      }
    };
    const walk = (node: ExportDom, directOnly: boolean, compound: string): void => {
      for (const child of node.children) {
        if (matchesCompound(child, compound)) add(child);
        if (!directOnly) walk(child, false, compound);
      }
    };
    for (const part of parts) {
      if (part.startsWith(":scope >")) {
        walk(this, true, part.slice(":scope >".length).trim());
      } else if (part.includes(" > ")) {
        const [parentSel, childSel] = part.split(" > ").map((s) => s.trim());
        for (const parent of this.querySelectorAll(parentSel)) {
          walk(parent, true, childSel);
        }
      } else {
        walk(this, false, part);
      }
    }
    return found;
  }

  querySelector(selector: string): ExportDom | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matchesCompound(el: ExportDom, raw: string): boolean {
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

function createFakeWin(): FakeWin {
  let nextId = 1;
  const timers = new Map<number, { callback: () => void; ms: number }>();
  return {
    timers,
    Event: class {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    },
    MutationObserver: FakeMutationObserver,
    getComputedStyle(el: ExportDom) {
      return { display: el.display, fontSize: el.fontSize, lineHeight: el.lineHeight };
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
}

class FakeRenderChild {
  containerEl: ExportDom;
  loaded = false;
  unloaded = false;
  cleanups: Array<() => void> = [];
  constructor(el: ExportDom) {
    this.containerEl = el;
  }
  load(): void {
    this.loaded = true;
  }
  register(cb: () => void): void {
    this.cleanups.push(cb);
  }
  unload(): void {
    if (this.unloaded) return;
    this.unloaded = true;
    const fns = [...this.cleanups];
    this.cleanups = [];
    for (const fn of fns) fn();
  }
}

interface StaticHarnessOptions {
  renderMarkdown?: (md: string, content: ExportDom) => Promise<void> | void;
  renderLayoutImpl?: (slot: ExportDom, opts: {
    model: modelMod.LayoutModel;
    effectiveSkip: number | null;
    renderTasks?: Promise<void>[];
    staticExport?: boolean;
    signal?: AbortSignal;
    refs?: { index: crossrefMod.RefIndex; language: crossrefMod.RefLanguage };
  }) => ExportDom;
  fontsReady?: Promise<void>;
  detachedDoc?: boolean;
}

async function createStaticHarness(options: StaticHarnessOptions = {}) {
  const win = createFakeWin();
  const doc: FakeDoc = {
    defaultView: options.detachedDoc ? null : win,
    fonts: { ready: options.fontsReady ?? Promise.resolve() },
  };
  const container = new ExportDom("div", win, doc);

  const children: FakeRenderChild[] = [];
  const appliedSizing: Array<{ root: ExportDom; model: modelMod.LayoutModel }> = [];
  const calloutCalls: Array<{ target: ExportDom; count: number }> = [];
  const wrappedLists: ExportDom[] = [];
  let listCleanupCount = 0;
  let lastRenderedMarkdown = "";
  let lastMarkCaptions: { markdown: string; leadingContext?: string } | null = null;
  let lastLayoutOpts: Array<{
    staticExport?: boolean;
    renderWebEmbeds?: boolean;
    waitForVideoFrames?: boolean;
    signal?: AbortSignal;
    effectiveSkip: number | null;
  }> = [];
  const consoleErrors: unknown[][] = [];

  class TrackedChild extends FakeRenderChild {
    constructor(el: ExportDom) {
      super(el);
      children.push(this);
    }
  }

  const defaultRenderMarkdown = (md: string, content: ExportDom): void => {
    for (const match of md.matchAll(/<div data-vml-print="([^"]+)"><\/div>/g)) {
      content.createDiv({ attr: { "data-vml-print": match[1] } });
    }
  };

  const defaultRenderLayout = (slot: ExportDom, opts: {
    model: modelMod.LayoutModel;
    effectiveSkip: number | null;
  }): ExportDom => {
    if (opts.model.wrap !== null && opts.effectiveSkip !== null && opts.effectiveSkip > 0) {
      const spacer = slot.createDiv({ cls: `vml-wrap-skip vml-wrap-skip--${opts.model.wrap}` });
      spacer.setCssProps({ "--vml-skip": String(opts.effectiveSkip) });
    }
    const root = slot.createDiv({ cls: "vml-layout" });
    if (opts.model.wrap !== null) {
      root.addClass("vml-layout--wrap", `vml-layout--wrap-${opts.model.wrap}`);
    }
    if (modelMod.isTextOnly(opts.model)) {
      root.addClass("vml-layout--text-only");
      const textEl = root.createDiv({ cls: "vml-layout__text vml-layout__text--left" });
      textEl.createEl("p", { text: opts.model.text.left ?? "" });
    } else {
      root.createDiv({ cls: "vml-row" });
    }
    return root;
  };

  const layoutViewDeps = {
    renderLayout: (slot: ExportDom, opts: {
      model: modelMod.LayoutModel;
      effectiveSkip: number | null;
      renderTasks?: Promise<void>[];
      staticExport?: boolean;
      renderWebEmbeds?: boolean;
      waitForVideoFrames?: boolean;
      signal?: AbortSignal;
      refs?: { index: crossrefMod.RefIndex; language: crossrefMod.RefLanguage };
    }) => {
      lastLayoutOpts.push({
        staticExport: opts.staticExport,
        renderWebEmbeds: opts.renderWebEmbeds,
        waitForVideoFrames: opts.waitForVideoFrames,
        signal: opts.signal,
        effectiveSkip: opts.effectiveSkip,
      });
      return (options.renderLayoutImpl ?? defaultRenderLayout)(slot, opts);
    },
    applySizing: (root: ExportDom, model: modelMod.LayoutModel) => {
      appliedSizing.push({ root, model });
    },
  };

  const sharedGlobals = {
    AbortController,
    Error,
    TypeError,
    crypto: { randomUUID: () => "tok" },
    console: {
      error: (...args: unknown[]) => {
        consoleErrors.push(args);
      },
    },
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

  const mod = await mockedModule<{
    renderStaticExport: (app: unknown, request: StaticExportRequest) => StaticExportHandle;
    createExportApi: (app: unknown) => { api: AdjustableMediaApi; dispose(): void };
    isInsideStaticExport: (el: ExportDom) => boolean;
  }>(
    new URL("../src/view/staticExport.ts", import.meta.url),
    {
      obsidian: {
        MarkdownRenderChild: TrackedChild,
        MarkdownRenderer: {
          async render(_app: unknown, md: string, content: ExportDom) {
            lastRenderedMarkdown = md;
            if (options.renderMarkdown) {
              await options.renderMarkdown(md, content);
            } else {
              defaultRenderMarkdown(md, content);
            }
          },
        },
      },
      "../export/sourcePlan.ts": sourcePlanMod,
      "../layout/floatOrder.ts": floatOrderMod,
      "../layout/model.ts": modelMod,
      "../markdown/crossref.ts": crossrefMod,
      "../markdown/print.ts": printMod,
      "./calloutImages.ts": {
        applyCalloutImageWidths: (_app: unknown, target: ExportDom, _path: string, sources: unknown[]) => {
          calloutCalls.push({ target, count: sources.length });
          return [];
        },
      },
      "./crossrefView.ts": {
        refContextOf: (text: string) => ({
          index: crossrefMod.collectRefs(text.split("\n")),
          language: "en" as const,
        }),
        numbered: (md: string, refs?: { index: crossrefMod.RefIndex; language: crossrefMod.RefLanguage }) => (
          refs ? crossrefMod.numberMarkdown(md, refs.index, refs.language) : md
        ),
        markCaptions: (_el: unknown, markdown: string, leadingContext?: string) => {
          lastMarkCaptions = { markdown, leadingContext };
        },
      },
      "./layoutView.ts": layoutViewDeps,
      "./messages.ts": { blockWarning: () => null },
      "./printPagination.ts": printPaginationMod,
      "./readingLists.ts": {
        wrapPrintLists: (roots: readonly ExportDom[]) => {
          wrappedLists.push(...roots);
          return () => {
            listCleanupCount += 1;
          };
        },
      },
    },
    sharedGlobals,
  );

  return {
    win,
    doc,
    container,
    children,
    appliedSizing,
    calloutCalls,
    wrappedLists,
    consoleErrors,
    get listCleanupCount() { return listCleanupCount; },
    get lastRenderedMarkdown() { return lastRenderedMarkdown; },
    get lastMarkCaptions() { return lastMarkCaptions; },
    get lastLayoutOpts() { return lastLayoutOpts; },
    resetLayoutOpts() { lastLayoutOpts = []; },
    ...mod,
  };
}

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
  }
};

test("continuous mode avoids pagination downgrades, preserves caller siblings, wraps lists, and cleans up on idempotent dispose", async () => {
  const codeLines = Array.from({ length: 24 }, (_, i) => `const v${i} = ${i};`).join("\n");
  const source = [
    "# Title",
    '<!-- vml {"v":2,"type":"text","wrap":"left","skip":2} -->',
    "```ts",
    codeLines,
    "```",
    "<!-- /vml -->",
    "- First item beside float",
    "",
    "> [!note] Callout",
    '> <!-- vml {"v":2,"scope":"callout-image","rows":[{"width":0.5}]} -->',
    "> ![[pic.png]]",
    "> <!-- /vml -->",
  ].join("\n");

  const h = await createStaticHarness({
    renderMarkdown(md, content) {
      content.createEl("h1", { text: "Title" });
      for (const match of md.matchAll(/<div data-vml-print="([^"]+)"><\/div>/g)) {
        content.createDiv({ attr: { "data-vml-print": match[1] } });
      }
      const ul = content.createEl("ul");
      ul.createEl("li", { text: "First item beside float" });
    },
    renderLayoutImpl(slot, opts) {
      const root = slot.createDiv({ cls: "vml-layout vml-layout--text-only vml-layout--wrap vml-layout--wrap-left" });
      root.rect = { width: 320, height: 900 };
      const textEl = root.createDiv({ cls: "vml-layout__text vml-layout__text--left" });
      textEl.createEl("pre", { text: codeLines });
      void opts;
      return root;
    },
  });

  const sibling = h.container.createDiv({ cls: "caller-sibling" });
  const handle = h.renderStaticExport({}, {
    source,
    sourcePath: "note.md",
    container: h.container as unknown as HTMLElement,
    mode: "continuous",
  });
  await handle.ready;

  // Caller sibling untouched; one owned `.vml-static-content.vml-static-continuous` appended.
  assert.equal(h.container.children.length, 2);
  assert.equal(h.container.children[0], sibling);
  const root = h.container.children[1];
  assert.equal(root.hasClass("vml-static-content"), true);
  assert.equal(root.hasClass("vml-static-continuous"), true);
  assert.equal(root.hasClass("vml-static-paged"), false);
  assert.equal(root.hasClass("vml-print-content"), false);
  assert.equal(h.isInsideStaticExport(root), true);
  assert.equal(h.isInsideStaticExport(sibling), false);

  // Continuous mode NEVER unfloats heavy floats or adds keep-with-next pagination classes!
  const layout = root.querySelector(".vml-layout")!;
  assert.equal(layout.hasClass("vml-layout--wrap"), true);
  assert.equal(layout.hasClass("vml-print-flow"), false);
  assert.equal(root.querySelector("h1")!.hasClass("vml-print-keep-with-next"), false);

  // Continuous mode STILL runs staticExport layout flag, applySizing, callout widths, and adjacent list wrapping!
  assert.equal(h.lastLayoutOpts[0]?.staticExport, true);
  assert.equal(h.appliedSizing.length, 1);
  assert.equal(h.calloutCalls.length, 1);
  assert.equal(h.wrappedLists.length, 1);
  assert.equal(h.children[0]?.loaded, true);

  // dispose() cleans up lists, unloads child, removes owned root, leaves sibling intact, and is idempotent.
  handle.dispose();
  handle.dispose();
  assert.equal(h.listCleanupCount, 1);
  assert.equal(h.children[0]?.unloaded, true);
  assert.deepEqual(h.container.children, [sibling]);
  assert.equal(h.win.timers.size, 0);
});

test("upfront validation rejects detached/zero-width containers and pre-aborted signals without mutating container", async () => {
  const h = await createStaticHarness();
  const sibling = h.container.createDiv({ cls: "keep" });

  // Detached container.
  h.container.isConnected = false;
  const detached = h.renderStaticExport({}, {
    source: "Hello",
    sourcePath: "note.md",
    container: h.container as unknown as HTMLElement,
    mode: "continuous",
  });
  await assert.rejects(() => detached.ready, /connected/i);
  assert.deepEqual(h.container.children, [sibling]);

  // Zero-width container.
  h.container.isConnected = true;
  h.container.rect = { width: 0, height: 100 };
  const zeroWidth = h.renderStaticExport({}, {
    source: "Hello",
    sourcePath: "note.md",
    container: h.container as unknown as HTMLElement,
    mode: "continuous",
  });
  await assert.rejects(() => zeroWidth.ready, /non-zero width/i);
  assert.deepEqual(h.container.children, [sibling]);

  // Pre-aborted signal.
  h.container.rect = { width: 800, height: 100 };
  const ac = new AbortController();
  ac.abort();
  const preAborted = h.renderStaticExport({}, {
    source: "Hello",
    sourcePath: "note.md",
    container: h.container as unknown as HTMLElement,
    mode: "continuous",
    signal: ac.signal,
  });
  await assert.rejects(() => preAborted.ready, (err: unknown) => err instanceof Error && err.name === "AbortError");
  preAborted.dispose();
  assert.deepEqual(h.container.children, [sibling]);
});

test("mid-flight abort and pre-settlement dispose reject with AbortError and clean up timers, DOM, and child", async () => {
  // Case 1: mid-flight AbortSignal abort while layout task is pending.
  const h1 = await createStaticHarness({
    renderLayoutImpl(slot, opts) {
      opts.renderTasks?.push(new Promise<void>(() => {}));
      return slot.createDiv({ cls: "vml-layout" });
    },
  });
  const ac = new AbortController();
  const handle1 = h1.renderStaticExport({}, {
    source: "<!-- vml -->\n![[a.png]]\n<!-- /vml -->",
    sourcePath: "note.md",
    container: h1.container as unknown as HTMLElement,
    mode: "continuous",
    signal: ac.signal,
  });
  await flushMicrotasks();
  assert.equal(h1.container.children.length, 1);
  assert.equal(h1.win.timers.size, 1);

  ac.abort();
  await assert.rejects(() => handle1.ready, (err: unknown) => err instanceof Error && err.name === "AbortError");
  assert.equal(h1.container.children.length, 0);
  assert.equal(h1.children[0]?.unloaded, true);
  assert.equal(h1.win.timers.size, 0);
  assert.equal(h1.lastLayoutOpts[0]?.signal?.aborted, true);

  // Case 2: pre-settlement dispose() rejects ready with AbortError.
  const h2 = await createStaticHarness({
    renderLayoutImpl(slot, opts) {
      opts.renderTasks?.push(new Promise<void>(() => {}));
      return slot.createDiv({ cls: "vml-layout" });
    },
  });
  const handle2 = h2.renderStaticExport({}, {
    source: "<!-- vml -->\n![[a.png]]\n<!-- /vml -->",
    sourcePath: "note.md",
    container: h2.container as unknown as HTMLElement,
    mode: "paged",
  });
  await flushMicrotasks();
  handle2.dispose();
  await assert.rejects(() => handle2.ready, (err: unknown) => err instanceof Error && err.name === "AbortError");
  assert.equal(h2.container.children.length, 0);
  assert.equal(h2.children[0]?.unloaded, true);
  assert.equal(h2.win.timers.size, 0);
});

test("unified timeoutMs covers Markdown render + stalled tasks + videos (Chromium initial ns=3, seeking, sourceless, errored)", async () => {
  // Case 1: Chromium newly inserted <video src="...#t=0.001"> starts at readyState=0, networkState=3
  // before async loadstart; waitForVideoFrames: true MUST wait until readyState >= 2 && !seeking
  // (ignoring initial networkState=3 and waiting past loadeddata while seeking=true), while errored
  // and source-less <video></video> elements settle immediately.
  let activeVideo: ExportDom | null = null;
  const h = await createStaticHarness({
    renderLayoutImpl(slot) {
      const root = slot.createDiv({ cls: "vml-layout" });
      activeVideo = root.createEl("video", { attr: { src: "clip.mp4#t=0.001" } });
      activeVideo.readyState = 0;
      activeVideo.networkState = 3; // Chromium's synchronous initial NETWORK_NO_SOURCE before loadstart!
      activeVideo.preload = "metadata";

      const erroredVideo = root.createEl("video", { attr: { src: "dead.mp4" } });
      erroredVideo.readyState = 0;
      erroredVideo.error = { code: 4 }; // Terminal error — settles immediately!

      const emptyVideo = root.createEl("video"); // No src / currentSrc / <source> — settles immediately!
      emptyVideo.readyState = 0;
      emptyVideo.networkState = 0;
      return root;
    },
  });
  let done = false;
  const handle = h.renderStaticExport({}, {
    source: "<!-- vml -->\n![[clip.mp4]]\n<!-- /vml -->",
    sourcePath: "note.md",
    container: h.container as unknown as HTMLElement,
    mode: "continuous",
    timeoutMs: 2500,
    waitForVideoFrames: true,
  });
  void handle.ready.then(() => { done = true; });
  await flushMicrotasks();

  // Must NOT skip early despite initial networkState === 3!
  assert.equal(done, false);
  assert.equal(h.lastLayoutOpts[0]?.waitForVideoFrames, true);
  assert.equal(activeVideo!.preload, "auto");
  assert.deepEqual([...h.win.timers.values()].map((t) => t.ms), [2500]);

  // Simulate #t=0.001 seek still in progress when loadeddata arrives: must wait for seeked!
  activeVideo!.networkState = 1;
  activeVideo!.readyState = 2;
  activeVideo!.seeking = true;
  activeVideo!.emit("loadeddata");
  await flushMicrotasks();
  assert.equal(done, false);

  // Once seek finishes (seeking=false) and seeked fires, ready resolves immediately and cleans up listeners/timers.
  activeVideo!.seeking = false;
  activeVideo!.readyState = 4;
  activeVideo!.emit("seeked");
  await handle.ready;
  assert.equal(done, true);
  assert.equal(h.win.timers.size, 0);
  assert.equal(activeVideo!.listeners.get("loadeddata")?.size ?? 0, 0);
  assert.equal(activeVideo!.listeners.get("canplay")?.size ?? 0, 0);
  assert.equal(activeVideo!.listeners.get("seeked")?.size ?? 0, 0);
  handle.dispose();

  // Case 2: stalled layout task hits custom timeoutMs and still resolves cleanly while aborting layout signal.
  const hTimeout = await createStaticHarness({
    renderLayoutImpl(slot, opts) {
      opts.renderTasks?.push(new Promise<void>(() => {}));
      return slot.createDiv({ cls: "vml-layout" });
    },
  });
  const handleTimeout = hTimeout.renderStaticExport({}, {
    source: "<!-- vml -->\n![[a.png]]\n<!-- /vml -->",
    sourcePath: "note.md",
    container: hTimeout.container as unknown as HTMLElement,
    mode: "continuous",
    timeoutMs: 400,
  });
  await flushMicrotasks();
  assert.deepEqual([...hTimeout.win.timers.values()].map((t) => t.ms), [400]);
  hTimeout.win.flushTimers(400);
  await handleTimeout.ready;
  assert.equal(hTimeout.win.timers.size, 0);
  assert.equal(hTimeout.lastLayoutOpts[0]?.signal?.aborted, true);
  handleTimeout.dispose();

  // Case 3: deadline expires DURING slow MarkdownRenderer.render -> subsequent tasks & media do NOT get a fresh timer.
  let finishSlowRender!: () => void;
  const hSlowMd = await createStaticHarness({
    renderMarkdown(md, content) {
      return new Promise<void>((resolve) => {
        finishSlowRender = () => {
          for (const match of md.matchAll(/<div data-vml-print="([^"]+)"><\/div>/g)) {
            content.createDiv({ attr: { "data-vml-print": match[1] } });
          }
          resolve();
        };
      });
    },
    renderLayoutImpl(slot, opts) {
      opts.renderTasks?.push(new Promise<void>(() => {}));
      const root = slot.createDiv({ cls: "vml-layout" });
      const pendingImg = root.createEl("img");
      pendingImg.complete = false;
      return root;
    },
  });
  const handleSlowMd = hSlowMd.renderStaticExport({}, {
    source: "<!-- vml -->\n![[a.png]]\n<!-- /vml -->",
    sourcePath: "note.md",
    container: hSlowMd.container as unknown as HTMLElement,
    mode: "continuous",
    timeoutMs: 300,
  });
  await flushMicrotasks();
  // Unified deadline timer is already active during MarkdownRenderer.render!
  assert.deepEqual([...hSlowMd.win.timers.values()].map((t) => t.ms), [300]);
  // Deadline fires before MarkdownRenderer.render completes.
  hSlowMd.win.flushTimers(300);
  finishSlowRender();
  await handleSlowMd.ready;
  // No fresh timer was started for hung tasks/images, and layout signal was aborted cleanly.
  assert.equal(hSlowMd.win.timers.size, 0);
  assert.equal(hSlowMd.lastLayoutOpts[0]?.signal?.aborted, true);
  handleSlowMd.dispose();
});

test("selection export preserves whole-note crossref numbering via refSource and respects leadingContext", async () => {
  const fullNote = [
    "First figure. {#fig:one}",
    "",
    "Second figure. {#fig:two}",
    "",
    "```ts",
    'const ignored = "@fig:two";',
    "```",
    "As shown in @fig:two.",
  ].join("\n");

  const h = await createStaticHarness();

  // Case 1: full note in `source` with `range` selecting lines 5..7 (starting inside fenced code).
  const sliceHandle = h.renderStaticExport({}, {
    source: fullNote,
    range: { from: { line: 5, ch: 0 }, to: { line: 7, ch: 21 } },
    sourcePath: "note.md",
    container: h.container as unknown as HTMLElement,
    mode: "continuous",
  });
  await sliceHandle.ready;
  const renderedLines = h.lastRenderedMarkdown.split("\n");
  assert.equal(renderedLines[0], 'const ignored = "@fig:two";');
  assert.match(renderedLines[2] ?? "", /data-vml-ref="fig:two">Figure 2/);
  assert.equal(h.lastMarkCaptions?.leadingContext, "code");
  sliceHandle.dispose();

  // Case 2: already-sliced fragment in `source` with full note in `refSource`.
  const fragHandle = h.renderStaticExport({}, {
    source: "As shown in @fig:two.",
    refSource: fullNote,
    sourcePath: "note.md",
    container: h.container as unknown as HTMLElement,
    mode: "continuous",
  });
  await fragHandle.ready;
  assert.match(h.lastRenderedMarkdown, /data-vml-ref="fig:two">Figure 2/);
  fragHandle.dispose();
});

test("createExportApi exposes version 1, disposes all active handles on unload, and rejects later calls", async () => {
  const h = await createStaticHarness({
    renderLayoutImpl(slot, opts) {
      if (slot.getAttribute("data-vml-print") === "tok-0" && h.container.children.length === 2) {
        opts.renderTasks?.push(new Promise<void>(() => {}));
      }
      return slot.createDiv({ cls: "vml-layout" });
    },
  });

  const managed = h.createExportApi({});
  assert.equal(managed.api.exportV1.version, 1);

  // Handle 1 settles and remains mounted in container.
  const settledHandle = managed.api.exportV1.render({
    source: "Settled paragraph",
    sourcePath: "note.md",
    container: h.container as unknown as HTMLElement,
    mode: "continuous",
  });
  await settledHandle.ready;
  assert.equal(h.container.children.length, 1);

  // Handle 2 stays in-flight (waiting on stalled task).
  const inFlightHandle = managed.api.exportV1.render({
    source: "<!-- vml -->\n![[a.png]]\n<!-- /vml -->",
    sourcePath: "note.md",
    container: h.container as unknown as HTMLElement,
    mode: "continuous",
  });
  await flushMicrotasks();
  assert.equal(h.container.children.length, 2);

  // Plugin onunload() -> managed.dispose() disposes BOTH settled and in-flight handles!
  managed.dispose();
  managed.dispose(); // idempotent
  await assert.rejects(() => inFlightHandle.ready, (err: unknown) => err instanceof Error && err.name === "AbortError");
  assert.equal(h.container.children.length, 0);
  assert.equal(h.children.every((child) => child.unloaded), true);
  assert.equal(h.win.timers.size, 0);

  // Any subsequent call on a cached exportV1 reference immediately rejects with AbortError and touches nothing.
  const afterUnload = managed.api.exportV1.render({
    source: "Too late",
    sourcePath: "note.md",
    container: h.container as unknown as HTMLElement,
    mode: "continuous",
  });
  await assert.rejects(() => afterUnload.ready, (err: unknown) => err instanceof Error && err.name === "AbortError");
  afterUnload.dispose();
  assert.equal(h.container.children.length, 0);
});

test("layoutView waitForDiagram disconnects MutationObserver immediately on abort and skips observer when pre-aborted", async () => {
  FakeMutationObserver.instances = [];
  const win = createFakeWin();
  const doc: FakeDoc = { defaultView: win };
  const slot = new ExportDom("div", win, doc);
  const child = new FakeRenderChild(slot);
  child.load();

  const layoutMod = await mockedModule<{
    renderLayout: (container: ExportDom, opts: Record<string, unknown>) => ExportDom;
  }>(
    new URL("../src/view/layoutView.ts", import.meta.url),
    {
      obsidian: {
        MarkdownRenderer: {
          async render(_app: unknown, _md: string, el: ExportDom) {
            // Simulate pending Mermaid container (no SVG yet).
            el.createDiv({ cls: "mermaid" });
          },
        },
      },
      "../format/v2.ts": formatV2Mod,
      "../layout/mediaUrl.ts": { canonicalMediaKey: (url: string, path?: string | null) => path ? `file:${path}` : url },
      "../layout/model.ts": modelMod,
      "../layout/rowGeometry.ts": rowGeometryMod,
      "../layout/viewProjection.ts": { setBounded: () => {} },
      "../markdown/textColumns.ts": { splitTextColumns: (md: string) => ({ columns: [{ markdown: md, from: 0, to: md.length }], overflow: false }) },
      "./crossrefView.ts": { numbered: (md: string) => md, markCaptions: () => {} },
      "./media.ts": { resolveMedia: () => null },
      "./mediaControls.ts": { isolateMediaControls: () => {} },
      "./mediaRefresh.ts": { liveMediaUrl: (url: string) => url, trackLiveMedia: () => () => {} },
      "./videoSource.ts": { videoPreviewUrl: (url: string) => url },
      "./messages.ts": { t: (k: string) => k },
      "./excalidraw.ts": {},
      "./pdfRegion.ts": {},
      "./webEmbed.ts": { renderWebFrame: () => {}, renderWebLink: () => {} },
    },
    { AbortController },
  );

  const block = formatV2Mod.findV2Blocks([
    '<!-- vml {"v":3,"kind":"media","rows":[{"items":1}]} -->',
    "```mermaid",
    "graph TD",
    "A-->B",
    "```",
    "<!-- /vml -->",
  ])[0];

  const ac = new AbortController();
  const tasks: Promise<void>[] = [];
  layoutMod.renderLayout(slot, {
    app: {},
    sourcePath: "note.md",
    model: modelMod.modelFromBlock(block),
    editable: false,
    warning: null,
    component: child,
    renderTasks: tasks,
    staticExport: true,
    signal: ac.signal,
  });

  await flushMicrotasks();
  assert.equal(FakeMutationObserver.instances.length, 1);
  assert.equal(FakeMutationObserver.instances[0].observed, true);
  assert.equal(FakeMutationObserver.instances[0].disconnected, false);

  // Aborting signal disconnects observer and resolves the pending diagram task cleanly!
  ac.abort();
  await Promise.all(tasks);
  assert.equal(FakeMutationObserver.instances[0].disconnected, true);

  // Pre-aborted signal never even constructs a MutationObserver.
  const tasks2: Promise<void>[] = [];
  layoutMod.renderLayout(slot, {
    app: {},
    sourcePath: "note.md",
    model: modelMod.modelFromBlock(block),
    editable: false,
    warning: null,
    component: child,
    renderTasks: tasks2,
    staticExport: true,
    signal: ac.signal,
  });
  await Promise.all(tasks2);
  assert.equal(FakeMutationObserver.instances.length, 1);

  // layoutView sets video.preload = "auto" at creation time when waitForVideoFrames: true, else "metadata".
  const videoLayoutMod = await mockedModule<{
    renderLayout: (container: ExportDom, opts: Record<string, unknown>) => ExportDom;
  }>(
    new URL("../src/view/layoutView.ts", import.meta.url),
    {
      obsidian: { MarkdownRenderer: { render: () => Promise.resolve() } },
      "../format/v2.ts": formatV2Mod,
      "../layout/mediaUrl.ts": { canonicalMediaKey: (url: string, path?: string | null) => path ? `file:${path}` : url },
      "../layout/model.ts": modelMod,
      "../layout/rowGeometry.ts": rowGeometryMod,
      "../layout/viewProjection.ts": { setBounded: () => {} },
      "../markdown/textColumns.ts": { splitTextColumns: (md: string) => ({ columns: [{ markdown: md, from: 0, to: md.length }], overflow: false }) },
      "./crossrefView.ts": { numbered: (md: string) => md, markCaptions: () => {} },
      "./media.ts": { resolveMedia: () => ({ url: "app://local/clip.mp4" }) },
      "./mediaControls.ts": { isolateMediaControls: () => {} },
      "./mediaRefresh.ts": { liveMediaUrl: (url: string) => url, trackLiveMedia: () => () => {} },
      "./videoSource.ts": { videoPreviewUrl: (url: string) => `${url}#t=0.001` },
      "./messages.ts": { t: (k: string) => k },
      "./excalidraw.ts": {},
      "./pdfRegion.ts": {},
      "./webEmbed.ts": { renderWebFrame: () => {}, renderWebLink: () => {} },
    },
    { AbortController },
  );
  const videoBlock = formatV2Mod.findV2Blocks(["<!-- vml -->", "![[clip.mp4]]", "<!-- /vml -->"])[0];
  const autoSlot = new ExportDom("div", win, doc);
  videoLayoutMod.renderLayout(autoSlot, {
    app: {},
    sourcePath: "note.md",
    model: modelMod.modelFromBlock(videoBlock),
    editable: false,
    warning: null,
    staticExport: true,
    waitForVideoFrames: true,
  });
  const autoVideo = autoSlot.querySelector("video")!;
  assert.equal(autoVideo.preload, "auto");
  assert.equal(autoVideo.controls, false);

  const metaSlot = new ExportDom("div", win, doc);
  videoLayoutMod.renderLayout(metaSlot, {
    app: {},
    sourcePath: "note.md",
    model: modelMod.modelFromBlock(videoBlock),
    editable: false,
    warning: null,
    staticExport: true,
  });
  const metaVideo = metaSlot.querySelector("video")!;
  assert.equal(metaVideo.preload, "metadata");
  assert.equal(metaVideo.controls, false);

  const liveSlot = new ExportDom("div", win, doc);
  videoLayoutMod.renderLayout(liveSlot, {
    app: {},
    sourcePath: "note.md",
    model: modelMod.modelFromBlock(videoBlock),
    editable: true,
    warning: null,
    staticExport: false,
  });
  const liveVideo = liveSlot.querySelector("video")!;
  assert.equal(liveVideo.preload, "metadata");
  assert.equal(liveVideo.controls, true);
});

test("renderWebEmbeds promotes lazy iframes, waits for load + paint settle in capture mode, and caps hung frames", async () => {
  // Case 1: Capture mode (renderWebEmbeds + waitForVideoFrames) waits for iframe load + 600ms settle delay.
  let frame1: ExportDom | null = null;
  const h1 = await createStaticHarness({
    renderLayoutImpl(slot) {
      const root = slot.createDiv({ cls: "vml-layout" });
      frame1 = root.createEl("iframe", { attr: { src: "https://www.openstreetmap.org/export/embed.html", loading: "lazy" } });
      return root;
    },
  });
  let done1 = false;
  const handle1 = h1.renderStaticExport({}, {
    source: '<!-- vml -->\n<iframe src="https://www.openstreetmap.org/export/embed.html" loading="lazy"></iframe>\n<!-- /vml -->',
    sourcePath: "note.md",
    container: h1.container as unknown as HTMLElement,
    mode: "continuous",
    renderWebEmbeds: true,
    waitForVideoFrames: true,
    timeoutMs: 15000,
  });
  void handle1.ready.then(() => { done1 = true; });
  await flushMicrotasks();

  assert.equal(h1.lastLayoutOpts[0]?.renderWebEmbeds, true);
  assert.equal(frame1!.getAttribute("loading"), "eager");
  assert.equal(done1, false);
  // Expect unified 15000ms deadline timer + 6000ms iframe load cap timer.
  assert.deepEqual([...h1.win.timers.values()].map((t) => t.ms), [15000, 6000]);

  frame1!.emit("load");
  await flushMicrotasks();
  // Load cap cleared, replaced by 600ms paint settle delay.
  assert.equal(done1, false);
  assert.deepEqual([...h1.win.timers.values()].map((t) => t.ms), [15000, 600]);

  h1.win.flushTimers(600);
  await handle1.ready;
  assert.equal(done1, true);
  assert.equal(h1.win.timers.size, 0);
  assert.equal(frame1!.listeners.get("load")?.size ?? 0, 0);
  assert.equal(frame1!.listeners.get("error")?.size ?? 0, 0);

  // Case 2: Hung/blocked iframe caps cleanly at 6000ms without extra settle delay when nothing loaded.
  const h2 = await createStaticHarness({
    renderLayoutImpl(slot) {
      const root = slot.createDiv({ cls: "vml-layout" });
      root.createEl("iframe", { attr: { src: "https://blocked.example.com/embed" } });
      return root;
    },
  });
  let done2 = false;
  const handle2 = h2.renderStaticExport({}, {
    source: '<!-- vml -->\n<iframe src="https://blocked.example.com/embed"></iframe>\n<!-- /vml -->',
    sourcePath: "note.md",
    container: h2.container as unknown as HTMLElement,
    mode: "continuous",
    renderWebEmbeds: true,
    waitForVideoFrames: true,
    timeoutMs: 15000,
  });
  void handle2.ready.then(() => { done2 = true; });
  await flushMicrotasks();
  assert.equal(done2, false);
  h2.win.flushTimers(6000);
  await handle2.ready;
  assert.equal(done2, true);
  assert.equal(h2.win.timers.size, 0);

  // Case 3: Preview mode (renderWebEmbeds: true, waitForVideoFrames: false) promotes lazy iframe and resolves immediately without blocking.
  let frame3: ExportDom | null = null;
  const h3 = await createStaticHarness({
    renderLayoutImpl(slot) {
      const root = slot.createDiv({ cls: "vml-layout" });
      frame3 = root.createEl("iframe", { attr: { src: "https://www.openstreetmap.org/export/embed.html", loading: "lazy" } });
      return root;
    },
  });
  const handle3 = h3.renderStaticExport({}, {
    source: '<!-- vml -->\n<iframe src="https://www.openstreetmap.org/export/embed.html" loading="lazy"></iframe>\n<!-- /vml -->',
    sourcePath: "note.md",
    container: h3.container as unknown as HTMLElement,
    mode: "continuous",
    renderWebEmbeds: true,
  });
  await handle3.ready;
  assert.equal(frame3!.getAttribute("loading"), "eager");
  assert.equal(h3.win.timers.size, 0);
});
