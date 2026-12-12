import assert from "node:assert/strict";
import { test } from "node:test";

import * as format from "../src/format/v2.ts";
import * as calloutLayout from "../src/layout/calloutImages.ts";
import * as mediaUrl from "../src/layout/mediaUrl.ts";
import * as model from "../src/layout/model.ts";
import * as rowGeometry from "../src/layout/rowGeometry.ts";
import * as projections from "../src/layout/viewProjection.ts";
import * as textColumns from "../src/markdown/textColumns.ts";
import * as videoSource from "../src/view/videoSource.ts";
import { mockedModule } from "./support/mockedModule.ts";

class FakeTFile {
  path: string;
  extension: string;
  stat: { mtime: number };
  constructor(path: string, mtime = 1000) {
    this.path = path;
    const dot = path.lastIndexOf(".");
    this.extension = dot >= 0 ? path.slice(dot + 1) : "";
    this.stat = { mtime };
  }
}

class FakeTFolder {
  path: string;
  constructor(path: string) { this.path = path; }
}

class FakeComponent {
  private cleanups: Array<() => void> = [];
  register(cb: () => void): void { this.cleanups.push(cb); }
  unload(): void {
    while (this.cleanups.length > 0) {
      this.cleanups.pop()!();
    }
  }
}

class FakeTimers {
  private nextId = 1;
  private tasks = new Map<number, { delay: number; callback: () => void }>();
  scheduled = 0;
  cleared = 0;

  setTimeout = (callback: () => void, delay = 0): number => {
    const id = this.nextId++;
    this.scheduled += 1;
    this.tasks.set(id, { delay, callback });
    return id;
  };

  clearTimeout = (id?: number): void => {
    if (id !== undefined && this.tasks.delete(id)) {
      this.cleared += 1;
    }
  };

  get pendingCount(): number {
    return this.tasks.size;
  }

  flushAll(): void {
    const current = [...this.tasks.entries()];
    this.tasks.clear();
    for (const [, task] of current) {
      task.callback();
    }
  }
}

class DomNode {
  tagName: string;
  classes: Set<string>;
  props: Record<string, string> = {};
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  children: DomNode[] = [];
  parentElement: DomNode | null = null;
  listeners = new Map<string, Array<{ fn: () => void; once: boolean }>>();
  events: string[] = [];
  win = { Event };
  doc: { createElement: (tag: string) => DomNode };
  isConnected = true;
  complete = false;
  naturalWidth = 0;
  naturalHeight = 0;
  readyState = 0;
  videoWidth = 0;
  videoHeight = 0;
  controls = false;
  preload = "";
  loadCalls = 0;

  constructor(tag = "div", cls = "") {
    this.tagName = tag.toUpperCase();
    this.classes = new Set(cls.split(/\s+/).filter(Boolean));
    this.doc = { createElement: (nextTag: string) => new DomNode(nextTag) };
  }

  get src(): string {
    return this.attrs.src ?? "";
  }

  set src(value: string) {
    this.attrs.src = value;
  }

  get childNodes(): DomNode[] {
    return this.children;
  }

  createDiv(options?: { cls?: string; attr?: Record<string, string>; text?: string }): DomNode {
    return this.appendTag("div", options);
  }

  createSvg(tag: string, options?: { cls?: string; attr?: Record<string, string> }): DomNode {
    return this.createEl(tag, options);
  }

  createEl(tag: string, options?: { cls?: string; attr?: Record<string, string>; text?: string }): DomNode {
    return this.appendTag(tag, options);
  }

  appendTag(tag: string, options?: { cls?: string; attr?: Record<string, string>; text?: string }): DomNode {
    const child = new DomNode(tag, options?.cls);
    child.parentElement = this;
    for (const [key, value] of Object.entries(options?.attr ?? {})) {
      child.setAttribute(key, value);
    }
    this.children.push(child);
    return child;
  }

  append(...nodes: DomNode[]): void {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
  }

  replaceWith(...nodes: DomNode[]): void {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    const index = siblings.indexOf(this);
    if (index < 0) return;
    for (const node of nodes) node.parentElement = this.parentElement;
    siblings.splice(index, 1, ...nodes);
    this.parentElement = null;
  }

