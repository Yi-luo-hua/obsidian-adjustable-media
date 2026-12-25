import assert from "node:assert/strict";
import { test } from "node:test";

import * as format from "../src/format/v2.ts";
import * as edits from "../src/layout/edits.ts";
import * as geometry from "../src/layout/geometry.ts";
import * as mediaUrl from "../src/layout/mediaUrl.ts";
import * as model from "../src/layout/model.ts";
import * as rowGeometry from "../src/layout/rowGeometry.ts";
import * as projections from "../src/layout/viewProjection.ts";
import * as textColumns from "../src/markdown/textColumns.ts";
import * as pointer from "../src/view/pointer.ts";
import * as videoSource from "../src/view/videoSource.ts";
import { mockedModule } from "./support/mockedModule.ts";

interface RectStub {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

class MockDocument {
  listeners = new Map<string, Array<(event: unknown) => void>>();
  body: MockElement;
  defaultView: { addEventListener(): void; removeEventListener(): void; getComputedStyle(el: MockElement): { paddingLeft: string; paddingRight: string } };
  constructor() {
    this.body = new MockElement(this, "body");
    this.defaultView = {
      addEventListener() {}, removeEventListener() {},
      getComputedStyle: (el: MockElement) => ({
        paddingLeft: `${el.paddingLeft}px`,
        paddingRight: `${el.paddingRight}px`,
      }),
    };
  }
  addEventListener(type: string, fn: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (event: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatch(type: string, event: Record<string, unknown>): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
  }
  querySelectorAll(): MockElement[] { return []; }
  elementFromPoint(): MockElement | null { return null; }
}

class MockElement {
  ownerDocument: MockDocument;
  tagName: string;
  classes: Set<string>;
  props: Record<string, string> = {};
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  textContent = "";
  children: MockElement[] = [];
  parentElement: MockElement | null = null;
  listeners = new Map<string, Array<(event: unknown) => void>>();
  tabIndex = -1;
  clientWidth = 0;
  paddingLeft = 0;
  paddingRight = 0;
  rect: RectStub = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  complete = false;
  naturalWidth = 0;
  naturalHeight = 0;
  readyState = 0;
  videoWidth = 0;
  videoHeight = 0;
  controls = false;
  preload = "";
  win = { Event };
  style: { getPropertyValue(name: string): string };

  constructor(doc: MockDocument, tag = "div", cls = "") {
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
    this.classes = new Set(cls.split(/\s+/).filter(Boolean));
    this.style = { getPropertyValue: (name: string) => this.props[name] ?? "" };
  }

  setRect(width: number, height: number, left = 0, top = 0): void {
    this.rect = { left, top, right: left + width, bottom: top + height, width, height };
  }

  getBoundingClientRect(): RectStub {
    return this.rect;
  }

  createDiv(options?: { cls?: string; attr?: Record<string, string>; text?: string }): MockElement {
    return this.appendTag("div", options);
  }

  createEl(tag: string, options?: { cls?: string; attr?: Record<string, string>; text?: string }): MockElement {
    return this.appendTag(tag, options);
  }

  createSvg(tag: string, options?: { cls?: string; attr?: Record<string, string> }): MockElement {
    return this.createEl(tag, options);
  }

  appendTag(tag: string, options?: { cls?: string; attr?: Record<string, string>; text?: string }): MockElement {
    const child = new MockElement(this.ownerDocument, tag, options?.cls);
    child.parentElement = this;
    for (const [key, value] of Object.entries(options?.attr ?? {})) {
      child.attrs[key] = value;
      if (key.startsWith("data-")) child.dataset[key.slice(5)] = value;
    }
    this.children.push(child);
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
    if (name.startsWith("data-")) this.dataset[name.slice(5)] = value;
  }

  setText(text: string): void { this.textContent = text; }

  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }

  addEventListener(type: string, fn: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (event: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  dispatch(type: string, event: Record<string, unknown>): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
  }

  dispatchEvent(): boolean { return true; }
  setPointerCapture(): void {}
  releasePointerCapture(): void {}
  hasPointerCapture(): boolean { return false; }
  animation: { frames: Keyframe[]; currentTime: number; paused: boolean } | null = null;
  animate(frames: Keyframe[]) {
    const state = { frames, currentTime: 0, paused: false,
      pause: () => { state.paused = true; }, cancel: () => { this.animation = null; } };
    this.animation = state;
    return state;
  }
  focus(): void {}
  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  toggleClass(cls: string, on: boolean): void {
    if (on) this.classes.add(cls);
    else this.classes.delete(cls);
  }
  addClass(...cls: string[]): void { cls.forEach(name => this.classes.add(name)); }
  hasClass(cls: string): boolean { return this.classes.has(cls); }
  removeClass(cls: string): void { this.classes.delete(cls); }
  setCssProps(props: Record<string, string>): void { Object.assign(this.props, props); }

  closest(selector: string): MockElement | null {
    if (matchesSimple(this, selector)) return this;
    for (let node = this.parentElement; node; node = node.parentElement) {
      if (matchesSimple(node, selector)) return node;
    }
    return null;
  }

  contains(el: MockElement): boolean { return el === this || this.descendants().includes(el); }

  descendants(): MockElement[] {
    return this.children.flatMap(child => [child, ...child.descendants()]);
  }

  querySelectorAll(selector: string): MockElement[] {
    const parts = selector.split(",").map(part => part.trim()).filter(Boolean);
    const seen = new Set<MockElement>();
    const out: MockElement[] = [];
    for (const part of parts) {
      const matched = matchSelector(this, part);
      for (const el of matched) {
        if (!seen.has(el)) {
          seen.add(el);
          out.push(el);
        }
      }
    }
    return out;
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matchesSimple(el: MockElement, selector: string): boolean {
  if (!selector.startsWith(".")) return false;
  return selector.slice(1).split(".").every(cls => el.classes.has(cls));
}

function matchSelector(scope: MockElement, selector: string): MockElement[] {
  if (selector.includes(">")) {
    const tokens = selector.split(">").map(token => token.trim());
    let current: MockElement[] = tokens[0] === ":scope" ? [scope] : scope.descendants().filter(el => matchesSimple(el, tokens[0]));
    for (let i = 1; i < tokens.length; i += 1) {
      const token = tokens[i];
      current = current.flatMap(parent => parent.children.filter(child => matchesSimple(child, token)));
    }
    return current;
  }
  return scope.descendants().filter(el => matchesSimple(el, selector));
}

function pointerEvent(clientX: number, clientY: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    button: 0,
    buttons: 1,
    pointerId: 1,
    pointerType: "mouse",
    clientX,
    clientY,
    preventDefault() {},
    stopPropagation() {},
    ...extra,
  };
}

class FakeFile {}

async function createInteractionsHarness(options: { writeOk?: boolean } = {}) {
  const menuActions = new Map<string, () => void>();
  class MenuEntry {
    title = "";
    setTitle(title: string) { this.title = title; return this; }
    setIcon() { return this; }
    setSection() { return this; }
    setChecked() { return this; }
    onClick(action: () => void) { menuActions.set(this.title, action); return this; }
  }
  const notices: string[] = [];
  const commits: edits.BlockEdit[][] = [];
  let writeResult: { ok: true } | { ok: false; reason: edits.EditFailureReason } = options.writeOk === false
    ? { ok: false, reason: "not-found" }
    : { ok: true };

  const layoutView = await mockedModule<{
    renderLayout(container: unknown, opts: unknown): MockElement;
    applySizing(root: unknown, layout: model.LayoutModel): void;
    setAltCaptions(setting: () => boolean): void;
  }>(new URL("../src/view/layoutView.ts", import.meta.url), {
    obsidian: { MarkdownRenderer: { render: () => Promise.resolve() } },
    "../format/v2.ts": format,
    "../layout/mediaUrl.ts": mediaUrl,
    "../layout/model.ts": model,
    "../layout/rowGeometry.ts": rowGeometry,
    "../layout/viewProjection.ts": projections,
    "../markdown/textColumns.ts": textColumns,
    "./crossrefView.ts": { numbered: (text: string) => text, markCaptions() {} },
    "./media.ts": {
      resolveMedia: (_app: unknown, embed: format.V2Embed) => (
        embed.kind === "image" || embed.kind === "video" ? { url: `app://vault/${embed.target}`, file: null } : null
      ),
    },
    "./mediaControls.ts": { isolateMediaControls() {} },
    "./mediaRefresh.ts": { liveMediaUrl: (url: string) => url, trackLiveMedia: () => () => {} },
    "./videoSource.ts": videoSource,
    "./messages.ts": { t: (key: string) => key },
    "./excalidraw.ts": {},
    "./pdfRegion.ts": {},
    "./webEmbed.ts": { renderWebFrame() {}, renderWebLink() {} },
  });

  const interactions = await mockedModule<{
    attachInteractions(root: unknown, context: unknown): void;
  }>(new URL("../src/view/interactions.ts", import.meta.url), {
    obsidian: {
      Menu: class {
        constructor() { menuActions.clear(); }
        addItem(build: (entry: MenuEntry) => void) { build(new MenuEntry()); }
        showAtMouseEvent() {}
      },
      Notice: class { constructor(msg: string) { notices.push(msg); } },
      TFile: FakeFile,
      setIcon() {},
    },
    "../format/v2.ts": format,
    "../layout/edits.ts": edits,
    "../layout/geometry.ts": geometry,
    "../layout/rowGeometry.ts": rowGeometry,
    "../layout/model.ts": model,
    "../layout/writeBack.ts": {
      writeBlockEdits: async (_app: unknown, _file: unknown, planned: edits.BlockEdit[]) => {
        commits.push(planned);
        return writeResult;
      },
    },
    "./captionModal.ts": { CaptionModal: class {} },
    "./dragGhost.ts": { createDragGhost: () => ({ move() {}, hide() {}, remove() {} }) },
    "./imageCopy.ts": { copyEmbedText: async () => true, copyImageBitmap: async () => true },
    "./layoutView.ts": layoutView,
    "./media.ts": { resolveMedia: () => null },
    "./mediaRefresh.ts": { liveMediaUrl: (url: string) => url },
    "./mediaViewer.ts": { MediaViewer: class {} },
    "./messages.ts": { reportWriteError() {}, t: (key: string) => key },
    "./pointer.ts": pointer,
    "./textLayoutModal.ts": { TextLayoutModal: class {} },
    "../markdown/textColumns.ts": textColumns,
    "./windows.ts": { eventElement: (e: { target?: unknown }) => e.target ?? null },
    "./menuToggle.ts": { menuToggle: () => (fn: () => void) => fn() },
  }, {
    window: { setTimeout },
    getComputedStyle: (el: MockElement) => ({
      paddingLeft: `${el.paddingLeft}px`,
      paddingRight: `${el.paddingRight}px`,
    }),
  });

  const mount = (lines: string[], mediaDimensions: Record<string, { w: number; h: number }> = {}) => {
    const doc = new MockDocument();
    const container = new MockElement(doc, "div", "vml-host");
    const block = format.findV2Blocks(lines)[0];
    assert.ok(block);
    const layout = model.modelFromBlock(block);
    const root = layoutView.renderLayout(container, {
      app: {},
      sourcePath: "note.md",
      model: layout,
      editable: true,
      warning: null,
    });
    for (const img of root.querySelectorAll(".vml-item__media")) {
      if (img.tagName !== "IMG") continue;
      const src = img.getAttribute("src") ?? "";
      const target = src.replace("app://vault/", "");
      const dim = mediaDimensions[target];
      if (dim) {
        img.complete = true;
        img.naturalWidth = dim.w;
        img.naturalHeight = dim.h;
        img.dispatch("load", {});
      }
    }
    const app = { vault: { getAbstractFileByPath: () => new FakeFile() } };
    const context = { app, sourcePath: "note.md", block, model: layout };
    interactions.attachInteractions(root, context);
    return { doc, container, root, block, layout, context };
  };

  const latestOpener = (): string | null => commits.at(-1)?.[0]?.replacement[0] ?? null;
  const setWriteResult = (next: typeof writeResult): void => { writeResult = next; };

  return { mount, commits, menuActions, notices, latestOpener, setWriteResult, layoutView };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve();
  }
}

test("touch swipes leave the image alone while its grip supports cancel and drop", async () => {
  const { mount, commits } = await createInteractionsHarness();
  const { root, doc } = mount(["<!-- vml -->", "![[a.png]]", "<!-- /vml -->"]);
  const row = root.querySelector(".vml-row")!;
  const item = row.querySelector(".vml-item")!;
  row.setRect(400, 150);
  item.setRect(200, 150);
  const touch = (x: number, y: number, target = item) => pointerEvent(x, y, { pointerType: "touch", target });
  item.dispatch("pointerdown", touch(50, 50, item.querySelector(".vml-item__media")!));
  doc.dispatch("pointermove", touch(50, 80));
  assert.equal(doc.body.hasClass("vml-pointer-tracking"), false);
  assert.equal(root.hasClass("vml-layout--dragging"), false);
  doc.dispatch("pointercancel", touch(50, 80));

  const grip = item.querySelector(".vml-image-actions")!.querySelector(".vml-item__grip");
  assert.ok(grip);
  grip.setRect(44, 44, 0, 0);
  item.dispatch("pointerdown", touch(20, 20, grip));
  doc.dispatch("pointermove", touch(30, 32));
  assert.equal(root.hasClass("vml-layout--dragging"), false);
  doc.dispatch("pointerup", touch(30, 32));
  assert.equal(commits.length, 0);
  for (const end of ["pointercancel", "pointerup"]) {
    item.dispatch("pointerdown", touch(20, 20, grip));
    doc.dispatch("pointermove", touch(220, 20));
    assert.ok(row.hasClass("vml-row--positioning"));
    doc.dispatch(end, touch(220, 20));
    await flushMicrotasks();
    assert.equal(row.hasClass("vml-row--positioning"), false);
    assert.equal(commits.length, end === "pointerup" ? 1 : 0);
  }
});

test("only new single-image frames use the intrinsic width, pixel cap or explicit embed width", async () => {
  const { mount, commits } = await createInteractionsHarness();
  const lines = ["![[a.png]]", "<!-- /vml -->"];
  const dims = { "a.png": { w: 180, h: 120 } };
  const old = mount(['<!-- vml {"v":2,"rows":[{"maxWidthPx":550}]} -->', ...lines], dims);
  assert.equal(old.root.props["--vml-block-width"], "");
  const fresh = mount(['<!-- vml {"v":2,"imageFrame":true,"rows":[{"maxWidthPx":550}]} -->', ...lines], dims);
  assert.equal(fresh.root.props["--vml-block-width"], "min(100%, 550px, var(--vml-initial-image-width, 100%))");
  assert.equal(fresh.root.props["--vml-initial-image-width"], "180px");
  const explicit = mount(['<!-- vml {"v":2,"imageFrame":true} -->', "![[a.png|300]]", lines[1]], dims);
  assert.equal(explicit.root.props["--vml-block-width"], "min(100%, 300px)");
  assert.equal(commits.length, 0);
});

test("the first image resize saves the measured frame in the same edit, even for tiny images", async () => {
  for (const [start, end] of [[550, 300], [60, 50]]) {
    const { mount, commits, latestOpener, layoutView } = await createInteractionsHarness();
    const lines = ["![[a.png]]", "<!-- /vml -->"];
    const scene = mount(['<!-- vml {"v":2,"imageFrame":true,"align":"left","rows":[{"align":"left","maxWidthPx":550}]} -->', ...lines],
      { "a.png": { w: start === 550 ? 1200 : start, h: 360 } });
    scene.container.setRect(1000, 500);
    scene.root.setRect(start, 165);
    scene.root.clientWidth = start;
    const row = scene.root.querySelector(".vml-row")!;
    row.setRect(start, 165);
    const item = row.querySelector(".vml-item")!;
    item.setRect(start, 165);
    const handle = item.querySelector(".vml-item__width-handle")!;
    handle.dispatch("pointerdown", pointerEvent(start, 100));
    scene.doc.dispatch("pointermove", pointerEvent(end, 100));
    scene.doc.dispatch("pointerup", pointerEvent(end, 100));
    await flushMicrotasks();
    assert.equal(commits.length, 1);
    const saved = model.modelFromBlock(format.findV2Blocks([latestOpener()!, ...lines])[0]);
    assert.equal(saved.width, start / 1000);
    assert.equal(saved.rows[0].width, Math.round(end / start * 1000) / 1000);
    assert.equal(saved.rows[0].maxWidthPx, null);
    assert.equal(model.initialImageFrame(saved), false);
    const initial = scene.root.props["--vml-block-width"];
    layoutView.applySizing(scene.root, saved);
    assert.equal(scene.root.props["--vml-block-width"], `${start / 1000 * 100}%`);
    layoutView.applySizing(scene.root, scene.layout);
    assert.equal(scene.root.props["--vml-block-width"], initial);
  }
});

test("frame drags keep the usual lower limit without enlarging a tiny new image", async () => {
  for (const start of [550, 60]) {
    const { mount, commits, latestOpener } = await createInteractionsHarness();
    const scene = mount(['<!-- vml {"v":2,"imageFrame":true,"align":"left"} -->', "![[a.png]]", "<!-- /vml -->"]);
    scene.container.setRect(1000, 500);
    scene.root.setRect(start, 160);
    scene.root.clientWidth = start;
    scene.root.querySelector(".vml-row")!.setRect(start, 160);
    const handle = scene.root.querySelector(".vml-frame__handle--right")!;
    handle.dispatch("pointerdown", pointerEvent(start, 100));
    scene.doc.dispatch("pointermove", pointerEvent(20, 100));
    scene.doc.dispatch("pointerup", pointerEvent(20, 100));
    await flushMicrotasks();
    if (start === 60) assert.equal(commits.length, 0);
    else assert.equal(latestOpener(), '<!-- vml {"v":2,"width":0.2,"align":"left"} -->');
  }
});

test("single-image resize starts from the displayed image rather than its caption width", async () => {
  const { mount, commits, latestOpener, setWriteResult } = await createInteractionsHarness();
  const opener = '<!-- vml {"v":2,"rows":[{"align":"left","captions":["A long caption"],"future":550}]} -->';
  const embed = "![[small.png]]";
  const scene = mount([opener, embed, "<!-- /vml -->"], { "small.png": { w: 180, h: 120 } });
  const row = scene.root.querySelector(".vml-row")!;
  const item = row.querySelector(".vml-item")!;
  const media = item.querySelector(".vml-item__media")!;
  const handle = item.querySelector(".vml-item__width-handle")!;
  row.setRect(1000, 150);
  item.setRect(650, 150);
  media.setRect(180, 120);
  assert.ok(item.hasClass("vml-item--image"));

  handle.dispatch("pointerdown", pointerEvent(170, 110));
  scene.doc.dispatch("pointermove", pointerEvent(174, 110));
  assert.ok(Math.abs(parseFloat(item.props["--vml-item-width"]) - 18.4) < 1e-8);
  scene.doc.dispatch("pointermove", pointerEvent(170, 115));
  scene.doc.dispatch("pointerup", pointerEvent(170, 115));
  assert.equal(commits.length, 0);
  assert.equal(item.hasClass("vml-item--sized"), false);

  handle.dispatch("pointerdown", pointerEvent(170, 110));
  scene.doc.dispatch("pointermove", pointerEvent(174, 110));
  scene.doc.dispatch("pointercancel", pointerEvent(174, 110));
  assert.equal(commits.length, 0);
  assert.equal(item.props["--vml-item-width"], "");

  setWriteResult({ ok: false, reason: "not-found" });
  handle.dispatch("pointerdown", pointerEvent(170, 110));
  scene.doc.dispatch("pointermove", pointerEvent(174, 110));
  scene.doc.dispatch("pointerup", pointerEvent(174, 110));
  await flushMicrotasks();
  assert.equal(item.hasClass("vml-item--sized"), false);

  setWriteResult({ ok: true });
  handle.dispatch("pointerdown", pointerEvent(170, 110));
  scene.doc.dispatch("pointermove", pointerEvent(174, 110));
  scene.doc.dispatch("pointerup", pointerEvent(174, 110));
  await flushMicrotasks();
  assert.equal(commits.length, 2);
  const saved = format.findV2Blocks([latestOpener()!, embed, "<!-- /vml -->"])[0];
  assert.deepEqual(saved.meta.rows[0], { width: 0.184, align: "left", captions: ["A long caption"], future: 550 });
  assert.equal(saved.rows[0].embeds[0].raw, embed);
});

test("a single image below ten percent of its row resizes and saves from its displayed width", async () => {
  const { mount, latestOpener } = await createInteractionsHarness();
  const embed = "![[small.png|60]]";
  const scene = mount(['<!-- vml {"rows":[{"align":"left"}]} -->', embed, "<!-- /vml -->"]);
  const row = scene.root.querySelector(".vml-row")!;
  const item = row.querySelector(".vml-item")!;
  const handle = item.querySelector(".vml-item__width-handle")!;
  row.setRect(1000, 40);
  item.setRect(60, 40);
  item.querySelector(".vml-item__media")!.setRect(60, 40);

  handle.dispatch("pointerdown", pointerEvent(50, 35));
  scene.doc.dispatch("pointermove", pointerEvent(54, 35));
  assert.equal(item.props["--vml-item-width"], "6.4%");
  scene.doc.dispatch("pointermove", pointerEvent(46, 35));
  assert.ok(Math.abs(parseFloat(item.props["--vml-item-width"]) - 5.6) < 1e-8);
  scene.doc.dispatch("pointerup", pointerEvent(46, 35));
  await flushMicrotasks();

  const resized = model.modelFromBlock(format.findV2Blocks([latestOpener()!, embed, "<!-- /vml -->"])[0]);
  assert.equal(resized.rows[0].width, 0.056);
  assert.equal(resized.rows[0].items[0].embed.raw, embed);
});

test("auto captions render embed descriptions as text even when Markdown rendering is available", async () => {
  const { layoutView } = await createInteractionsHarness();
  layoutView.setAltCaptions(() => true);
  const lines = ["<!-- vml -->", "![[photo.png|---]] ![1. Overview](photo.png)", "<!-- /vml -->"];
  const block = format.findV2Blocks(lines)[0];
  assert.ok(block);
  const container = new MockDocument().body;
  const layout = layoutView.renderLayout(container, {
    app: {}, sourcePath: "note.md", model: model.modelFromBlock(block), component: { register() {} },
    editable: false, warning: null,
  });
  const captions = layout.querySelectorAll(".vml-item__caption");
  assert.deepEqual(captions.map(el => el.textContent), ["---", "1. Overview"]);
  assert.ok(captions.every(el => !el.hasClass("vml-item__caption--markdown")));
});

test("B1: row height handle starts from painted height on proportioned rows, but uses rowHeightForResize on non-proportioned web-mixed rows", async () => {
  const { mount, commits, latestOpener } = await createInteractionsHarness();

  // 1. Proportioned uncapped row painted at 320px: dragging -20px commits 300px without jumping to 220px.
  const prop = mount([
    "<!-- vml -->",
    "![[a.png]] ![[b.png]]",
    "<!-- /vml -->",
  ], { "a.png": { w: 400, h: 400 }, "b.png": { w: 400, h: 400 } });
  const propRow = prop.root.querySelector(".vml-row")!;
  assert.equal(propRow.hasClass("vml-row--proportioned"), true);
  propRow.querySelectorAll(".vml-media-frame").forEach(frame => frame.setRect(320, 320));
  const propHandle = propRow.querySelector(".vml-row__height-handle")!;

  propHandle.dispatch("pointerdown", pointerEvent(100, 100));
  prop.doc.dispatch("pointermove", pointerEvent(100, 80));
  prop.doc.dispatch("pointerup", pointerEvent(100, 80));
  await flushMicrotasks();
  assert.equal(commits.length, 1);
  assert.equal(latestOpener(), '<!-- vml {"v":2,"rows":[{"height":300}]} -->');

  // 2. Non-proportioned row with explicit row.height: 120 + web embed item.height: 500 (frame height 500px):
  // dragging UP -10px starts from 120px (-> 110px), NEVER jumping to 490px.
  const explicitWeb = mount([
    '<!-- vml {"v":3,"kind":"media","rows":[{"items":2,"height":120,"heights":[null,500]}]} -->',
    "![[a.png]]",
    '<iframe src="https://example.org/a" height="352"></iframe>',
    "<!-- /vml -->",
  ], { "a.png": { w: 400, h: 400 } });
  const webRow = explicitWeb.root.querySelector(".vml-row")!;
  assert.equal(webRow.hasClass("vml-row--proportioned"), false);
  const webFrames = webRow.querySelectorAll(".vml-media-frame");
  webFrames[0].setRect(200, 120);
  webFrames[1].setRect(200, 500);
  const webHandle = webRow.querySelector(".vml-row__height-handle")!;

  webHandle.dispatch("pointerdown", pointerEvent(100, 100));
  explicitWeb.doc.dispatch("pointermove", pointerEvent(100, 90));
  explicitWeb.doc.dispatch("pointerup", pointerEvent(100, 90));
  await flushMicrotasks();
  assert.equal(commits.length, 2);
  assert.match(latestOpener()!, /"height":110/);

  // 3. Non-proportioned mixed row (image + compact web 100px/152px, row.height: null, frame accidentally tall 480px):
  // dragging UP -10px starts from rowHeightForResize (220px -> 210px), never from frame height 480px.
  const mixed = mount([
    '<!-- vml {"v":3,"kind":"media","rows":[{"items":2}]} -->',
    "![[a.png]]",
    '<iframe src="https://example.org/b" height="152"></iframe>',
    "<!-- /vml -->",
  ], { "a.png": { w: 400, h: 400 } });
  const mixedRow = mixed.root.querySelector(".vml-row")!;
  assert.equal(mixedRow.hasClass("vml-row--proportioned"), false);
  mixedRow.querySelectorAll(".vml-media-frame")[0].setRect(200, 220);
  mixedRow.querySelectorAll(".vml-media-frame")[1].setRect(200, 480);
  const mixedHandle = mixedRow.querySelector(".vml-row__height-handle")!;

  mixedHandle.dispatch("pointerdown", pointerEvent(100, 100));
  mixed.doc.dispatch("pointermove", pointerEvent(100, 90));
  mixed.doc.dispatch("pointerup", pointerEvent(100, 90));
  await flushMicrotasks();
  assert.equal(commits.length, 3);
  assert.match(latestOpener()!, /"height":210/);
});

test("an automatic row previews from its painted height and saves only within the stored range", async () => {
  const { mount, commits, latestOpener } = await createInteractionsHarness();
  const scene = mount(["<!-- vml -->", "![[a.png]] ![[b.png]]", "<!-- /vml -->"], {
    "a.png": { w: 296, h: 1184 }, "b.png": { w: 296, h: 1184 },
  });
  const row = scene.root.querySelector(".vml-row")!;
  row.querySelectorAll(".vml-media-frame").forEach((frame) => frame.setRect(296, 1184));
  const handle = row.querySelector(".vml-row__height-handle")!;
  const initialCap = row.props["--vml-frame-max-height"];

  handle.dispatch("pointerdown", pointerEvent(100, 1200));
  scene.doc.dispatch("pointermove", pointerEvent(100, 1197));
  assert.equal(row.props["--vml-frame-max-height"], "1181px");
  scene.doc.dispatch("pointerup", pointerEvent(100, 1197));
  await flushMicrotasks();
  assert.equal(commits.length, 0);
  assert.equal(row.props["--vml-frame-max-height"], initialCap);

  handle.dispatch("pointerdown", pointerEvent(100, 1200));
  scene.doc.dispatch("pointermove", pointerEvent(100, 900));
  assert.equal(row.props["--vml-frame-max-height"], "884px");
  scene.doc.dispatch("pointerup", pointerEvent(100, 900));
  await flushMicrotasks();
  assert.equal(latestOpener(), '<!-- vml {"v":2,"rows":[{"height":884}]} -->');
});

test("touch corner follows the initial drag axis and uses the release position", async () => {
  for (const [x, y, endX, endY, expected] of [
    [400, 190, 400, 150, 0.75],
    [399, 190, 320, 150, 0.75],
    [390, 198, 320, 100, 0.8],
    [390, 195, 300, 150, 0.75],
    [400, 190, 400, 200, null],
  ] as const) {
    const { mount, commits, latestOpener } = await createInteractionsHarness();
    const lines = ["<!-- vml -->", "![[a.png]]", "<!-- /vml -->"];
    const { container, root, doc } = mount(lines);
    container.setRect(400, 500);
    root.setRect(400, 200);
    root.clientWidth = 400;
    const row = root.querySelector(".vml-row")!;
    row.setRect(400, 200);
    row.querySelector(".vml-item")!.setRect(400, 200);
    const touch = (x: number, y: number) => pointerEvent(x, y, { pointerType: "touch" });
    const corner = root.querySelector(".vml-frame__handle--corner")!;
    corner.dispatch("pointerdown", touch(400, 200));
    doc.dispatch("pointermove", touch(320, 160));
    doc.dispatch("pointercancel", touch(320, 160));
    assert.equal(commits.length, 0);
    assert.deepEqual([root.animation, corner.animation], [null, null]);
    assert.equal(root.hasClass("vml-layout--scaling"), false);

    corner.dispatch("pointerdown", touch(400, 200));
    doc.dispatch("pointermove", touch(x, y));
    assert.equal(root.props["--vml-block-width"], "", "image widths stay fixed during preview");
    const scale = x >= 399 ? 0.95 : 0.975;
    assert.ok(root.animation?.paused && corner.animation?.paused);
    assert.equal(root.animation.currentTime, scale * 1000);
    assert.equal(corner.animation.currentTime, 1000 / scale);
    assert.equal(root.animation.frames[0].marginBottom, "-200px");
    assert.ok(root.hasClass("vml-layout--scaling"));
    doc.dispatch("pointerup", touch(endX, endY));
    await flushMicrotasks();
    assert.equal(root.hasClass("vml-layout--scaling"), false);
    assert.deepEqual([root.animation, corner.animation], [null, null]);
    assert.equal(commits.length, expected === null ? 0 : 1);
    if (expected !== null) assert.equal(model.modelFromBlock(format.findV2Blocks([latestOpener()!, ...lines.slice(1)])[0]).width, expected);
  }
});

test("B1: frame bottom and corner resize scales proportioned rows from rendered height and non-proportioned web-mixed rows from pre-Phase-1 base", async () => {
  const { mount, commits, latestOpener } = await createInteractionsHarness();
  const lines = [
    '<!-- vml {"v":3,"kind":"media","rows":[{"items":2},{"items":2,"heights":[null,500]}]} -->',
    "![[a.png]] ![[b.png]]",
    "![[c.png]]",
    '<iframe src="https://example.org/tall" height="352"></iframe>',
    "<!-- /vml -->",
  ];
  const scene = mount(lines, {
    "a.png": { w: 400, h: 400 },
    "b.png": { w: 400, h: 400 },
    "c.png": { w: 400, h: 400 },
  });
  scene.container.setRect(800, 900);
  scene.root.setRect(800, 840);
  scene.root.clientWidth = 800;

  const rows = scene.root.querySelectorAll(".vml-row");
  assert.equal(rows[0].hasClass("vml-row--proportioned"), true);
  assert.equal(rows[1].hasClass("vml-row--proportioned"), false);
  rows[0].setRect(800, 340);
  rows[0].querySelectorAll(".vml-media-frame").forEach(frame => frame.setRect(340, 340));
  rows[1].setRect(800, 500);
  rows[1].querySelectorAll(".vml-media-frame")[0].setRect(396, 220);
  rows[1].querySelectorAll(".vml-media-frame")[1].setRect(396, 500);

  // Bottom handle: shrink by 10% (dy = -84 on rowsHeight = 840 -> scale = 0.9).
  const bottom = scene.root.querySelector(".vml-frame__handle--bottom")!;
  bottom.dispatch("pointerdown", pointerEvent(200, 200));
  scene.doc.dispatch("pointermove", pointerEvent(200, 116));
  scene.doc.dispatch("pointerup", pointerEvent(200, 116));
  await flushMicrotasks();

  assert.equal(commits.length, 1);
  const afterBottom = format.findV2Blocks([latestOpener()!, ...lines.slice(1)])[0];
  const modelBottom = model.modelFromBlock(afterBottom);
  assert.equal(modelBottom.rows[0]?.height, 306); // 340 * 0.9
  assert.equal(modelBottom.rows[1]?.height, 198); // 220 * 0.9 (NOT 500 * 0.9 = 450!)
  assert.equal(modelBottom.rows[1]?.items[1]?.height, 450); // web item still scales 500 * 0.9

  // Corner handle: shrink width by 10% (dx = -80 on 800 -> scale = 0.9).
  const corner = scene.root.querySelector(".vml-frame__handle--corner")!;
  corner.dispatch("pointerdown", pointerEvent(800, 840));
  scene.doc.dispatch("pointermove", pointerEvent(720, 760));
  scene.doc.dispatch("pointerup", pointerEvent(720, 760));
  await flushMicrotasks();

  assert.equal(commits.length, 2);
  const afterCorner = format.findV2Blocks([latestOpener()!, ...lines.slice(1)])[0];
  const modelCorner = model.modelFromBlock(afterCorner);
  assert.equal(modelCorner.width, 0.9);
  assert.equal(modelCorner.rows[0]?.height, 306);
  assert.equal(modelCorner.rows[1]?.height, 198);
});

test("NB1: height handle ignores jitter below RESIZE_THRESHOLD and preserves storedHeight on narrow-capped downward drag", async () => {
  const { mount, commits, latestOpener } = await createInteractionsHarness();
  const scene = mount([
    '<!-- vml {"v":2,"rows":[{"height":360}]} -->',
    "![[a.png]] ![[b.png]]",
    "<!-- /vml -->",
  ], { "a.png": { w: 400, h: 400 }, "b.png": { w: 400, h: 400 } });
  const row = scene.root.querySelector(".vml-row")!;
  assert.equal(row.hasClass("vml-row--proportioned"), true);
  // Narrow 400px pane clamps two 1:1 images to 196px tall while stored height is 360px.
  row.querySelectorAll(".vml-media-frame").forEach(frame => frame.setRect(196, 196));
  const handle = row.querySelector(".vml-row__height-handle")!;

  // 1px and 2px pointer jitter (< RESIZE_THRESHOLD = 3) must neither preview nor commit.
  handle.dispatch("pointerdown", pointerEvent(100, 100));
  scene.doc.dispatch("pointermove", pointerEvent(101, 101));
  scene.doc.dispatch("pointermove", pointerEvent(100, 102));
  scene.doc.dispatch("pointerup", pointerEvent(100, 102));
  await flushMicrotasks();
  assert.equal(commits.length, 0);
  assert.equal(row.props["--vml-frame-max-height"], "360px");

  // Downward drag +30px (196 + 30 = 226 < 360) must NOT shrink stored height to 226 and must write nothing.
  handle.dispatch("pointerdown", pointerEvent(100, 100));
  scene.doc.dispatch("pointermove", pointerEvent(100, 130));
  assert.equal(row.props["--vml-frame-max-height"], "360px");
  scene.doc.dispatch("pointerup", pointerEvent(100, 130));
  await flushMicrotasks();
  assert.equal(commits.length, 0);
  assert.equal(row.props["--vml-frame-max-height"], "360px");

  // Dragging upward -30px then back downward +20px reverts preview to 360px with zero write.
  handle.dispatch("pointerdown", pointerEvent(100, 100));
  scene.doc.dispatch("pointermove", pointerEvent(100, 70));
  assert.equal(row.props["--vml-frame-max-height"], "166px");
  scene.doc.dispatch("pointermove", pointerEvent(100, 120));
  assert.equal(row.props["--vml-frame-max-height"], "360px");
  scene.doc.dispatch("pointerup", pointerEvent(100, 120));
  await flushMicrotasks();
  assert.equal(commits.length, 0);

  // Dragging upward -30px shrinks smoothly from 196px to 166px with zero jump.
  handle.dispatch("pointerdown", pointerEvent(100, 100));
  scene.doc.dispatch("pointermove", pointerEvent(100, 70));
  scene.doc.dispatch("pointerup", pointerEvent(100, 70));
  await flushMicrotasks();
  assert.equal(commits.length, 1);
  assert.equal(latestOpener(), '<!-- vml {"v":2,"rows":[{"height":166}]} -->');

  // Dragging downward far enough to exceed storedHeight (+200px -> 196 + 200 = 396 > 360) commits 396px.
  handle.dispatch("pointerdown", pointerEvent(100, 100));
  scene.doc.dispatch("pointermove", pointerEvent(100, 300));
  scene.doc.dispatch("pointerup", pointerEvent(100, 300));
  await flushMicrotasks();
  assert.equal(commits.length, 2);
  assert.equal(latestOpener(), '<!-- vml {"v":2,"rows":[{"height":396}]} -->');
});

test("NB2: column drag on wide-tightened proportioned rows keeps rendered columns >= MIN_COLUMN_WIDTH and preserves smooth drag and cancel restore", async () => {
  const { mount, commits, latestOpener } = await createInteractionsHarness();
  const scene = mount([
    '<!-- vml {"v":2,"rows":[{"height":220}]} -->',
    "![[a.png]] ![[b.png]]",
    "<!-- /vml -->",
  ], { "a.png": { w: 400, h: 400 }, "b.png": { w: 400, h: 400 } });

  scene.root.setRect(900, 260);
  scene.root.clientWidth = 900;
  const row = scene.root.querySelector(".vml-row")!;
  const items = row.querySelectorAll(".vml-item");
  assert.equal(row.hasClass("vml-row--proportioned"), true);
  assert.equal(row.props["--vml-group-max"], "448px");
  items[0].setRect(220, 220);
  items[1].setRect(220, 220);
  const colHandle = items[0].querySelector(".vml-item__col-handle")!;

  // Extreme +160px drag must clamp post-tightening rendered column 1 width to >= 60px (~60.08px, NOT 34.8px).
  colHandle.dispatch("pointerdown", pointerEvent(220, 100));
  scene.doc.dispatch("pointermove", pointerEvent(380, 100));
  const previewMax = Number.parseFloat(row.props["--vml-group-max"]);
  assert.ok(previewMax >= 287.5 && previewMax <= 288.5, `expected groupMax ~288px, got ${previewMax}`);
  scene.doc.dispatch("pointerup", pointerEvent(380, 100));
  await flushMicrotasks();

  assert.equal(commits.length, 1);
  const parsed = format.findV2Blocks([latestOpener()!, "![[a.png]] ![[b.png]]", "<!-- /vml -->"])[0];
  const weights = model.modelFromBlock(parsed).rows[0].items.map(item => item.weight);
  const geom = rowGeometry.multiRowGeometry([1, 1], weights, 220)!;
  const avail = geom.groupMaxWidth! - rowGeometry.MULTI_ROW_GAP;
  const renderedCol1 = (avail * geom.grows[1]) / (geom.grows[0] + geom.grows[1]);
  assert.ok(renderedCol1 >= 59.95, `expected rendered col 1 >= 60px, got ${renderedCol1}`);

  // Moderate +40px drag stays completely smooth ([260, 180] -> weights [1.182, 0.818]).
  colHandle.dispatch("pointerdown", pointerEvent(220, 100));
  scene.doc.dispatch("pointermove", pointerEvent(260, 100));
  scene.doc.dispatch("pointerup", pointerEvent(260, 100));
  await flushMicrotasks();
  assert.equal(commits.length, 2);
  assert.equal(latestOpener(), '<!-- vml {"v":2,"rows":[{"height":220,"widths":[1.182,0.818]}]} -->');

  // Escape cancels drag, restores exact start state, and writes nothing.
  colHandle.dispatch("pointerdown", pointerEvent(220, 100));
  scene.doc.dispatch("pointermove", pointerEvent(360, 100));
  assert.equal(items[0].hasClass("vml-item--weighted"), true);
  scene.doc.dispatch("keydown", { key: "Escape", preventDefault() {}, stopPropagation() {} });
  await flushMicrotasks();
  assert.equal(commits.length, 2);
  assert.equal(colHandle.hasClass("is-active"), false);
  assert.equal(items[0].hasClass("vml-item--weighted"), false);
  assert.equal(row.props["--vml-group-max"], "448px");
  assert.equal(items[0].props["--vml-grow"], "1");
  assert.equal(items[1].props["--vml-grow"], "1");

  // Tiny tightened group (two 0.5:1 portraits at height 80 -> 40px each) does not collapse or write spurious weights.
  const tiny = mount([
    '<!-- vml {"v":2,"rows":[{"height":80}]} -->',
    "![[p1.png]] ![[p2.png]]",
    "<!-- /vml -->",
  ], { "p1.png": { w: 200, h: 400 }, "p2.png": { w: 200, h: 400 } });
  tiny.root.setRect(800, 120);
  tiny.root.clientWidth = 800;
  const tinyRow = tiny.root.querySelector(".vml-row")!;
  const tinyItems = tinyRow.querySelectorAll(".vml-item");
  tinyItems[0].setRect(40, 80);
  tinyItems[1].setRect(40, 80);
  const tinyHandle = tinyItems[0].querySelector(".vml-item__col-handle")!;

  tinyHandle.dispatch("pointerdown", pointerEvent(40, 40));
  tiny.doc.dispatch("pointermove", pointerEvent(80, 40));
  tiny.doc.dispatch("pointerup", pointerEvent(80, 40));
  await flushMicrotasks();
  assert.equal(commits.length, 2);
  assert.equal(tinyRow.props["--vml-group-max"], "88px");
  assert.equal(tinyItems[0].hasClass("vml-item--weighted"), false);
});

test("cancel and failed commitEdits restore exact sizing state for height and frame drags with zero stale preview", async () => {
  const { mount, commits, setWriteResult } = await createInteractionsHarness({ writeOk: false });
  const scene = mount([
    '<!-- vml {"v":2,"rows":[{"height":220}]} -->',
    "![[a.png]] ![[b.png]]",
    "<!-- /vml -->",
  ], { "a.png": { w: 400, h: 400 }, "b.png": { w: 400, h: 400 } });
  scene.container.setRect(800, 400);
  scene.root.setRect(800, 260);
  scene.root.clientWidth = 800;
  const row = scene.root.querySelector(".vml-row")!;
  row.setRect(448, 220);
  row.querySelectorAll(".vml-media-frame").forEach(frame => frame.setRect(220, 220));
  const heightHandle = row.querySelector(".vml-row__height-handle")!;

  // Escape on height handle writes nothing and restores start CSS variables.
  heightHandle.dispatch("pointerdown", pointerEvent(100, 100));
  scene.doc.dispatch("pointermove", pointerEvent(100, 160));
  assert.equal(row.props["--vml-frame-max-height"], "280px");
  scene.doc.dispatch("keydown", { key: "Escape", preventDefault() {}, stopPropagation() {} });
  await flushMicrotasks();
  assert.equal(commits.length, 0);
  assert.equal(heightHandle.hasClass("is-active"), false);
  assert.equal(row.props["--vml-frame-max-height"], "220px");
  assert.equal(row.props["--vml-group-max"], "448px");

  // Failed writeBlockEdits on height handle restores start sizing after async rejection/failure.
  heightHandle.dispatch("pointerdown", pointerEvent(100, 100));
  scene.doc.dispatch("pointermove", pointerEvent(100, 160));
  scene.doc.dispatch("pointerup", pointerEvent(100, 160));
  await flushMicrotasks();
  assert.equal(commits.length, 1);
  assert.equal(row.props["--vml-frame-max-height"], "220px");
  assert.equal(row.props["--vml-group-max"], "448px");

  // Failed writeBlockEdits on frame bottom handle restores exact start sizing.
  const bottom = scene.root.querySelector(".vml-frame__handle--bottom")!;
  bottom.dispatch("pointerdown", pointerEvent(200, 220));
  scene.doc.dispatch("pointermove", pointerEvent(200, 330));
  assert.equal(row.props["--vml-frame-max-height"], "330px");
  scene.doc.dispatch("pointerup", pointerEvent(200, 330));
  await flushMicrotasks();
  assert.equal(commits.length, 2);
  assert.equal(row.props["--vml-frame-max-height"], "220px");
  assert.equal(row.props["--vml-group-max"], "448px");

  // Escape on frame bottom handle writes nothing and restores start sizing.
  setWriteResult({ ok: true });
  bottom.dispatch("pointerdown", pointerEvent(200, 220));
  scene.doc.dispatch("pointermove", pointerEvent(200, 330));
  scene.doc.dispatch("keydown", { key: "Escape", preventDefault() {}, stopPropagation() {} });
  await flushMicrotasks();
  assert.equal(commits.length, 2);
  assert.equal(row.props["--vml-frame-max-height"], "220px");
});

test("measureFrame computes box inset from box padding/border rather than a wide-tightened row 0 width", async () => {
  const { mount, commits, latestOpener } = await createInteractionsHarness();
  const lines = [
    '<!-- vml {"v":2,"rows":[{"height":220},{"width":0.4}]} -->',
    "![[a.png]] ![[b.png]]",
    "![[c.png]]",
    "<!-- /vml -->",
  ];
  const scene = mount(lines, {
    "a.png": { w: 400, h: 400 },
    "b.png": { w: 400, h: 400 },
    "c.png": { w: 400, h: 400 },
  });

  // 987px container, full-width box with 2px border + 10px padding each side -> actual inset = 22px.
  // Row 0 is wide-tightened to 448px (much narrower than 965px content width).
  scene.container.setRect(987, 600);
  scene.root.setRect(987, 500);
  scene.root.clientWidth = 985;
  scene.root.paddingLeft = 10;
  scene.root.paddingRight = 10;

  const rows = scene.root.querySelectorAll(".vml-row");
  assert.equal(rows[0].hasClass("vml-row--proportioned"), true);
  assert.equal(rows[0].props["--vml-group-max"], "448px");
  rows[0].setRect(448, 220);
  rows[1].setRect(965, 220);

  // Drag right frame handle from 987px to 60% width (592.2px, dx = -394.8px).
  const rightHandle = scene.root.querySelector(".vml-frame__handle--right")!;
  rightHandle.dispatch("pointerdown", pointerEvent(987, 200));
  scene.doc.dispatch("pointermove", pointerEvent(592.2, 200));
  scene.doc.dispatch("pointerup", pointerEvent(592.2, 200));
  await flushMicrotasks();

  assert.equal(commits.length, 1);
  // Matches tests/layoutSizing.test.ts: 0.4 * (987 - 22) / (0.6 * 987 - 22) = 0.677 (NOT computed from row 0's 448px!).
  assert.equal(latestOpener(), '<!-- vml {"v":2,"width":0.6,"rows":[{"height":220},{"width":0.677}]} -->');
});

test("ineffective drags and returning to the starting size keep a pixel cap without writing", async () => {
  const { mount, commits } = await createInteractionsHarness();
  const scene = mount(['<!-- vml {"v":2,"rows":[{"maxWidthPx":550,"align":"left"}]} -->', "![[a.png]]", "<!-- /vml -->"]);
  const row = scene.root.querySelector(".vml-row")!;
  const item = row.querySelector(".vml-item")!;
  scene.container.setRect(800, 400);
  scene.root.setRect(800, 200);
  scene.root.clientWidth = 800;
  row.setRect(800, 200);
  item.setRect(550, 200);
  for (const [selector, x, y] of [
    [".vml-frame__handle--corner", 840, 240], // Already at full width.
    [".vml-frame__handle--bottom", 840, 200], // Only horizontal movement.
    [".vml-frame__handle--bottom", 800, 200],
    [".vml-frame__handle--corner", 800, 200],
    [".vml-item__width-handle", 800, 200],
  ] as const) {
    const handle = scene.root.querySelector(selector)!;
    handle.dispatch("pointerdown", pointerEvent(800, 200));
    if (x === 800) {
      scene.doc.dispatch("pointermove", pointerEvent(720, 180));
      assert.ok(item.hasClass("vml-item--sized"));
    }
    scene.doc.dispatch("pointermove", pointerEvent(x, y));
    scene.doc.dispatch("pointerup", pointerEvent(x, y));
    await flushMicrotasks();
    assert.equal(commits.length, 0, selector);
    assert.ok(item.hasClass("vml-item--max-sized"));
    assert.equal(item.props["--vml-item-max-width"], "550px");
    assert.equal(item.props["--vml-item-width"], "");
  }
});

test("single-image width drag releases the cap and restores it on cancel or failed write", async () => {
  const { mount, commits, latestOpener, setWriteResult, layoutView } = await createInteractionsHarness({ writeOk: false });
  const scene = mount(['<!-- vml {"v":2,"rows":[{"maxWidthPx":200,"align":"left"}]} -->', "![[a.png]]", "<!-- /vml -->"]);
  const row = scene.root.querySelector(".vml-row")!;
  const item = row.querySelector(".vml-item")!;
  const handle = item.querySelector(".vml-item__width-handle")!;
  row.setRect(800, 200);
  item.setRect(200, 200);
  const assertCap = () => {
    assert.ok(item.hasClass("vml-item--max-sized"));
    assert.equal(item.hasClass("vml-item--sized"), false);
    assert.equal(item.props["--vml-item-max-width"], "200px");
    assert.equal(item.props["--vml-item-width"], "");
  };
  assertCap();
  for (const action of ["cancel", "failure", "success"]) {
    handle.dispatch("pointerdown", pointerEvent(200, 100));
    scene.doc.dispatch("pointermove", pointerEvent(400, 100));
    assert.ok(item.hasClass("vml-item--sized"));
    assert.equal(item.hasClass("vml-item--max-sized"), false);
    assert.equal(item.props["--vml-item-max-width"], "");
    assert.equal(item.props["--vml-item-width"], "50%");
    if (action === "cancel") scene.doc.dispatch("keydown", { key: "Escape", preventDefault() {}, stopPropagation() {} });
    else scene.doc.dispatch("pointerup", pointerEvent(400, 100));
    await flushMicrotasks();
    if (action !== "success") assertCap();
    if (action === "cancel") assert.equal(commits.length, 0);
    if (action === "failure") setWriteResult({ ok: true });
  }
  assert.equal(latestOpener(), '<!-- vml {"v":2,"rows":[{"width":0.5,"align":"left"}]} -->');
  layoutView.applySizing(scene.root, model.resetSingleSize(scene.layout, 0));
  assert.equal(item.hasClass("vml-item--sized"), false);
  assert.equal(item.hasClass("vml-item--max-sized"), false);
  assert.equal(item.props["--vml-item-max-width"], "");
});

test("the item menu resets only stored single-item sizing", async () => {
  const { mount, menuActions, latestOpener } = await createInteractionsHarness();
  for (const [settings, embeds, visible] of [
    [{ width: 0.5, align: "right" }, "![[a.png|320]]", true],
    [{ maxWidthPx: 240, align: "right" }, "![[a.png]]", true],
    [{}, "![[a.png|320]]", false],
    [{ maxWidthPx: 400 }, "![[a.png]] ![[b.png]]", false],
  ] as const) {
    const scene = mount([`<!-- vml ${JSON.stringify({ v: 2, rows: [settings] })} -->`, embeds, "<!-- /vml -->"]);
    scene.root.querySelector(".vml-item")!.dispatch("contextmenu", pointerEvent(0, 0));
    assert.equal(menuActions.has("resetImageSize"), visible);
    if (visible) {
      menuActions.get("resetImageSize")!();
      await flushMicrotasks();
      assert.equal(latestOpener(), '<!-- vml {"v":2,"rows":[{"align":"right"}]} -->');
    }
  }
});

test("a touch tap selects a narrow image without activating a button or opening the native viewer", async () => {
  const { mount, commits } = await createInteractionsHarness();
  const { root, container } = mount(["<!-- vml -->", "![[a.png]] ![[b.png]]", "<!-- /vml -->"]);
  container.addClass("cm-scroller");
  container.setRect(320, 600);
  const item = root.querySelector(".vml-item")!;
  const actions = item.querySelector(".vml-image-actions")!;
  Object.assign(actions, { offsetWidth: 140, offsetHeight: 48 });
  let stopped = false;
  const tap = pointerEvent(20, 32, { target: item, pointerType: "touch", stopPropagation() { stopped = true; } });
  item.setRect(60, 40, 4, 12);
  item.dispatch("pointerdown", tap);
  item.dispatch("click", tap);
  assert.ok(stopped);
  assert.ok(item.hasClass("vml-touch-actions"));
  assert.ok(actions.hasClass("vml-image-actions--below"));
  assert.equal(actions.props["--vml-actions-left"], "-4px");
  item.setRect(60, 40, 260, 120);
  item.dispatch("click", tap);
  assert.equal(actions.hasClass("vml-image-actions--below"), false);
  assert.equal(actions.props["--vml-actions-left"], "-80px");
  container.addClass("workspace-leaf");
  Object.assign(container.createDiv({ cls: "view-header" }), { offsetTop: 44, offsetHeight: 44 });
  item.setRect(60, 40, 260, 102);
  item.dispatch("click", tap);
  assert.ok(actions.hasClass("vml-image-actions--below"));
  item.setRect(60, 900, 260, -100);
  item.dispatch("click", tap);
  assert.equal(actions.props["--vml-actions-below"], "196px");
  item.dispatch("pointerenter", pointerEvent(280, 137, { pointerType: "mouse" }));
  assert.equal(item.hasClass("vml-touch-actions"), false);
  assert.equal(commits.length, 0);
});

test("image actions remove only the selected occurrence in one edit", async () => {
  const { mount, menuActions, commits } = await createInteractionsHarness();
  const scene = mount(["<!-- vml -->", "![[a.png|180]] ![[a.png|200]]", "<!-- /vml -->"]);
  const item = scene.root.querySelector(".vml-item")!;
  const toolbar = item.querySelector(".vml-image-actions")!;
  assert.ok(toolbar.children[0].hasClass("vml-item__grip"));
  const buttons = toolbar.children.slice(1);
  const press = (extra = {}) => item.dispatch("keydown", pointerEvent(0, 0, { target: item, key: "Delete", ...extra }));
  press({ repeat: true });
  press({ isComposing: true });
  press({ target: buttons[0] });
  press({ shiftKey: true });
  scene.root.addClass("vml-layout--dragging");
  press();
  scene.root.removeClass("vml-layout--dragging");
  assert.equal(commits.length, 0);

  press();
  buttons[1].dispatch("click", pointerEvent(0, 0));
  item.dispatch("contextmenu", pointerEvent(0, 0));
  menuActions.get("deleteImageEmbed")!();
  assert.equal(commits.length, 3);
  const remaining = ["<!-- vml -->", "![[a.png|200]]", "<!-- /vml -->"];
  for (const batch of commits) {
    assert.equal(batch.length, 1);
    assert.deepEqual(batch[0].replacement, remaining);
  }
  buttons[0].dispatch("click", pointerEvent(0, 0));
  assert.deepEqual(commits.at(-1)![0].replacement, [...remaining, "", "![[a.png|180]]"]);
});

test("Delete on the last image preserves both text columns", async () => {
  const { mount, commits } = await createInteractionsHarness();
  const scene = mount(["<!-- vml -->", "Left", "![[a.png]]", "Right", "<!-- /vml -->"]);
  const item = scene.root.querySelector(".vml-item")!;
  item.dispatch("keydown", pointerEvent(0, 0, { target: item, key: "Delete" }));
  assert.deepEqual(commits[0][0].replacement, ["Left", "", "Right"]);
});


test("holding Delete cannot delete editor text after the image gives up focus", async () => {
  const { mount, commits } = await createInteractionsHarness();
  const { root, doc } = mount(["<!-- vml -->", "![[a.png]]", "<!-- /vml -->"]);
  const item = root.querySelector(".vml-item")!;
  item.dispatch("keydown", pointerEvent(0, 0, { target: item, key: "Delete" }));
  let blocked = 0;
  const repeated = { key: "Delete", repeat: true, preventDefault() { blocked++; }, stopPropagation() {} };
  doc.dispatch("keydown", repeated);
  doc.dispatch("keydown", repeated);
  assert.equal(blocked, 2);
  assert.equal(commits.length, 1);
  doc.dispatch("keyup", { key: "Delete" });
  doc.dispatch("keydown", repeated);
  assert.equal(blocked, 2);
});

test("release above an image is checked before the returning touch toolbar can cover it", async () => {
  const { mount, commits } = await createInteractionsHarness();
  const { root, doc, container } = mount(["<!-- vml -->", "![[a.png]] ![[b.png]]", "<!-- /vml -->"]);
  container.addClass("cm-content");
  const grip = root.querySelector(".vml-item__grip")!;
  const item = root.querySelector(".vml-item")!;
  root.setRect(320, 120, 0, 200);
  grip.setRect(44, 44, 10, 140);
  doc.elementFromPoint = () => root.hasClass("vml-layout--dragging") ? container : grip;
  const touch = (x: number, y: number) => pointerEvent(x, y, { pointerType: "touch", target: grip });
  for (const y of [90, 160]) {
    item.dispatch("pointerdown", touch(30, 160));
    doc.dispatch("pointermove", touch(100, 160));
    assert.ok(root.hasClass("vml-exit-before"));
    doc.dispatch("pointerup", touch(100, y));
    assert.equal(commits.length, y === 90 ? 0 : 1);
  }
  assert.equal(commits[0][0].replacement[0], "![[a.png]]");
});
