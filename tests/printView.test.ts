import assert from "node:assert/strict";
import { test } from "node:test";

import * as printMod from "../src/markdown/print.ts";
import * as modelMod from "../src/layout/model.ts";
import * as floatOrderMod from "../src/layout/floatOrder.ts";
import * as calloutImagesMod from "../src/layout/calloutImages.ts";
import { mockedModule } from "./support/mockedModule.ts";

interface FakeWin {
  getComputedStyle: (el: PrintDom) => { display: string; fontSize: string; lineHeight: string };
  setTimeout: (callback: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
  timers: Map<number, { callback: () => void; ms: number }>;
  flushTimers: (maxMs?: number) => number;
}

interface FakeDoc {
  defaultView: FakeWin | null;
  fonts?: { ready: Promise<void> };
}

class PrintDom {
  nodeType = 1;
  tagName: string;
  children: PrintDom[] = [];
  parentElement: PrintDom | null = null;
  classes = new Set<string>();
  attributes: Record<string, string> = {};
  props: Record<string, string> = {};
  text = "";
  display = "block";
  fontSize = "16px";
  lineHeight = "24px";
  rect: { width: number; height: number } | ((el: PrintDom) => { width: number; height: number }) = { width: 800, height: 100 };
  clientWidthValue: number | ((el: PrintDom) => number) = 0;
  scrollWidthValue: number | ((el: PrintDom) => number) = 0;
  listeners = new Map<string, Set<() => void>>();
  win: FakeWin;
  doc: FakeDoc;

  // Media-specific fields for <img> / <video> tests.
  complete = true;
  naturalWidth = 0;
  decode?: () => Promise<void>;
  readyState = 0;
  error: unknown = null;
  networkState = 0;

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

  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join("");
  }

  get clientWidth(): number {
    return typeof this.clientWidthValue === "function" ? this.clientWidthValue(this) : this.clientWidthValue;
  }