  remove(): void {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    const index = siblings.indexOf(this);
    if (index >= 0) siblings.splice(index, 1);
    this.parentElement = null;
    this.isConnected = false;
  }

  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
    if (name.startsWith("data-")) {
      this.dataset[name.slice(5)] = value;
    }
  }

  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }

  addEventListener(name: string, fn: () => void, options?: { once?: boolean }): void {
    const list = this.listeners.get(name) ?? [];
    list.push({ fn, once: Boolean(options?.once) });
    this.listeners.set(name, list);
  }

  removeEventListener(name: string, fn: () => void): void {
    const list = this.listeners.get(name);
    if (!list) return;
    const index = list.findIndex((entry) => entry.fn === fn);
    if (index >= 0) list.splice(index, 1);
  }

  listenerCount(name: string): number {
    return this.listeners.get(name)?.length ?? 0;
  }

  fire(name: string): void {
    const list = this.listeners.get(name);
    if (!list) return;
    for (const entry of [...list]) {
      if (entry.once) {
        this.removeEventListener(name, entry.fn);
      }
      entry.fn();
    }
  }

  load(): void {
    this.loadCalls += 1;
  }

  dispatchEvent(event: Event): boolean {
    this.events.push(event.type);
    return true;
  }

  matches(selector: string): boolean {
    return selector.split(",").map((part) => part.trim()).some((part) => {
      if (part.startsWith(".")) return this.classes.has(part.slice(1));
      return this.tagName === part.toUpperCase();
    });
  }

  closest(selector: string): DomNode | null {
    if (this.matches(selector)) return this;
    for (let node = this.parentElement; node; node = node.parentElement) {
      if (node.matches(selector)) return node;
    }
    return null;
  }

  toggleClass(cls: string, on: boolean): void {
    if (on) this.classes.add(cls);
    else this.classes.delete(cls);
  }

  addClass(...cls: string[]): void {
    cls.forEach((name) => this.classes.add(name));
  }

  hasClass(cls: string): boolean {
    return this.classes.has(cls);
  }

  removeClass(...cls: string[]): void {
    cls.forEach((name) => this.classes.delete(name));
  }

  setCssProps(props: Record<string, string>): void {
    Object.assign(this.props, props);
  }

  descendants(): DomNode[] {
    return this.children.flatMap((child) => [child, ...child.descendants()]);
  }

  querySelectorAll(selector: string): DomNode[] {
    const parts = selector.split(",").map((part) => part.trim());
    return this.descendants().filter((child) => parts.some((part) => {
      if (part.startsWith(":scope > ")) {
        return child.parentElement === this && child.matches(part.slice(":scope > ".length));
      }
      if (part.includes(" ")) {
        const [ancestorSel, targetSel] = part.split(/\s+/);
        return child.matches(targetSel) && child.parentElement?.closest(ancestorSel) !== null;
      }
      return child.matches(part);
    }));
  }

  querySelector(selector: string): DomNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

interface RefreshModule {
  trackLiveMedia(path: string, el: unknown, kind: "image" | "video"): () => void;
  liveMediaUrl(url: string, filePath?: string | null): string;
  trackedLiveMediaCount(path?: string): number;
  refreshMediaFile(app: unknown, file: FakeTFile, onInvalidate?: (path: string) => void): number;
  renameTrackedMedia(oldPath: string, newPath: string, onInvalidate?: (path: string) => void): void;
  clearTrackedMedia(path: string, onInvalidate?: (path: string) => void): void;
  registerMediaRefresh(plugin: unknown, options?: { debounceMs?: number; onInvalidate?: (path: string) => void; timers?: FakeTimers }): void;
}

interface LayoutViewModule {
  renderLayout(container: unknown, options: Record<string, unknown>): DomNode;
  applySizing(root: unknown, layout: model.LayoutModel): void;
  invalidateMediaSize(filePath: string): void;
}

