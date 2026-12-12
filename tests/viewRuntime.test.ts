import assert from "node:assert/strict";
import { test } from "node:test";
import * as format from "../src/format/v2.ts";
import * as mediaUrl from "../src/layout/mediaUrl.ts";
import * as model from "../src/layout/model.ts";
import * as rowGeometry from "../src/layout/rowGeometry.ts";
import * as projections from "../src/layout/viewProjection.ts";
import * as textColumns from "../src/markdown/textColumns.ts";
import * as videoSource from "../src/view/videoSource.ts";
import { mockedModule } from "./support/mockedModule.ts";

test("hidden mode surfaces retain their last usable environment until real width or typography changes", async () => {
  const frames = new Map<number, () => void>(), observers: Array<() => void> = [], fonts = new Map<string, () => void>();
  let sequence = 0, environments = 0;
  class Observer { constructor(callback: () => void) { observers.push(callback); } observe() {} disconnect() {} }
  const win = { HTMLImageElement: class {}, HTMLVideoElement: class {}, ResizeObserver: Observer, MutationObserver: Observer,
    devicePixelRatio: 1, getComputedStyle: () => ({ fontSize: "16px" }),
    requestAnimationFrame(callback: () => void) { frames.set(++sequence, callback); return sequence; },
    cancelAnimationFrame(id: number) { frames.delete(id); }, addEventListener() {}, removeEventListener() {} };
  const el = { win, doc: { body: { className: "theme-light" }, documentElement: { className: "" }, fonts: {
    addEventListener(name: string, callback: () => void) { fonts.set(name, callback); }, removeEventListener() {},
  } }, clientWidth: 0, isConnected: true, addEventListener() {}, removeEventListener() {} };
  const module = await mockedModule<{ watchEnvironment(el: unknown, changed: () => void): () => void }>(new URL("../src/view/viewEnvironment.ts", import.meta.url), {});
  const stop = module.watchEnvironment(el, () => environments++);
  const flush = () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback()); };
  const resize = (width: number) => { el.clientWidth = width; observers.forEach(callback => callback()); flush(); };
  flush(); assert.equal(environments, 0);
  resize(720); assert.equal(environments, 1);
  for (let index = 0; index < 10; index++) { resize(0); resize(720); }
  assert.equal(environments, 1);
  resize(0); el.doc.body.className = "theme-dark"; fonts.get("loadingdone")!(); flush();
  assert.equal(environments, 1);
  resize(720); assert.equal(environments, 2);
  resize(430); assert.equal(environments, 3);
  stop();
});

test("media completion requests local measurements without changing the pane environment", async () => {
  const listeners = new Map<string, (event: { target: object }) => void>();
  const frames = new Map<number, () => void>();
  const fonts = new Map<string, () => void>();
  let sequence = 0, environments = 0, mediaUpdates = 0, layoutUpdates = 0;
  class ImageStub { currentSrc = "image.png"; src = "image.png"; naturalWidth = 320; naturalHeight = 240; }
  class VideoStub {}
  class Observer { observe(): void {} disconnect(): void {} }
  const win = { HTMLImageElement: ImageStub, HTMLVideoElement: VideoStub, ResizeObserver: Observer, MutationObserver: Observer,
    devicePixelRatio: 1, getComputedStyle: () => ({ fontSize: "16px" }),
    requestAnimationFrame(callback: () => void) { frames.set(++sequence, callback); return sequence; },
    cancelAnimationFrame(id: number) { frames.delete(id); }, addEventListener() {}, removeEventListener() {} };
  const el = { win, doc: { body: { className: "" }, documentElement: { className: "" },
    fonts: { addEventListener(name: string, callback: () => void) { fonts.set(name, callback); }, removeEventListener(name: string) { fonts.delete(name); } } },
    clientWidth: 720, isConnected: true,
    addEventListener(name: string, callback: (event: { target: object }) => void) { listeners.set(name, callback); },
    removeEventListener(name: string) { listeners.delete(name); } };
  const module = await mockedModule<{ watchEnvironment(el: unknown, changed: () => void, media: () => void, layout: () => void): () => void }>(new URL("../src/view/viewEnvironment.ts", import.meta.url), {});
  const stop = module.watchEnvironment(el, () => environments++, () => mediaUpdates++, () => layoutUpdates++);
  const flush = (): void => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback()); };
  flush();
  assert.equal(environments, 1);
  for (let index = 0; index < 10; index++) { listeners.get("load")!({ target: new ImageStub() }); flush(); }
  assert.equal(mediaUpdates, 10);
  assert.equal(environments, 1);
  const image = new ImageStub();
  listeners.get("load")!({ target: image }); listeners.get("load")!({ target: image });
  assert.equal(mediaUpdates, 11);
  listeners.get("vml-layout-rendered")!({ target: {} });
  assert.equal(layoutUpdates, 1);
  assert.equal(environments, 1, "completed Markdown only wakes measurement; it does not discard dimensions");
  fonts.get("loading")!(); flush();
  assert.equal(environments, 2);
  fonts.get("loadingdone")!(); flush();
  assert.equal(environments, 3);
  stop();
  assert.equal(listeners.size, 0);
  assert.equal(fonts.size, 0);
});