  get scrollWidth(): number {
    return typeof this.scrollWidthValue === "function" ? this.scrollWidthValue(this) : this.scrollWidthValue;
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

  appendChild(child: PrintDom): PrintDom {
    return this.insertBefore(child, null);
  }

  insertBefore(child: PrintDom, before: PrintDom | null): PrintDom {
    if (child.parentElement) {
      child.remove();
    }
    const at = before ? this.children.indexOf(before) : this.children.length;
    this.children.splice(at < 0 ? this.children.length : at, 0, child);
    child.parentElement = this;
    return child;
  }

  after(node: PrintDom): void {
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

  replaceChildren(...nodes: PrintDom[]): void {
    for (const old of this.children) {
      old.parentElement = null;
    }
    this.children = [];
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  private makeChild(tag: string, opts?: { cls?: string; attr?: Record<string, string>; text?: string }): PrintDom {
    const el = new PrintDom(tag, this.win, this.doc);
    if (opts?.cls) el.addClass(opts.cls);
    if (opts?.attr) Object.assign(el.attributes, opts.attr);
    if (opts?.text) el.text = opts.text;
    return this.appendChild(el);
  }

  createEl(tag: string, opts?: { cls?: string; attr?: Record<string, string>; text?: string }): PrintDom {
    return this.makeChild(tag, opts);
  }

  createDiv(opts?: { cls?: string; attr?: Record<string, string>; text?: string }): PrintDom {
    return this.makeChild("div", opts);
  }

  createSpan(opts?: { cls?: string; attr?: Record<string, string>; text?: string }): PrintDom {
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

  closest(selector: string): PrintDom | null {
    if (this.matches(selector)) return this;
    for (let current = this.parentElement; current; current = current.parentElement) {
      if (current.matches(selector)) return current;
    }
    return null;
  }

  querySelectorAll(selector: string): PrintDom[] {
    const parts = selector.split(",").map((part) => part.trim());
    const found: PrintDom[] = [];
    const seen = new Set<PrintDom>();
    const add = (el: PrintDom): void => {
      if (!seen.has(el)) {
        seen.add(el);
        found.push(el);
      }
    };
    const walk = (node: PrintDom, directOnly: boolean, compound: string): void => {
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

  querySelector(selector: string): PrintDom | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matchesCompound(el: PrintDom, raw: string): boolean {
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
  const win: FakeWin = {
    timers,
    getComputedStyle(el: PrintDom) {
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
  return win;
}

class FakeTFile {
  path: string;
  constructor(path: string) {
    this.path = path;
  }
}

class FakeRenderChild {
  containerEl: PrintDom;
  unloaded = false;
  constructor(el: PrintDom) {
    this.containerEl = el;
  }
  unload(): void {
    this.unloaded = true;
  }
}

interface HarnessOptions {
  markdown: string;
  blocksCache?: Record<string, { id: string; position: { start: { line: number }; end: { line: number } } }>;
  renderMarkdown?: (markdown: string, content: PrintDom) => Promise<void> | void;
  renderLayoutImpl?: (slot: PrintDom, options: {
    model: modelMod.LayoutModel;
    effectiveSkip: number | null;
    renderTasks?: Promise<void>[];
  }) => PrintDom;
  fontsReady?: Promise<void>;
  detachedDoc?: boolean;
}

async function createPrintHarness(options: HarnessOptions) {
  const win = createFakeWin();
  const doc: FakeDoc = {
    defaultView: options.detachedDoc ? null : win,
    fonts: { ready: options.fontsReady ?? Promise.resolve() },
  };
  const printRoot = new PrintDom("div", win, doc);
  printRoot.addClass("print");
  const el = printRoot.createDiv({ cls: "markdown-preview-view" });
  const file = new FakeTFile("note.md");

  const children: FakeRenderChild[] = [];
  const appliedSizing: Array<{ root: PrintDom; model: modelMod.LayoutModel }> = [];
  const calloutCalls: Array<{ target: PrintDom; count: number }> = [];
  const wrappedPrintLists: PrintDom[] = [];
  const consoleErrors: unknown[][] = [];
  let markdownRenderCount = 0;
  let lastRenderedMarkdown = "";

  const defaultRenderMarkdown = (md: string, content: PrintDom): void => {
    for (const match of md.matchAll(/<div data-vml-print="([^"]+)"><\/div>/g)) {
      content.createDiv({ attr: { "data-vml-print": match[1] } });
    }
  };

  const defaultRenderLayout = (slot: PrintDom, opts: {
    model: modelMod.LayoutModel;
    effectiveSkip: number | null;
  }): PrintDom => {
    if (opts.model.wrap !== null && opts.effectiveSkip !== null && opts.effectiveSkip > 0) {
      const spacer = slot.createDiv({ cls: `vml-wrap-skip vml-wrap-skip--${opts.model.wrap}` });
      spacer.setCssProps({ "--vml-skip": String(opts.effectiveSkip) });
    }
    const root = slot.createDiv({ cls: "vml-layout" });
    if (opts.model.wrap !== null) {
      root.addClass("vml-layout--wrap", `vml-layout--wrap-${opts.model.wrap}`);
    }
    if (modelMod.hasTextColumns(opts.model)) {
      root.addClass("vml-layout--columns");
      if (opts.model.valign) root.addClass(`vml-layout--valign-${opts.model.valign}`);
      if (opts.model.text.left !== null) {
        const left = root.createDiv({ cls: "vml-layout__text vml-layout__text--left" });
        left.createEl("p", { text: opts.model.text.left });
      }
      root.createDiv({ cls: "vml-layout__media" });
      if (opts.model.text.right !== null) {
        const right = root.createDiv({ cls: "vml-layout__text vml-layout__text--right" });
        right.createEl("p", { text: opts.model.text.right });
      }
      if (opts.model.caption) {
        root.createDiv({ cls: "vml-layout__caption", text: opts.model.caption.text });
      }
    } else if (modelMod.isTextOnly(opts.model)) {
      root.addClass("vml-layout--text-only");
      const textEl = root.createDiv({ cls: "vml-layout__text vml-layout__text--left" });
      if (opts.model.text.left?.includes("```")) {
        const body = opts.model.text.left.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, "");
        textEl.createEl("pre", { text: body });
      } else {
        textEl.createEl("p", { text: opts.model.text.left ?? "" });
      }
    } else {
      root.createDiv({ cls: "vml-row" });
    }
    return root;
  };

  const mod = await mockedModule<{
    renderPrintLayouts: (app: unknown, el: PrintDom, ctx: unknown) => Promise<void>;
  }>(
    new URL("../src/view/printView.ts", import.meta.url),
    {
      obsidian: {
        TFile: FakeTFile,
        MarkdownRenderChild: FakeRenderChild,
        MarkdownRenderer: {
          async render(_app: unknown, md: string, content: PrintDom) {
            markdownRenderCount += 1;
            lastRenderedMarkdown = md;
            if (options.renderMarkdown) {
              await options.renderMarkdown(md, content);
            } else {
              defaultRenderMarkdown(md, content);
            }
          },
        },
      },
      "../markdown/print.ts": printMod,
      "../layout/model.ts": modelMod,
      "../layout/floatOrder.ts": floatOrderMod,
      "../layout/calloutImages.ts": calloutImagesMod,
      "./crossrefView.ts": {
        refContextOf: () => undefined,
        numbered: (md: string) => md,
        markCaptions: () => {},
      },
      "./layoutView.ts": {
        renderLayout: (slot: PrintDom, opts: {
          model: modelMod.LayoutModel;
          effectiveSkip: number | null;
          renderTasks?: Promise<void>[];
        }) => (options.renderLayoutImpl ?? defaultRenderLayout)(slot, opts),
        applySizing: (root: PrintDom, model: modelMod.LayoutModel) => {
          appliedSizing.push({ root, model });
        },
      },
      "./messages.ts": {
        blockWarning: () => null,
      },
      "./calloutImages.ts": {
        applyCalloutImageWidths: (_app: unknown, target: PrintDom, _path: string, sources: unknown[]) => {
          calloutCalls.push({ target, count: sources.length });
          return [];
        },
      },
      "./readingLists.ts": {
        wrapPrintLists: (roots: readonly PrintDom[]) => {
          wrappedPrintLists.push(...roots);
          return () => {};
        },
      },
    },
    {
      crypto: { randomUUID: () => "tok" },
      console: {
        error: (...args: unknown[]) => {
          consoleErrors.push(args);
        },
      },
    },
  );

  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => (path === file.path ? file : null),
      cachedRead: () => Promise.resolve(options.markdown),
    },
    metadataCache: {
      getFileCache: () => (options.blocksCache ? { blocks: options.blocksCache } : null),
    },
  };
  const ctx = {
    sourcePath: file.path,
    addChild(child: FakeRenderChild) {
      children.push(child);
    },
  };

  return {
    win,
    doc,
    el,
    app,
    ctx,
    children,
    appliedSizing,
    calloutCalls,
    wrappedPrintLists,
    consoleErrors,
    get markdownRenderCount() { return markdownRenderCount; },
    get lastRenderedMarkdown() { return lastRenderedMarkdown; },
    run: () => mod.renderPrintLayouts(app, el, ctx),
  };
}

test("Callout-only fast path applies callout widths in place without rebuilding content", async () => {
  const markdown = [
    "> [!note] Callout",
    '> <!-- vml {"v":2,"scope":"callout-image","rows":[{"width":0.5}]} -->',
    "> ![[pic.png]]",
    "> <!-- /vml -->",
  ].join("\n");
  const h = await createPrintHarness({ markdown });
  const original = h.el.createDiv({ cls: "callout" });

  await h.run();
  assert.equal(h.markdownRenderCount, 0);
  assert.equal(h.calloutCalls.length, 1);
  assert.equal(h.calloutCalls[0].target, h.el);
  assert.equal(h.el.children[0], original);
  assert.equal(h.el.querySelector(".vml-print-content"), null);

  // Guard was released on early return, so a second run on the same root still works.
  await h.run();
  assert.equal(h.calloutCalls.length, 2);
});

test("error during render removes partial content, unloads child, and releases rendering guard", async () => {
  let failOnce = true;
  const markdown = '<!-- vml -->\n![[a.png]]\n<!-- /vml -->';
  const h = await createPrintHarness({
    markdown,
    renderMarkdown(md, content) {
      if (failOnce) {
        failOnce = false;
        throw new Error("render boom");
      }
      for (const match of md.matchAll(/<div data-vml-print="([^"]+)"><\/div>/g)) {
        content.createDiv({ attr: { "data-vml-print": match[1] } });
      }
    },
  });
  const hostBody = h.el.createEl("p", { text: "Original host body" });

  await assert.rejects(() => h.run(), /render boom/);
  assert.equal(h.el.querySelector(".vml-print-content"), null);
  assert.deepEqual(h.el.children, [hostBody]);
  assert.equal(h.children[0]?.unloaded, true);

  // Retry succeeds because `el` was removed from `rendering`.
  await h.run();
  assert.ok(h.el.querySelector(".vml-print-content"));
});

test("Promise.allSettled isolates a rejected embed task and still completes note export", async () => {
  const markdown = [
    "<!-- vml -->",
    "![[first.png]]",
    "<!-- /vml -->",
    "",
    "<!-- vml -->",
    "![[second.png]]",
    "<!-- /vml -->",
  ].join("\n");
  let blockNo = 0;
  const h = await createPrintHarness({
    markdown,
    renderLayoutImpl(slot, opts) {
      const idx = blockNo++;
      opts.renderTasks?.push(idx === 0 ? Promise.reject(new Error("broken diagram")) : Promise.resolve());
      const root = slot.createDiv({ cls: "vml-layout" });
      root.createDiv({ cls: "vml-row" });
      return root;
    },
  });

  await h.run();
  assert.equal(h.consoleErrors.length, 1);
  assert.equal(h.el.children.length, 1);
  assert.equal(h.el.children[0].hasClass("vml-print-content"), true);
});

test("preserves filename h1 (not body h1[data-heading]), visible metadata, and mixed-case blockid anchors", async () => {
  const markdown = [
    "Outside ^MyOutside",
    "",
    "<!-- vml -->",
    "![[a.png]]",
    "<!-- /vml -->",
  ].join("\n");
  const h = await createPrintHarness({
    markdown,
    blocksCache: {
      myoutside: { id: "myoutside", position: { start: { line: 0 }, end: { line: 0 } } },
      myinside: { id: "myinside", position: { start: { line: 3 }, end: { line: 3 } } },
    },
  });
  const bodyHeading = h.el.createEl("h1", { attr: { "data-heading": "Intro" }, text: "Intro" });
  const fileTitle = h.el.createEl("h1", { text: "Note title" });
  const visibleMeta = h.el.createDiv({ cls: "metadata-container" });
  visibleMeta.display = "block";
  h.el.createSpan({ cls: "blockid", attr: { id: "^MyOutside" } });
  h.el.createSpan({ cls: "blockid", attr: { id: "^MyInside" } });
  h.el.createSpan({ cls: "blockid", attr: { id: '^bad"><xss>' } });

  await h.run();
  assert.equal(h.el.children.includes(fileTitle), true);
  assert.equal(h.el.children.includes(bodyHeading), false);
  assert.equal(h.el.children.includes(visibleMeta), true);
  assert.ok(h.lastRenderedMarkdown.includes('<span id="^MyOutside" class="blockid"></span> ^MyOutside'));
  assert.ok(!h.lastRenderedMarkdown.includes("<xss>"));
  const slot = h.el.querySelector('[data-vml-print="tok-0"]');
  assert.ok(slot);
  const slotAnchor = slot.querySelector("span.blockid[id]");
  assert.equal(slotAnchor?.id, "^MyInside");
});

test("stack-columns reorders caption after media, clears frameWidth/align/frameOffset, and classifies wide/narrow independently", async () => {
  const markdown = [
    '<!-- vml {"v":2,"width":0.42,"frameWidth":0.65,"align":"right","caption":{"text":"Figure 1"}} -->',
    "![[figure.png]]",
    "Right prose column.",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"type":"text"} -->',
    "Medium text block that wraps taller at 600px.",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"width":0.4} -->',
    "![[diagram.png]]",
    "Column with wide table.",
    "<!-- /vml -->",
  ].join("\n");

  let wideContent: PrintDom | null = null;
  let blockIdx = 0;
  const h = await createPrintHarness({
    markdown,
    renderMarkdown(md, content) {
      wideContent = content;
      content.rect = (el) => ({ width: el.hasClass("vml-print-measure-narrow") ? 600 : 960, height: 1200 });
      for (const match of md.matchAll(/<div data-vml-print="([^"]+)"><\/div>/g)) {
        content.createDiv({ attr: { "data-vml-print": match[1] } });
      }
    },
    renderLayoutImpl(slot, opts) {
      const idx = blockIdx++;
      const isNarrow = (): boolean => Boolean(wideContent?.hasClass("vml-print-measure-narrow"));
      const root = slot.createDiv({ cls: "vml-layout" });
      if (idx === 0) {
        // Side-by-side columns: wide looks keep-columns (500h, media 400h, text 500h),
        // narrow stacks (600h, media 250h, text 600h -> 2.4x ratio).
        root.addClass("vml-layout--columns");
        root.rect = () => ({ width: isNarrow() ? 600 : 960, height: isNarrow() ? 600 : 500 });
        const media = root.createDiv({ cls: "vml-layout__media" });
        media.rect = () => ({ width: 250, height: isNarrow() ? 250 : 400 });
        const right = root.createDiv({ cls: "vml-layout__text vml-layout__text--right" });
        right.rect = () => ({ width: 320, height: isNarrow() ? 600 : 500 });
        right.createEl("p", { text: "Right prose column." });
        root.createDiv({ cls: "vml-layout__caption", text: "Figure 1" });
      } else if (idx === 1) {
        // Non-floating text-only: wide 240px (keep-block), narrow 360px (flow-text).
        root.addClass("vml-layout--text-only");
        root.rect = () => ({ width: isNarrow() ? 600 : 960, height: isNarrow() ? 360 : 240 });
        const textEl = root.createDiv({ cls: "vml-layout__text vml-layout__text--left" });
        textEl.createEl("p", { text: "Medium text block." });
      } else {
        // Side-by-side column whose descendant <table> overflows horizontally while text container itself does not.
        root.addClass("vml-layout--columns");
        root.rect = () => ({ width: 600, height: 220 });
        const media = root.createDiv({ cls: "vml-layout__media" });
        media.rect = () => ({ width: 220, height: 200 });
        const right = root.createDiv({ cls: "vml-layout__text vml-layout__text--right" });
        right.rect = () => ({ width: 240, height: 180 });
        right.clientWidthValue = 240;
        right.scrollWidthValue = 240;
        const table = right.createEl("table");
        table.clientWidthValue = 240;
        table.scrollWidthValue = 420;
      }
      void opts;
      return root;
    },
  });

  await h.run();

  const slot0 = h.el.querySelector('[data-vml-print="tok-0"]')!;
  const root0 = slot0.querySelector(".vml-layout")!;
  assert.equal(root0.hasClass("vml-print-stacked"), true);
  assert.equal(root0.hasClass("vml-layout--columns"), false);
  // Caption must sit immediately after media, before right text.
  assert.deepEqual(
    root0.children.map((c) => (
      c.hasClass("vml-layout__media") ? "media"
        : c.hasClass("vml-layout__caption") ? "caption"
          : c.hasClass("vml-layout__text--right") ? "right-text" : "other"
    )),
    ["media", "caption", "right-text"],
  );
  // Final applySizing call for root0 cleared frameWidth/align/frameOffset while preserving width (0.42).
  const root0Calls = h.appliedSizing.filter((c) => c.root === root0);
  const last0 = root0Calls.at(-1)!;
  assert.equal(last0.model.frameWidth, null);
  assert.equal(last0.model.align, null);
  assert.equal(last0.model.frameOffset, null);
  assert.equal(last0.model.width, 0.42);

  // Non-floating text-only block classified as flow-text from narrow measurement.
  const root1 = h.el.querySelector('[data-vml-print="tok-1"]')?.querySelector(".vml-layout");
  assert.ok(root1);
  assert.equal(root1.hasClass("vml-print-flow"), true);
  assert.equal(root1.hasClass("vml-print-keep-together"), false);

  // Descendant table overflow triggered stack-columns.
  const root2 = h.el.querySelector('[data-vml-print="tok-2"]')?.querySelector(".vml-layout");
  assert.ok(root2);
  assert.equal(root2.hasClass("vml-print-stacked"), true);
});

test("unfloat-flow re-checks stranded companion floats, recalculates skips, wraps adjacent lists, and binds headings", async () => {
  const codeLines = Array.from({ length: 20 }, (_, i) => `const line${i} = ${i};`).join("\n");
  const markdown = [
    "# Section",
    '<!-- vml {"v":2,"type":"text","wrap":"left","skip":2} -->',
    "Medium card that needs companion text.",
    "<!-- /vml -->",
    '<!-- vml {"v":2,"type":"text","wrap":"right","skip":5} -->',
    "```ts",
    codeLines,
    "```",
    "<!-- /vml -->",
    "Companion paragraph after both.",
    "",
    "---",
    "",
    '<!-- vml {"v":2,"wrap":"left","skip":3} -->',
    "![[short.png]]",
    "<!-- /vml -->",
    "- List beside surviving float",
  ].join("\n");

  let blockIdx = 0;
  const h = await createPrintHarness({
    markdown,
    renderMarkdown(md, content) {
      content.createEl("h1", { text: "Section" });
      for (const match of md.matchAll(/<div data-vml-print="([^"]+)"><\/div>/g)) {
        const id = match[1];
        content.createDiv({ attr: { "data-vml-print": id } });
        if (id === "tok-1") {
          content.createEl("p", { text: "Companion paragraph after both." });
          content.createEl("hr");
        }
        if (id === "tok-2") {
          const ul = content.createEl("ul");
          ul.createEl("li", { text: "List beside surviving float" });
        }
      }
    },
    renderLayoutImpl(slot, opts) {
      const idx = blockIdx++;
      if (opts.model.wrap !== null && opts.effectiveSkip !== null && opts.effectiveSkip > 0) {
        const spacer = slot.createDiv({ cls: `vml-wrap-skip vml-wrap-skip--${opts.model.wrap}` });
        spacer.setCssProps({ "--vml-skip": String(opts.effectiveSkip) });
      }
      const root = slot.createDiv({ cls: "vml-layout" });
      if (opts.model.wrap !== null) {
        root.addClass("vml-layout--wrap", `vml-layout--wrap-${opts.model.wrap}`);
      }
      if (idx === 0) {
        // 330px > shortTextBudget (288px), <= 1.4x (403.2px): keeps floating ONLY if companion body exists.
        root.addClass("vml-layout--text-only");
        root.rect = { width: 320, height: 330 };
        const textEl = root.createDiv({ cls: "vml-layout__text vml-layout__text--left" });
        textEl.createEl("p", { text: "Medium card." });
      } else if (idx === 1) {
        // 20-line pre block -> unfloats on pass 1, stranding block 0 without companion text.
        root.addClass("vml-layout--text-only");
        root.rect = { width: 320, height: 600 };
        const textEl = root.createDiv({ cls: "vml-layout__text vml-layout__text--left" });
        textEl.createEl("pre", { text: codeLines });
      } else {
        // Short surviving image float beside list.
        root.rect = { width: 240, height: 180 };
        root.createDiv({ cls: "vml-row" });
      }
      return root;
    },
  });

  await h.run();

  const slot0 = h.el.querySelector('[data-vml-print="tok-0"]')!;
  const root0 = slot0.querySelector(".vml-layout")!;
  const slot1 = h.el.querySelector('[data-vml-print="tok-1"]')!;
  const root1 = slot1.querySelector(".vml-layout")!;
  const slot2 = h.el.querySelector('[data-vml-print="tok-2"]')!;
  const root2 = slot2.querySelector(".vml-layout")!;

  // Both block 1 (heavy code) AND block 0 (stranded by block 1 unfloating) unfloated cleanly.
  assert.equal(root1.hasClass("vml-print-flow"), true);
  assert.equal(root1.hasClass("vml-layout--wrap"), false);
  assert.equal(slot1.querySelector(":scope > .vml-wrap-skip"), null);

  assert.equal(root0.hasClass("vml-print-flow"), true);
  assert.equal(root0.hasClass("vml-layout--wrap"), false);
  assert.equal(slot0.hasClass("vml-print-float"), false);
  assert.equal(slot0.querySelector(":scope > .vml-wrap-skip"), null);

  // Heading before unfloated non-float layout block still binds via keep-with-next.
  const heading = h.el.querySelector("h1")!;
  assert.equal(heading.hasClass("vml-print-keep-with-next"), true);

  // Block 2 survives as float with skip 3 and triggers wrapPrintLists on the adjacent <ul>.
  assert.equal(root2.hasClass("vml-layout--wrap"), true);
  assert.equal(slot2.hasClass("vml-print-float"), true);
  assert.equal(slot2.querySelector(":scope > .vml-wrap-skip")?.props["--vml-skip"], "3");
  assert.equal(h.wrappedPrintLists.length, 1);
  assert.equal(h.wrappedPrintLists[0].tagName, "UL");
});