async function createRuntimeHarness(initialFiles: Record<string, FakeTFile>, options: { debounceMs?: number } = {}) {
  const files = new Map<string, FakeTFile>(Object.entries(initialFiles));
  const vaultListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const pluginCleanups: Array<() => void> = [];
  const timers = new FakeTimers();
  const invalidated: string[] = [];

  const vault = {
    getResourcePath(file: FakeTFile): string {
      return `app://local/vault/${encodeURI(file.path)}?${file.stat.mtime}`;
    },
    getAbstractFileByPath(path: string): FakeTFile | null {
      return files.get(path) ?? null;
    },
    on(event: string, callback: (...args: unknown[]) => void) {
      const list = vaultListeners.get(event) ?? [];
      list.push(callback);
      vaultListeners.set(event, list);
      return { event, callback };
    },
    emit(event: string, ...args: unknown[]): void {
      for (const callback of [...(vaultListeners.get(event) ?? [])]) {
        callback(...args);
      }
    },
  };

  const app = {
    vault,
    workspace: { containerEl: { win: timers } },
  };

  const plugin = {
    app,
    registerEvent(ref: { event: string; callback: (...args: unknown[]) => void }): void {
      pluginCleanups.push(() => {
        const list = vaultListeners.get(ref.event);
        if (!list) return;
        const idx = list.indexOf(ref.callback);
        if (idx >= 0) list.splice(idx, 1);
      });
    },
    register(cb: () => void): void {
      pluginCleanups.push(cb);
    },
    unload(): void {
      while (pluginCleanups.length > 0) {
        pluginCleanups.pop()!();
      }
    },
  };

  const mediaRefresh = await mockedModule<RefreshModule>(
    new URL("../src/view/mediaRefresh.ts", import.meta.url),
    {
      obsidian: { TFile: FakeTFile },
      "../layout/mediaUrl.ts": mediaUrl,
      "../layout/viewProjection.ts": projections,
      "./videoSource.ts": videoSource,
    },
  );

  const resolveMedia = (_app: unknown, embed: format.V2Embed) => {
    const direct = files.get(embed.target);
    if (direct) {
      return { url: vault.getResourcePath(direct), file: direct };
    }
    for (const file of files.values()) {
      if (file.path.endsWith(`/${embed.target}`) || file.path === embed.target) {
        return { url: vault.getResourcePath(file), file };
      }
    }
    return null;
  };

  const layoutView = await mockedModule<LayoutViewModule>(
    new URL("../src/view/layoutView.ts", import.meta.url),
    {
      obsidian: { MarkdownRenderer: { render: () => Promise.resolve() } },
      "../format/v2.ts": format,
      "../layout/mediaUrl.ts": mediaUrl,
      "../layout/model.ts": model,
      "../layout/rowGeometry.ts": rowGeometry,
      "../layout/viewProjection.ts": projections,
      "../markdown/textColumns.ts": textColumns,
      "./crossrefView.ts": { numbered: (text: string) => text, markCaptions() {} },
      "./media.ts": { resolveMedia },
      "./mediaControls.ts": { isolateMediaControls() {} },
      "./mediaRefresh.ts": mediaRefresh,
      "./videoSource.ts": videoSource,
      "./messages.ts": { t: (key: string) => key },
      "./excalidraw.ts": {},
      "./pdfRegion.ts": {},
      "./webEmbed.ts": { renderWebFrame() {}, renderWebLink() {} },
    },
  );

  mediaRefresh.registerMediaRefresh(plugin, {
    debounceMs: options.debounceMs ?? 100,
    timers,
    onInvalidate: (path) => {
      invalidated.push(path);
      layoutView.invalidateMediaSize(path);
    },
  });

  const renderBlock = (lines: string[], extra: { staticExport?: boolean; renderWebEmbeds?: boolean; component?: FakeComponent } = {}) => {
    const block = format.findV2Blocks(lines)[0];
    assert.ok(block);
    const layout = model.modelFromBlock(block);
    const component = extra.component ?? new FakeComponent();
    const root = layoutView.renderLayout(new DomNode(), {
      app,
      sourcePath: "note.md",
      model: layout,
      editable: !extra.staticExport,
      warning: null,
      component,
      staticExport: extra.staticExport,
      renderWebEmbeds: extra.renderWebEmbeds,
    });
    return { root, layout, component };
  };

  return { app, vault, plugin, files, timers, invalidated, mediaRefresh, layoutView, resolveMedia, renderBlock };
}