test("drag and focus classes on the page are not an environment change; a theme class is", async () => {
  const frames = new Map<number, () => void>();
  const mutations: Array<() => void> = [];
  let sequence = 0, environments = 0;
  class Observer { observe(): void {} disconnect(): void {} }
  class Mutations extends Observer { constructor(callback: () => void) { super(); mutations.push(callback); } }
  const body = { className: "theme-dark" };
  const win = { HTMLImageElement: class {}, HTMLVideoElement: class {}, ResizeObserver: Observer, MutationObserver: Mutations,
    devicePixelRatio: 1, getComputedStyle: () => ({ fontSize: "16px" }),
    requestAnimationFrame(callback: () => void) { frames.set(++sequence, callback); return sequence; },
    cancelAnimationFrame(id: number) { frames.delete(id); }, addEventListener() {}, removeEventListener() {} };
  const el = { win, doc: { body, documentElement: { className: "" }, fonts: { addEventListener() {}, removeEventListener() {} } },
    clientWidth: 720, isConnected: true, addEventListener() {}, removeEventListener() {} };
  const module = await mockedModule<{ watchEnvironment(el: unknown, changed: () => void): () => void; layoutClasses(className: string): string }>(
    new URL("../src/view/viewEnvironment.ts", import.meta.url), {});
  const stop = module.watchEnvironment(el, () => environments++);
  const flush = (): void => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback()); };
  const setBody = (className: string): void => { body.className = className; mutations.forEach(callback => callback()); flush(); };
  flush();
  assert.equal(environments, 1);
  setBody("theme-dark vml-is-dragging");
  setBody("theme-dark vml-is-dragging is-grabbing is-focused");
  setBody("theme-dark");
  assert.equal(environments, 1);
  for (let index = 0; index < 20; index++) setBody(index % 2 ? "theme-dark" : "theme-dark keyboard-animating");
  assert.equal(environments, 1, "mobile keyboard animation must not clear float dimensions in a feedback loop");
  for (let index = 0; index < 20; index++) setBody(index % 2 ? "theme-dark" : "theme-dark is-hidden-nav keyboard-animating");
  assert.equal(environments, 1, "overlay navigation must not rebuild loaded video widgets during touch scrolling");
  for (let index = 0; index < 20; index++) setBody(index % 2 ? "theme-dark" : "theme-dark hide-cursor");
  assert.equal(environments, 1, "touch cursor hiding is not a media measurement change");
  for (let index = 0; index < 20; index++) setBody(index % 2 ? "theme-dark" : "theme-dark mod-toolbar-open");
  assert.equal(environments, 1, "mobile input toolbar visibility does not replace the player");
  setBody("theme-light");
  assert.equal(environments, 2);
  assert.equal(module.layoutClasses("  b vml-x a is-grabbing "), "a b");
  stop();
});