test("waitForPrintMedia bounds stalled img.decode() with one shared timer, settles errored videos immediately, and waitForFonts handles detached/fast documents cleanly", async () => {
  const markdown = '<!-- vml -->\n![[a.png]]\n<!-- /vml -->';

  // Case 1: complete image with hanging decode + loading image whose decode hangs + errored video + fast fonts.
  let pendingImg: PrintDom | null = null;
  const h = await createPrintHarness({
    markdown,
    fontsReady: Promise.resolve(),
    renderLayoutImpl(slot) {
      const root = slot.createDiv({ cls: "vml-layout" });
      const row = root.createDiv({ cls: "vml-row" });

      const completeHangingImg = row.createEl("img");
      completeHangingImg.complete = true;
      completeHangingImg.naturalWidth = 100;
      completeHangingImg.decode = () => new Promise<void>(() => {});

      pendingImg = row.createEl("img");
      pendingImg.complete = false;
      pendingImg.naturalWidth = 120;
      pendingImg.decode = () => new Promise<void>(() => {});

      const erroredVideo = row.createEl("video");
      erroredVideo.readyState = 0;
      erroredVideo.error = { code: 4 };

      const noSourceVideo = row.createEl("video");
      noSourceVideo.readyState = 0;
      noSourceVideo.networkState = 3;

      return root;
    },
  });

  const tick = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) {
      await Promise.resolve();
    }
  };
  let finished = false;
  const runPromise = h.run().then(() => { finished = true; });
  // Let microtasks reach waitForPrintMedia.
  await tick();
  assert.equal(finished, false);
  // Only the two image 5000ms timers should exist (errored/no-source videos settled immediately!).
  assert.deepEqual([...h.win.timers.values()].map((t) => t.ms), [5000, 5000]);

  // Triggering load on pendingImg must NOT schedule a second timer — it shares the original 5000ms timer.
  pendingImg!.emit("load");
  await tick();
  assert.equal(h.win.timers.size, 2);

  // Flushing the 5000ms deadline unblocks both hanging decode() promises cleanly.
  h.win.flushTimers(5000);
  await runPromise;
  assert.equal(finished, true);
  // Font timer was cleared in finally when fonts.ready resolved immediately -> zero leaked timers.
  assert.equal(h.win.timers.size, 0);

  // Case 2: detached document (doc.defaultView === null) with never-resolving doc.fonts.ready returns immediately.
  const detached = await createPrintHarness({
    markdown,
    detachedDoc: true,
    fontsReady: new Promise<void>(() => {}),
  });
  await detached.run();
  assert.ok(detached.el.querySelector(".vml-print-content"));
});