test("in-place image dimension change invalidates mediaSizes and updates geometry across split/reading views", async () => {
  const photoA = new FakeTFile("assets/a.png", 1000);
  const photoB = new FakeTFile("assets/b.png", 1000);
  const h = await createRuntimeHarness({ "assets/a.png": photoA, "assets/b.png": photoB });
  const lines = [
    '<!-- vml {"v":2,"rows":[{"height":220}]} -->',
    "![[assets/a.png]] ![[assets/b.png]]",
    "<!-- /vml -->",
  ];

  // Mount two independent live views (e.g. Live Preview + Reading View / split pane).
  const lpView = h.renderBlock(lines);
  const rvView = h.renderBlock(lines);
  assert.equal(h.mediaRefresh.trackedLiveMediaCount("assets/a.png"), 2);
  assert.equal(h.mediaRefresh.trackedLiveMediaCount("assets/b.png"), 2);

  // Initial load: a.png is 16:9 (1600x900), b.png is 1:1 (900x900).
  for (const view of [lpView, rvView]) {
    const [imgA, imgB] = view.root.querySelectorAll(".vml-item__media");
    imgA.complete = true; imgA.naturalWidth = 1600; imgA.naturalHeight = 900; imgA.fire("load");
    imgB.complete = true; imgB.naturalWidth = 900; imgB.naturalHeight = 900; imgB.fire("load");
  }

  const initialGeometry = rowGeometry.multiRowGeometry([16 / 9, 1], null, 220)!;
  for (const view of [lpView, rvView]) {
    const row = view.root.querySelector(".vml-row")!;
    const frames = view.root.querySelectorAll(".vml-media-frame");
    const items = view.root.querySelectorAll(".vml-item");
    assert.equal(row.props["--vml-group-max"], `${initialGeometry.groupMaxWidth}px`);
    assert.ok(Math.abs(Number(frames[0].props["--vml-frame-ratio"]) - 16 / 9) < 1e-9);
    assert.ok(Math.abs(Number(items[0].props["--vml-grow"]) - initialGeometry.grows[0]) < 1e-9);
    view.root.events.length = 0;
  }

  // Edit a.png in-place: rotated/cropped from 16:9 (1600x900) to 9:16 (900x1600).
  photoA.stat.mtime = 2000;
  h.vault.emit("modify", photoA);
  h.timers.flushAll();

  assert.deepEqual(h.invalidated, ["assets/a.png"]);
  const nextGeometry = rowGeometry.multiRowGeometry([9 / 16, 1], null, 220)!;

  for (const view of [lpView, rvView]) {
    const [imgA] = view.root.querySelectorAll(".vml-item__media");
    assert.equal(imgA.getAttribute("src"), "app://local/vault/assets/a.png?2000&vml-rev=2000-1");

    // Browser completes loading new pixels with 9:16 dimensions.
    imgA.naturalWidth = 900;
    imgA.naturalHeight = 1600;
    imgA.fire("load");

    const row = view.root.querySelector(".vml-row")!;
    const frames = view.root.querySelectorAll(".vml-media-frame");
    const items = view.root.querySelectorAll(".vml-item");
    assert.equal(imgA.props["--vml-natural-width"], "900px");
    assert.equal(imgA.getAttribute("width"), "900");
    assert.equal(imgA.getAttribute("height"), "1600");
    assert.equal(row.props["--vml-group-max"], `${nextGeometry.groupMaxWidth}px`);
    assert.ok(Math.abs(Number(frames[0].props["--vml-frame-ratio"]) - 9 / 16) < 1e-9);
    assert.ok(Math.abs(Number(items[0].props["--vml-grow"]) - nextGeometry.grows[0]) < 1e-9);
    assert.deepEqual(view.root.events, ["vml-layout-rendered"]);
  }

  // Newly mounted view hits freshly updated 9:16 dimensions from mediaSizes (not stale 16:9).
  const freshView = h.renderBlock(lines);
  const freshRow = freshView.root.querySelector(".vml-row")!;
  const [freshImgA] = freshView.root.querySelectorAll(".vml-item__media");
  assert.equal(freshImgA.getAttribute("src"), "app://local/vault/assets/a.png?2000&vml-rev=2000-1");
  assert.equal(freshImgA.getAttribute("width"), "900");
  assert.equal(freshImgA.getAttribute("height"), "1600");
  assert.equal(freshRow.props["--vml-group-max"], `${nextGeometry.groupMaxWidth}px`);
});