test("Markdown completion wakes its pane after installing rendered or failed state", async () => {
  for (const outcome of ["rendered", "failed"]) {
  const notifications: Array<{ type: string; state: string }> = [];
  let renderState: (root: object) => string;
  class ElementStub {
    win = { Event };
    createDiv() { return new ElementStub(); }
    toggleClass(): void {} addClass(): void {} setCssProps(): void {}
    querySelectorAll() { return []; }
    dispatchEvent(event: Event): boolean { notifications.push({ type: event.type, state: renderState(this) }); return true; }
  }
  const errors: unknown[] = [];
  let reject!: (error: Error) => void;
  let resolve!: () => void;
  const rendering = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  const module = await mockedModule<{ renderLayout(el: unknown, options: unknown): object; layoutRenderState(root: object): string; layoutIsRendered(root: object): boolean }>(new URL("../src/view/layoutView.ts", import.meta.url), {
    obsidian: { MarkdownRenderer: { render: () => rendering } }, "../format/v2.ts": format, "../layout/mediaUrl.ts": mediaUrl, "../layout/model.ts": model, "../layout/rowGeometry.ts": rowGeometry, "../layout/viewProjection.ts": projections,
    "../markdown/textColumns.ts": textColumns, "./videoSource.ts": {}, "./excalidraw.ts": {}, "./pdfRegion.ts": {}, "./webEmbed.ts": {},
    "./crossrefView.ts": { numbered: (text: string) => text, markCaptions() {} }, "./media.ts": {}, "./mediaControls.ts": {}, "./mediaRefresh.ts": { liveMediaUrl: (url: string) => url, trackLiveMedia: () => () => {} }, "./messages.ts": {},
  }, { console: { error: (...args: unknown[]) => errors.push(args) } });
  renderState = root => module.layoutRenderState(root);
  const block = format.findV2Blocks(['<!-- vml {"v":2,"type":"text"} -->', 'Text', '<!-- /vml -->'])[0];
  const root = module.renderLayout(new ElementStub(), { app: {}, sourcePath: "note.md", model: model.modelFromBlock(block), editable: false, warning: null, component: { register() {} } });
  assert.equal(module.layoutRenderState(root), "pending");
  assert.equal(notifications.length, 0);
  if (outcome === "failed") reject(new Error("Markdown rejected")); else resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(module.layoutRenderState(root), outcome);
  assert.equal(module.layoutIsRendered(root), outcome === "rendered");
  assert.equal(errors.length, outcome === "failed" ? 1 : 0);
  assert.deepEqual(notifications, [{ type: "vml-layout-rendered", state: outcome }]);
  }
});