test("same-dimension image edits still cache-bust src and replace previous vml-rev cleanly", async () => {
  const photo = new FakeTFile("photo.png", 1000);
  const h = await createRuntimeHarness({ "photo.png": photo });
  const view = h.renderBlock(["<!-- vml -->", "![[photo.png]]", "<!-- /vml -->"]);
  const [img] = view.root.querySelectorAll(".vml-item__media");
  img.complete = true; img.naturalWidth = 800; img.naturalHeight = 600; img.fire("load");

  const initialSrc = img.getAttribute("src");
  assert.equal(initialSrc, "app://local/vault/photo.png?1000");

  // First color/annotation edit (same dimensions, even same mtime).
  h.vault.emit("modify", photo);
  h.timers.flushAll();
  const rev1 = img.getAttribute("src")!;
  assert.notEqual(rev1, initialSrc);
  assert.equal(rev1, "app://local/vault/photo.png?1000&vml-rev=1000-1");
  img.fire("load");
  assert.equal(img.props["--vml-natural-width"], "800px");

  // Second edit replaces vml-rev rather than stacking query params.
  photo.stat.mtime = 1005;
  h.vault.emit("modify", photo);
  h.timers.flushAll();
  const rev2 = img.getAttribute("src")!;
  assert.equal(rev2, "app://local/vault/photo.png?1005&vml-rev=1005-2");
  assert.equal((rev2.match(/vml-rev=/g) ?? []).length, 1);
});

test("video refresh preserves #t=0.001 and explicit fragments, calls video.load(), and updates geometry on loadedmetadata", async () => {
  const clip = new FakeTFile("clips/demo.mp4", 1000);
  const poster = new FakeTFile("clips/poster.png", 1000);
  const h = await createRuntimeHarness({ "clips/demo.mp4": clip, "clips/poster.png": poster });

  const view = h.renderBlock([
    '<!-- vml {"v":2,"rows":[{"height":220}]} -->',
    "![[clips/demo.mp4]] ![[clips/poster.png]]",
    "<!-- /vml -->",
  ]);
  const [video, img] = view.root.querySelectorAll(".vml-item__media");
  assert.equal(video.getAttribute("src"), "app://local/vault/clips/demo.mp4?1000#t=0.001");

  video.readyState = 1; video.videoWidth = 1920; video.videoHeight = 1080; video.fire("loadedmetadata");
  img.complete = true; img.naturalWidth = 1000; img.naturalHeight = 1000; img.fire("load");
  view.root.events.length = 0;

  // Replace clip on disk with portrait 1080x1920 video.
  clip.stat.mtime = 3000;
  h.vault.emit("modify", clip);
  h.timers.flushAll();

  assert.equal(video.getAttribute("src"), "app://local/vault/clips/demo.mp4?3000&vml-rev=3000-1#t=0.001");
  assert.equal(video.loadCalls, 1);

  video.videoWidth = 1080;
  video.videoHeight = 1920;
  video.fire("loadedmetadata");

  const expected = rowGeometry.multiRowGeometry([9 / 16, 1], null, 220)!;
  const row = view.root.querySelector(".vml-row")!;
  const frames = view.root.querySelectorAll(".vml-media-frame");
  assert.equal(video.props["--vml-natural-width"], "1080px");
  assert.equal(row.props["--vml-group-max"], `${expected.groupMaxWidth}px`);
  assert.ok(Math.abs(Number(frames[0].props["--vml-frame-ratio"]) - 9 / 16) < 1e-9);
  assert.deepEqual(view.root.events, ["vml-layout-rendered"]);

  // Explicit user media fragment (#t=10,20) stays intact after the query string too.
  video.setAttribute("src", "app://local/vault/clips/demo.mp4?3000&vml-rev=3000-1#t=10,20");
  clip.stat.mtime = 4000;
  h.vault.emit("modify", clip);
  h.timers.flushAll();
  assert.equal(video.getAttribute("src"), "app://local/vault/clips/demo.mp4?4000&vml-rev=4000-2#t=10,20");
  assert.equal(video.loadCalls, 2);
});

test("staticExport layouts stay snapshot-isolated and are never registered or mutated on vault modify", async () => {
  const photo = new FakeTFile("pic.png", 1000);
  const clip = new FakeTFile("clip.mp4", 1000);
  const h = await createRuntimeHarness({ "pic.png": photo, "clip.mp4": clip });

  const pdfExported = h.renderBlock(
    ["<!-- vml -->", "![[pic.png]] ![[clip.mp4]]", "<!-- /vml -->"],
    { staticExport: true },
  );
  const pngExported = h.renderBlock(
    ["<!-- vml -->", "![[pic.png]] ![[clip.mp4]]", "<!-- /vml -->"],
    { staticExport: true, renderWebEmbeds: true },
  );
  assert.equal(h.mediaRefresh.trackedLiveMediaCount(), 0);

  const [pdfImg, pdfVideo] = pdfExported.root.querySelectorAll(".vml-item__media");
  const [pngImg, pngVideo] = pngExported.root.querySelectorAll(".vml-item__media");
  const snapshotImgSrc = pdfImg.getAttribute("src");
  const snapshotVideoSrc = pdfVideo.getAttribute("src");
  assert.equal(pngImg.getAttribute("src"), snapshotImgSrc);
  assert.equal(pngVideo.getAttribute("src"), snapshotVideoSrc);

  photo.stat.mtime = 9000;
  clip.stat.mtime = 9000;
  h.vault.emit("modify", photo);
  h.vault.emit("modify", clip);
  h.timers.flushAll();

  assert.equal(pdfImg.getAttribute("src"), snapshotImgSrc);
  assert.equal(pdfVideo.getAttribute("src"), snapshotVideoSrc);
  assert.equal(pdfVideo.loadCalls, 0);
  assert.equal(pngImg.getAttribute("src"), snapshotImgSrc);
  assert.equal(pngVideo.getAttribute("src"), snapshotVideoSrc);
  assert.equal(pngVideo.loadCalls, 0);
});

test("modify bursts coalesce per file path, skip non-media files, and clean up timers and registry on unload", async () => {
  const photo = new FakeTFile("chart.png", 1000);
  const other = new FakeTFile("other.webp", 1000);
  const note = new FakeTFile("note.md", 1000);
  const drawing = new FakeTFile("sketch.excalidraw.md", 1000);
  const rawExcalidraw = new FakeTFile("sketch.excalidraw", 1000);
  const pdf = new FakeTFile("paper.pdf", 1000);
  const canvas = new FakeTFile("board.canvas", 1000);
  const folder = new FakeTFolder("assets");

  const h = await createRuntimeHarness({
    "chart.png": photo,
    "other.webp": other,
    "note.md": note,
    "sketch.excalidraw.md": drawing,
    "sketch.excalidraw": rawExcalidraw,
    "paper.pdf": pdf,
    "board.canvas": canvas,
  });

  const viewA = h.renderBlock(["<!-- vml -->", "![[chart.png]]", "<!-- /vml -->"]);
  const viewB = h.renderBlock(["<!-- vml -->", "![[chart.png]]", "<!-- /vml -->"]);
  const viewDetached = h.renderBlock(["<!-- vml -->", "![[chart.png]]", "<!-- /vml -->"]);
  assert.equal(h.mediaRefresh.trackedLiveMediaCount("chart.png"), 3);

  // Non-TFile and non-image/video extensions schedule zero timers.
  for (const ignored of [note, drawing, rawExcalidraw, pdf, canvas, folder]) {
    h.vault.emit("modify", ignored);
  }
  assert.equal(h.timers.scheduled, 0);
  assert.equal(h.timers.pendingCount, 0);

  // Rapid burst of 5 modifies on chart.png collapses into 1 refresh.
  for (let tick = 1; tick <= 5; tick += 1) {
    photo.stat.mtime = 1000 + tick;
    h.vault.emit("modify", photo);
  }
  assert.equal(h.timers.pendingCount, 1);
  assert.equal(h.timers.cleared, 4);

  // Detach one element without component unload: auto-pruned on refresh.
  const [detachedImg] = viewDetached.root.querySelectorAll(".vml-item__media");
  detachedImg.isConnected = false;
  const detachedSrcBefore = detachedImg.getAttribute("src");

  h.timers.flushAll();
  assert.deepEqual(h.invalidated, ["chart.png"]);
  assert.equal(h.mediaRefresh.trackedLiveMediaCount("chart.png"), 2);
  assert.equal(detachedImg.getAttribute("src"), detachedSrcBefore);
  assert.equal(viewA.root.querySelectorAll(".vml-item__media")[0].getAttribute("src"), "app://local/vault/chart.png?1005&vml-rev=1005-1");
  assert.equal(viewB.root.querySelectorAll(".vml-item__media")[0].getAttribute("src"), "app://local/vault/chart.png?1005&vml-rev=1005-1");

  // Component unload removes both registry tracking and persistent load listener.
  const imgA = viewA.root.querySelectorAll(".vml-item__media")[0];
  assert.equal(imgA.listenerCount("load"), 1);
  viewA.component.unload();
  assert.equal(imgA.listenerCount("load"), 0);
  assert.equal(h.mediaRefresh.trackedLiveMediaCount("chart.png"), 1);

  // Schedule a pending refresh then unload plugin: pending timer cancelled & registry cleared.
  photo.stat.mtime = 2000;
  h.vault.emit("modify", photo);
  assert.equal(h.timers.pendingCount, 1);
  h.plugin.unload();
  assert.equal(h.timers.pendingCount, 0);
  assert.equal(h.mediaRefresh.trackedLiveMediaCount(), 0);

  // Post-unload modify events do nothing.
  h.vault.emit("modify", other);
  assert.equal(h.timers.pendingCount, 0);
  assert.equal(h.invalidated.length, 1);
});