async function diagramHarness(render = () => Promise.resolve()) {
  const elements: ElementStub[] = [];
  const observers: ObserverStub[] = [];
  class ObserverStub {
    callback: () => void;
    disconnected = false;
    constructor(callback: () => void) { this.callback = callback; observers.push(this); }
    target: ElementStub | null = null;
    observe(target: ElementStub): void { this.target = target; }
    disconnect(): void { this.disconnected = true; }
  }
  class ElementStub {
    classes: Set<string>;
    props: Record<string, string> = {};
    children: ElementStub[] = [];
    parentElement: ElementStub | null = null;
    dataset: Record<string, string> = {};
    svg: { viewBox: { baseVal: { width: number; height: number } } } | null = null;
    error: string | null = null;
    win = { MutationObserver: ObserverStub, Event };
    events: string[] = [];
    dispatchEvent(event: Event): boolean { this.events.push(event.type); return true; }
    constructor(cls = "") { this.classes = new Set(cls.split(" ")); elements.push(this); }
    createSvg(_tag: string, options?: { cls?: string; attr?: Record<string, string> }): ElementStub {
      return this.createDiv(options);
    }
    createDiv(options?: { cls?: string; attr?: Record<string, string> }) {
      const child = new ElementStub(options?.cls);
      child.parentElement = this;
      for (const [key, value] of Object.entries(options?.attr ?? {})) child.dataset[key.replace("data-", "")] = value;
      this.children.push(child); return child;
    }
    closest(selector: string): ElementStub | null {
      const cls = selector.slice(1);
      if (this.classes.has(cls)) return this;
      for (let node = this.parentElement; node; node = node.parentElement) if (node.classes.has(cls)) return node;
      return null;
    }
    toggleClass(cls: string, on: boolean): void { if (on) this.classes.add(cls); else this.classes.delete(cls); }
    addClass(cls: string): void { this.classes.add(cls); }
    hasClass(cls: string): boolean { return this.classes.has(cls); }
    removeClass(cls: string): void { this.classes.delete(cls); }
    setCssProps(props: Record<string, string>): void { Object.assign(this.props, props); }
    descendants(): ElementStub[] { return this.children.flatMap(child => [child, ...child.descendants()]); }
    querySelectorAll(selector: string): ElementStub[] { return this.descendants().filter(child => child.classes.has(selector.slice(1))); }
    getAttribute(): null { return null; }
    querySelector(selector: string): unknown {
      if (selector === ".mermaid > svg") return this.svg;
      if (selector === "code.language-mermaid") return this.error === null ? null : { textContent: this.error };
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }
  const module = await mockedModule<{ renderLayout(el: unknown, options: unknown): ElementStub; layoutRenderState(root: object): string;
    applySizing(root: object, model: model.LayoutModel): void }>(new URL("../src/view/layoutView.ts", import.meta.url), {
    obsidian: { MarkdownRenderer: { render } }, "../format/v2.ts": format, "../layout/mediaUrl.ts": mediaUrl, "../layout/model.ts": model, "../layout/rowGeometry.ts": rowGeometry,
    "../layout/viewProjection.ts": projections, "../markdown/textColumns.ts": textColumns,
    "./crossrefView.ts": { numbered: (text: string) => text, markCaptions() {} }, "./media.ts": {}, "./mediaControls.ts": {}, "./mediaRefresh.ts": { liveMediaUrl: (url: string) => url, trackLiveMedia: () => () => {} }, "./videoSource.ts": {}, "./messages.ts": {}, "./excalidraw.ts": {}, "./pdfRegion.ts": {}, "./webEmbed.ts": {},
  });
  const create = (name: string, mixed = false) => {
    const cleanup: Array<() => void> = [];
    const block = format.findV2Blocks([`<!-- vml {"v":3,"kind":"media","rows":[{"items":${mixed ? 2 : 1}}]} -->`,
      "```mermaid", "flowchart LR", `A-->${name}`, "```", ...(mixed ? ["```mermaid", "flowchart TB", `C-->${name}`, "```"] : []), "<!-- /vml -->"])[0];
    const layout = model.modelFromBlock(block), tasks: Promise<void>[] = [];
    const root = module.renderLayout(new ElementStub(), { app: {}, sourcePath: "note.md", model: layout, editable: false,
      warning: null, component: { register: (stop: () => void) => cleanup.push(stop) }, renderTasks: tasks });
    const diagrams = root.querySelectorAll(".vml-item__diagram");
    return { root, diagram: diagrams[0], diagrams, layout, cleanup, tasks, unload() { while (cleanup.length) cleanup.pop()!(); } };
  };
  const draw = (diagram: ElementStub, width: number, height: number): void => {
    diagram.svg = { viewBox: { baseVal: { width, height } } };
    observers.find(observer => observer.target === diagram)!.callback();
  };
  return { module, create, draw, observers };
}

test("Mermaid waits for deferred native drawing, stops on disposal, and exposes completed errors", async () => {
  const { module, create, observers } = await diagramHarness();
  const rendered = create("B");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(module.layoutRenderState(rendered.root), "pending");
  assert.equal(rendered.diagram.classes.has("vml-item__diagram--pending"), true);
  rendered.diagram.svg = { viewBox: { baseVal: { width: 400, height: 100 } } };
  observers.at(-1)!.callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(module.layoutRenderState(rendered.root), "rendered");
  assert.equal(rendered.diagram.props["--vml-natural-width"], "400px");
  assert.equal(rendered.diagram.classes.has("vml-item__diagram--pending"), false);
  assert.deepEqual(rendered.root.events, ["vml-layout-rendered"], "the mobile pane wakes after actual diagram completion");
  const disposed = create("C");
  await new Promise(resolve => setImmediate(resolve));
  disposed.cleanup.forEach(stop => stop());
  assert.equal(observers.at(-1)!.disconnected, true);
  assert.equal(disposed.diagram.props["--vml-natural-width"], undefined);
  const failed = create("D");
  await new Promise(resolve => setImmediate(resolve));
  failed.diagram.error = "Error parsing Mermaid diagram!\n\nParse error";
  observers.at(-1)!.callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(module.layoutRenderState(failed.root), "rendered");
  assert.equal(failed.diagram.classes.has("vml-item__diagram--pending"), false);
});

test("closing a component before Markdown completes prevents late diagram observers and releases render tasks", async () => {
  let complete!: () => void;
  const promise = new Promise<void>(resolve => { complete = resolve; });
  const { module, create, observers } = await diagramHarness(() => promise);
  const late = create("Late");
  late.unload(); complete();
  await Promise.all(late.tasks);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(observers.length, 0);
  assert.equal(late.cleanup.length, 0, "nothing registers against the unloaded component");
  assert.notEqual(module.layoutRenderState(late.root), "pending");
});

test("diagram proportions survive sizing reuse, explicit weights and dimensions arriving after a resize", async () => {
  const { module, create, draw } = await diagramHarness();
  const mixed = create("Ratios", true);
  await new Promise(resolve => setImmediate(resolve));
  draw(mixed.diagrams[0], 400, 100); draw(mixed.diagrams[1], 100, 100);
  await Promise.all(mixed.tasks);
  const grows = () => mixed.root.querySelectorAll(".vml-item").map(item => Number(item.props["--vml-grow"]));
  const ratioGrows = [1.6, 0.4];
  const weightGrows = [0.8, 1.2];
  const assertApprox = (actual: number[], expected: number[]) => {
    assert.equal(actual.length, expected.length);
    actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-9, `${actual.join(",")} !== ${expected.join(",")}`));
  };
  for (const layout of [model.setBlockWidth(mixed.layout, 0.7), model.setRowHeight(mixed.layout, 0, 300), model.scaleRows(mixed.layout, 1.3), mixed.layout]) {
    module.applySizing(mixed.root, layout); assertApprox(grows(), ratioGrows);
  }
  assert.equal(mixed.root.querySelectorAll(".vml-row")[0]?.classes.has("vml-row--proportioned"), true);
  module.applySizing(mixed.root, model.setWeights(mixed.layout, 0, [2, 3])); assertApprox(grows(), weightGrows);
  module.applySizing(mixed.root, mixed.layout); assertApprox(grows(), ratioGrows);

  const pending = create("PendingRatios", true);
  module.applySizing(pending.root, model.setWeights(pending.layout, 0, [2, 3]));
  await new Promise(resolve => setImmediate(resolve));
  draw(pending.diagrams[0], 400, 100); draw(pending.diagrams[1], 100, 100);
  await Promise.all(pending.tasks);
  assertApprox(pending.root.querySelectorAll(".vml-item").map(item => Number(item.props["--vml-grow"])), weightGrows);
  module.applySizing(pending.root, pending.layout);
  assertApprox(pending.root.querySelectorAll(".vml-item").map(item => Number(item.props["--vml-grow"])), ratioGrows);
});

async function mediaLayoutHarness(resolved: Record<string, string | null>) {
  class MediaElementStub {
    tagName: string;
    classes: Set<string>;
    props: Record<string, string> = {};
    attrs: Record<string, string> = {};
    dataset: Record<string, string> = {};
    children: MediaElementStub[] = [];
    parentElement: MediaElementStub | null = null;
    listeners = new Map<string, Array<() => void>>();
    win = { Event };
    complete = false;
    naturalWidth = 0;
    naturalHeight = 0;
    readyState = 0;
    videoWidth = 0;
    videoHeight = 0;
    controls = false;
    preload = "";
    constructor(tag = "div", cls = "") {
      this.tagName = tag.toUpperCase();
      this.classes = new Set(cls.split(/\s+/).filter(Boolean));
    }
    createDiv(options?: { cls?: string; attr?: Record<string, string>; text?: string }): MediaElementStub {
      return this.appendTag("div", options);
    }
    createSvg(tag: string, options?: { cls?: string; attr?: Record<string, string> }): MediaElementStub {
      return this.createEl(tag, options);
    }

    createEl(tag: string, options?: { cls?: string; attr?: Record<string, string>; text?: string }): MediaElementStub {
      return this.appendTag(tag, options);
    }
    appendTag(tag: string, options?: { cls?: string; attr?: Record<string, string>; text?: string }): MediaElementStub {
      const child = new MediaElementStub(tag, options?.cls);
      child.parentElement = this;
      for (const [key, value] of Object.entries(options?.attr ?? {})) {
        child.attrs[key] = value;
        if (key.startsWith("data-")) child.dataset[key.slice(5)] = value;
      }
      this.children.push(child);
      return child;
    }
    getAttribute(name: string): string | null { return this.attrs[name] ?? null; }
    setAttribute(name: string, value: string): void {
      this.attrs[name] = value;
      if (name.startsWith("data-")) this.dataset[name.slice(5)] = value;
    }
    addEventListener(name: string, fn: () => void): void {
      const list = this.listeners.get(name) ?? [];
      list.push(fn);
      this.listeners.set(name, list);
    }
    removeEventListener(name: string, fn: () => void): void {
      const list = this.listeners.get(name);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    fire(name: string): void {
      for (const fn of [...(this.listeners.get(name) ?? [])]) fn();
    }
    closest(selector: string): MediaElementStub | null {
      const cls = selector.slice(1);
      if (this.classes.has(cls)) return this;
      for (let node = this.parentElement; node; node = node.parentElement) {
        if (node.classes.has(cls)) return node;
      }
      return null;
    }
    toggleClass(cls: string, on: boolean): void { if (on) this.classes.add(cls); else this.classes.delete(cls); }
    addClass(...cls: string[]): void { cls.forEach(name => this.classes.add(name)); }
    hasClass(cls: string): boolean { return this.classes.has(cls); }
    removeClass(cls: string): void { this.classes.delete(cls); }
    setCssProps(props: Record<string, string>): void { Object.assign(this.props, props); }
    descendants(): MediaElementStub[] { return this.children.flatMap(child => [child, ...child.descendants()]); }
    querySelectorAll(selector: string): MediaElementStub[] {
      const cls = selector.slice(1);
      return this.descendants().filter(child => child.classes.has(cls));
    }
    querySelector(selector: string): MediaElementStub | null { return this.querySelectorAll(selector)[0] ?? null; }
    dispatchEvent(): boolean { return true; }
  }

  const module = await mockedModule<{
    renderLayout(el: unknown, options: unknown): MediaElementStub;
    applySizing(root: unknown, layout: model.LayoutModel): void;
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
      resolveMedia: (_app: unknown, embed: format.V2Embed) => {
        const url = resolved[embed.target];
        return url ? { url, file: null } : null;
      },
    },
    "./mediaControls.ts": { isolateMediaControls() {} },
    "./mediaRefresh.ts": { liveMediaUrl: (url: string) => url, trackLiveMedia: () => () => {} },
    "./videoSource.ts": videoSource,
    "./messages.ts": { t: (key: string) => key },
    "./excalidraw.ts": {},
    "./pdfRegion.ts": {},
    "./webEmbed.ts": { renderWebFrame() {}, renderWebLink() {} },
  });

  const render = (lines: string[]) => {
    const block = format.findV2Blocks(lines)[0];
    assert.ok(block);
    const layout = model.modelFromBlock(block);
    const root = module.renderLayout(new MediaElementStub(), {
      app: {},
      sourcePath: "note.md",
      model: layout,
      editable: true,
      warning: null,
    });
    return { root, layout };
  };

  return { module, render, MediaElementStub };
}