test("renaming an attachment re-keys tracked entries, cancels stale timers, and keeps cleanup working", async () => {
  const photo = new FakeTFile("old.png", 1000);
  const h = await createRuntimeHarness({ "old.png": photo });
  const view = h.renderBlock(["<!-- vml -->", "![[old.png]]", "<!-- /vml -->"]);
  const [img] = view.root.querySelectorAll(".vml-item__media");
  assert.equal(h.mediaRefresh.trackedLiveMediaCount("old.png"), 1);

  // Pending modify on old.png gets cancelled when old.png is renamed to new.png.
  h.vault.emit("modify", photo);
  assert.equal(h.timers.pendingCount, 1);

  h.files.delete("old.png");
  photo.path = "new.png";
  h.files.set("new.png", photo);
  h.vault.emit("rename", photo, "old.png");

  assert.equal(h.timers.pendingCount, 0);
  assert.equal(h.mediaRefresh.trackedLiveMediaCount("old.png"), 0);
  assert.equal(h.mediaRefresh.trackedLiveMediaCount("new.png"), 1);
  assert.deepEqual(h.invalidated, ["old.png"]);

  // Subsequent edit on new.png still refreshes the still-mounted element.
  photo.stat.mtime = 2500;
  h.vault.emit("modify", photo);
  h.timers.flushAll();
  assert.equal(img.getAttribute("src"), "app://local/vault/new.png?2500&vml-rev=2500-1");

  // Component unload removes the entry from the new path cleanly.
  view.component.unload();
  assert.equal(h.mediaRefresh.trackedLiveMediaCount("new.png"), 0);
});

test("modifying an unmounted image still invalidates mediaSizes for the next render", async () => {
  const photo = new FakeTFile("offscreen.png", 1000);
  const h = await createRuntimeHarness({ "offscreen.png": photo });

  const first = h.renderBlock(["<!-- vml -->", "![[offscreen.png]]", "<!-- /vml -->"]);
  const [firstImg] = first.root.querySelectorAll(".vml-item__media");
  firstImg.complete = true; firstImg.naturalWidth = 1200; firstImg.naturalHeight = 600; firstImg.fire("load");
  first.component.unload();
  assert.equal(h.mediaRefresh.trackedLiveMediaCount("offscreen.png"), 0);

  // Edit while no note displaying offscreen.png is mounted.
  photo.stat.mtime = 5000;
  h.vault.emit("modify", photo);
  h.timers.flushAll();

  const next = h.renderBlock(["<!-- vml -->", "![[offscreen.png]]", "<!-- /vml -->"]);
  const [nextImg] = next.root.querySelectorAll(".vml-item__media");
  assert.equal(nextImg.getAttribute("src"), "app://local/vault/offscreen.png?5000&vml-rev=5000-1");
  assert.equal(nextImg.getAttribute("width"), null, "stale pre-edit width attribute must not be reused after invalidation");
  assert.equal(nextImg.getAttribute("height"), null, "stale pre-edit height attribute must not be reused after invalidation");
});