test("video preview URLs with #t=0.001 hit cached mediaSizes via canonical mediaKeys across re-renders", async () => {
  const { module, render } = await mediaLayoutHarness({
    "clip.mp4": "app://vault/clip.mp4",
    "photo.png": "app://vault/photo.png",
  });
  const lines = [
    '<!-- vml {"v":2,"rows":[{"height":220}]} -->',
    "![[clip.mp4]] ![[photo.png]]",
    "<!-- /vml -->",
  ];

  // First render: video src carries #t=0.001; metadata and image load populate mediaSizes under canonical keys.
  const first = render(lines);
  const firstRow = first.root.querySelector(".vml-row")!;
  const firstVideo = first.root.querySelectorAll(".vml-item__media")[0];
  const firstImg = first.root.querySelectorAll(".vml-item__media")[1];
  assert.equal(firstVideo.getAttribute("src"), "app://vault/clip.mp4#t=0.001");
  assert.equal(firstRow.hasClass("vml-row--proportioned"), false);

  firstVideo.readyState = 1;
  firstVideo.videoWidth = 1600;
  firstVideo.videoHeight = 900;
  firstVideo.fire("loadedmetadata");
  firstImg.complete = true;
  firstImg.naturalWidth = 900;
  firstImg.naturalHeight = 900;
  firstImg.fire("load");

  assert.equal(firstRow.hasClass("vml-row--proportioned"), true);
  assert.equal(firstRow.props["--vml-frame-max-height"], "220px");
  const expected = rowGeometry.multiRowGeometry([16 / 9, 1], null, 220)!;
  assert.equal(firstRow.props["--vml-group-max"], `${expected.groupMaxWidth}px`);

  // Second render before metadata loads (readyState === 0, videoWidth === 0): canonical mediaKeys still resolves mediaSizes.
  const second = render(lines);
  const secondRow = second.root.querySelector(".vml-row")!;
  const secondVideo = second.root.querySelectorAll(".vml-item__media")[0];
  assert.equal(secondVideo.getAttribute("src"), "app://vault/clip.mp4#t=0.001");
  assert.equal(secondVideo.readyState, 0);
  assert.equal(secondRow.hasClass("vml-row--proportioned"), true);
  assert.equal(secondRow.props["--vml-group-max"], `${expected.groupMaxWidth}px`);
  const secondFrames = second.root.querySelectorAll(".vml-media-frame");
  assert.ok(Math.abs(Number(secondFrames[0].props["--vml-frame-ratio"]) - 16 / 9) < 1e-9);
  assert.ok(Math.abs(Number(secondFrames[1].props["--vml-frame-ratio"]) - 1) < 1e-9);

  // Live applySizing updates before metadata loads keep proportioned geometry intact.
  const weighted = model.setWeights(second.layout, 0, [1.5, 0.5]);
  module.applySizing(second.root, weighted);
  const expectedWeighted = rowGeometry.multiRowGeometry([16 / 9, 1], [1.5, 0.5], 220)!;
  assert.equal(secondRow.hasClass("vml-row--proportioned"), true);
  assert.equal(secondRow.props["--vml-group-max"], `${expectedWeighted.groupMaxWidth}px`);
  assert.ok(Math.abs(Number(secondFrames[0].props["--vml-frame-ratio"]) - expectedWeighted.frameRatios[0]) < 1e-9);
  assert.ok(Math.abs(Number(secondFrames[1].props["--vml-frame-ratio"]) - expectedWeighted.frameRatios[1]) < 1e-9);
});

test("mixed, missing, and unloaded multi-item rows clear proportioned classes and CSS variables cleanly", async () => {
  const { module, render } = await mediaLayoutHarness({
    "ok.png": "app://vault/ok.png",
    "unloaded.png": "app://vault/unloaded.png",
    "missing.png": null,
  });

  // Image + web embed: never proportioned, normalized fallback flex grows.
  const webMixed = render([
    '<!-- vml {"v":3,"kind":"media","rows":[{"items":2,"height":200}]} -->',
    "![[ok.png]]",
    '<iframe src="https://example.org/embed" height="352"></iframe>',
    "<!-- /vml -->",
  ]);
  const okImg = webMixed.root.querySelectorAll(".vml-item__media")[0];
  okImg.complete = true;
  okImg.naturalWidth = 1600;
  okImg.naturalHeight = 800;
  okImg.fire("load");

  const webRow = webMixed.root.querySelector(".vml-row")!;
  assert.equal(webRow.hasClass("vml-row--proportioned"), false);
  assert.equal(webRow.props["--vml-group-max"], "");
  assert.equal(webRow.props["--vml-frame-max-height"], "");
  for (const frame of webMixed.root.querySelectorAll(".vml-media-frame")) {
    assert.equal(frame.props["--vml-frame-ratio"], "");
  }
  // Known image ratio (2) + web fallback (1) normalized so sum = 2 -> [4/3, 2/3].
  const webGrows = webMixed.root.querySelectorAll(".vml-item").map(item => Number(item.props["--vml-grow"]));
  assert.ok(Math.abs(webGrows[0] - 4 / 3) < 1e-9);
  assert.ok(Math.abs(webGrows[1] - 2 / 3) < 1e-9);

  // Missing media and zero-size unloaded image rows also stay non-proportioned with normalized grows.
  for (const secondTarget of ["missing.png", "unloaded.png"]) {
    const partial = render([
      '<!-- vml {"v":2,"rows":[{"height":220}]} -->',
      `![[ok.png]] ![[${secondTarget}]]`,
      "<!-- /vml -->",
    ]);
    const row = partial.root.querySelector(".vml-row")!;
    assert.equal(row.hasClass("vml-row--proportioned"), false);
    assert.equal(row.props["--vml-group-max"], "");
    assert.equal(row.props["--vml-frame-max-height"], "");
    for (const frame of partial.root.querySelectorAll(".vml-media-frame")) {
      assert.equal(frame.props["--vml-frame-ratio"], "");
    }
    const grows = partial.root.querySelectorAll(".vml-item").map(item => Number(item.props["--vml-grow"]));
    assert.ok(Math.abs(grows[0] + grows[1] - 2) < 1e-9);
  }

  // Transitioning a previously proportioned row into fallback clears stale class and every proportional CSS var.
  const pair = render([
    '<!-- vml {"v":2,"rows":[{"height":220}]} -->',
    "![[ok.png]] ![[ok.png]]",
    "<!-- /vml -->",
  ]);
  const pairRow = pair.root.querySelector(".vml-row")!;
  assert.equal(pairRow.hasClass("vml-row--proportioned"), true);
  assert.notEqual(pairRow.props["--vml-group-max"], "");
  assert.notEqual(pairRow.props["--vml-frame-max-height"], "");
  for (const frame of pair.root.querySelectorAll(".vml-media-frame")) {
    assert.notEqual(frame.props["--vml-frame-ratio"], "");
  }

  // Re-applying sizing with a web-mixed model on the same row clears all proportional state.
  module.applySizing(pair.root, webMixed.layout);
  assert.equal(pairRow.hasClass("vml-row--proportioned"), false);
  assert.equal(pairRow.props["--vml-group-max"], "");
  assert.equal(pairRow.props["--vml-frame-max-height"], "");
  for (const frame of pair.root.querySelectorAll(".vml-media-frame")) {
    assert.equal(frame.props["--vml-frame-ratio"], "");
  }
  const fallbackGrows = pair.root.querySelectorAll(".vml-item").map(item => Number(item.props["--vml-grow"]));
  assert.ok(Math.abs(fallbackGrows[0] - 4 / 3) < 1e-9);
  assert.ok(Math.abs(fallbackGrows[1] - 2 / 3) < 1e-9);
});