test("live Reading Callout images track vault paths, keep widths after refresh, and static applyCalloutImageWidths does not register", async () => {
  const pic = new FakeTFile("callout.png", 1000);
  const h = await createRuntimeHarness({ "callout.png": pic });

  let postProcess: (el: DomNode, ctx: unknown) => void = () => {};
  const frames: Array<() => void> = [];
  const calloutChildren: FakeComponent[] = [];
  class FakeMarkdownRenderChild extends FakeComponent {
    constructor(_el: unknown) { super(); calloutChildren.push(this); }
  }

  const calloutView = await mockedModule<{
    registerCalloutImages(plugin: unknown): void;
    applyCalloutImageWidths(app: unknown, el: unknown, path: string, sources: calloutLayout.CalloutImages[]): DomNode[];
  }>(new URL("../src/view/calloutImages.ts", import.meta.url), {
    obsidian: { MarkdownRenderChild: FakeMarkdownRenderChild },
    "@codemirror/view": {},
    "../layout/calloutImages.ts": calloutLayout,
    "../layout/mediaUrl.ts": mediaUrl,
    "../layout/writeBack.ts": {},
    "./media.ts": { resolveMedia: h.resolveMedia },
    "./mediaRefresh.ts": h.mediaRefresh,
    "./messages.ts": { t: (k: string) => k },
    "./pointer.ts": {},
    "./windows.ts": {},
  });

  calloutView.registerCalloutImages({
    app: h.app,
    registerMarkdownPostProcessor(cb: typeof postProcess) { postProcess = cb; },
  });

  const md = '> [!note]\n> <!-- vml {"v":2,"scope":"callout-image","rows":[{"width":0.5}]} -->\n> ![[callout.png]]\n> <!-- /vml -->';
  const buildCalloutDom = () => {
    const callout = new DomNode("div", "callout");
    const content = callout.createDiv({ cls: "callout-content" });
    const embed = content.createDiv({ cls: "image-embed" });
    const img = embed.createEl("img", { attr: { src: h.vault.getResourcePath(pic) } });
    (callout.win as unknown as { requestAnimationFrame: (cb: () => void) => number; cancelAnimationFrame: () => void; MutationObserver: new () => { observe(): void; disconnect(): void } }) = {
      requestAnimationFrame(cb: () => void) { frames.push(cb); return frames.length; },
      cancelAnimationFrame() {},
      MutationObserver: class { observe() {} disconnect() {} },
    };
    return { callout, embed, img };
  };

  // Static/print helper must NOT register in the live refresh registry.
  const staticDom = buildCalloutDom();
  const parsed = calloutLayout.calloutImages(md.split("\n"));
  calloutView.applyCalloutImageWidths(h.app, staticDom.callout, "note.md", parsed);
  assert.equal(staticDom.embed.props["--vml-callout-width"], "50%");
  assert.equal(h.mediaRefresh.trackedLiveMediaCount("callout.png"), 0);

  // Live Reading View callout registers and refreshes in-place while retaining its width.
  const liveDom = buildCalloutDom();
  postProcess(liveDom.callout, {
    sourcePath: "note.md",
    getSectionInfo: () => ({ text: md, lineStart: 0, lineEnd: 3 }),
    addChild() {},
  });
  frames.pop()!();
  assert.equal(liveDom.embed.props["--vml-callout-width"], "50%");
  assert.equal(h.mediaRefresh.trackedLiveMediaCount("callout.png"), 1);

  pic.stat.mtime = 2000;
  h.vault.emit("modify", pic);
  h.timers.flushAll();
  assert.equal(liveDom.img.getAttribute("src"), "app://local/vault/callout.png?2000&vml-rev=2000-1");
  assert.equal(staticDom.img.getAttribute("src"), "app://local/vault/callout.png?1000");

  // Re-running callout width binding after cache-bust still matches the image and keeps 50% width.
  const rebound = calloutView.applyCalloutImageWidths(h.app, liveDom.callout, "note.md", parsed);
  assert.equal(rebound.length, 1);
  assert.equal(liveDom.embed.props["--vml-callout-width"], "50%");

  calloutChildren[0].unload();
  assert.equal(h.mediaRefresh.trackedLiveMediaCount("callout.png"), 0);
});