test("live image and video listeners survive repeated in-place reloads without { once: true }", async () => {
  const { render } = await mediaLayoutHarness({
    "photo.png": "app://vault/photo.png",
    "clip.mp4": "app://vault/clip.mp4",
  });
  const rendered = render([
    '<!-- vml {"v":2,"rows":[{"height":220}]} -->',
    "![[photo.png]] ![[clip.mp4]]",
    "<!-- /vml -->",
  ]);
  const [img, video] = rendered.root.querySelectorAll(".vml-item__media");
  const row = rendered.root.querySelector(".vml-row")!;
  const frames = rendered.root.querySelectorAll(".vml-media-frame");

  img.complete = true; img.naturalWidth = 1600; img.naturalHeight = 900; img.fire("load");
  video.readyState = 1; video.videoWidth = 900; video.videoHeight = 900; video.fire("loadedmetadata");
  assert.ok(Math.abs(Number(frames[0].props["--vml-frame-ratio"]) - 16 / 9) < 1e-9);

  // External plugin (e.g. Image Converter) reloads img.src in-place with new rotated dimensions.
  img.setAttribute("src", "app://vault/photo.png?1730000000");
  img.naturalWidth = 900; img.naturalHeight = 1600;
  img.fire("load");

  const updated = rowGeometry.multiRowGeometry([9 / 16, 1], null, 220)!;
  assert.equal(img.props["--vml-natural-width"], "900px");
  assert.equal(row.props["--vml-group-max"], `${updated.groupMaxWidth}px`);
  assert.ok(Math.abs(Number(frames[0].props["--vml-frame-ratio"]) - 9 / 16) < 1e-9);
});
