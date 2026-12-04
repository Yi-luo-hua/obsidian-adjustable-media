import assert from "node:assert/strict";
import { test } from "node:test";
import * as format from "../src/format/v2.ts";
import * as model from "../src/layout/model.ts";
import * as rowGeometry from "../src/layout/rowGeometry.ts";
import * as projection from "../src/layout/viewProjection.ts";
import * as columns from "../src/markdown/textColumns.ts";
import { mockedModule } from "./support/mockedModule.ts";

class Element {
  win = { Event };
  dispatchEvent(_event: Event): boolean { return true; }
  children: Element[] = [];
  classes = new Set<string>();
  props: Record<string, string> = {};
  attrs: Record<string, string> = {};
  createDiv(options: { cls?: string; attr?: Record<string, string> } = {}): Element {
    const child = new Element();
    child.addClass(...(options.cls ?? "").split(" "));
    child.attrs = options.attr ?? {};
    this.children.push(child);
    return child;
  }
  addClass(...names: string[]): void { names.forEach(name => this.classes.add(name)); }
  toggleClass(name: string, enabled: boolean): void { if (enabled) this.classes.add(name); else this.classes.delete(name); }
  setCssProps(props: Record<string, string>): void { Object.assign(this.props, props); }
  querySelectorAll(): Element[] { return []; }
}

test("all views render exact manual segments separately and wait for every column", async () => {
  const rendered: Array<{ text: string; element: Element }> = [];
  const finish: Array<() => void> = [];
  const module = await mockedModule<{ renderLayout(el: unknown, options: unknown): Element; layoutRenderState(el: Element): string }>(new URL("../src/view/layoutView.ts", import.meta.url), {
    obsidian: { MarkdownRenderer: { render: (_app: unknown, text: string, element: Element) => { rendered.push({ text, element }); return new Promise<void>(resolve => finish.push(resolve)); } } },
    "../format/v2.ts": format, "../layout/mediaUrl.ts": { canonicalMediaKey: (url: string) => url }, "../layout/model.ts": model, "../layout/rowGeometry.ts": rowGeometry, "../layout/viewProjection.ts": projection, "../markdown/textColumns.ts": columns, "./excalidraw.ts": {}, "./pdfRegion.ts": {}, "./webEmbed.ts": {},
    "./crossrefView.ts": { numbered: (text: string) => text, markCaptions() {} }, "./media.ts": {}, "./mediaControls.ts": {}, "./mediaRefresh.ts": { liveMediaUrl: (url: string) => url, trackLiveMedia: () => () => {} }, "./videoSource.ts": {}, "./messages.ts": { t: (key: string) => key },
  });
  const lines = ['<!-- vml {"v":2,"type":"text","cols":4,"gap":1} -->', 'First', '', '+++', '', 'Second ![[a.png|120]]', '<!-- /vml -->'];
  const original = lines.join("\n");
  const tasks: Promise<void>[] = [];
  const root = module.renderLayout(new Element(), { app: {}, sourcePath: "note.md", model: model.modelFromBlock(format.findV2Blocks(lines)[0]), editable: false, warning: null, component: { register() {} }, renderTasks: tasks });
  assert.deepEqual(rendered.map(item => item.text), ["First\n\n", "\nSecond ![[a.png|120]]"]);
  assert.equal(root.props["--vml-cols"], "2");
  assert.equal(root.props["--vml-gap"], "1em");
  assert.equal(rendered[1]?.element.attrs["data-source-from"], "11");
  assert.equal(tasks.length, 2);
  finish[0]();
  await Promise.resolve();
  assert.equal(module.layoutRenderState(root), "pending");
  finish[1]();
  await Promise.all(tasks);
  await Promise.resolve();
  assert.equal(module.layoutRenderState(root), "rendered");
  assert.equal(lines.join("\n"), original);
});

test("shared sizing separates the outer frame from the media share and restores both on cancel", async () => {
  const module = await mockedModule<{ applySizing(el: unknown, layout: model.LayoutModel): void }>(new URL("../src/view/layoutView.ts", import.meta.url), {
    obsidian: {}, "../format/v2.ts": format, "../layout/mediaUrl.ts": { canonicalMediaKey: (url: string) => url }, "../layout/model.ts": model, "../layout/rowGeometry.ts": rowGeometry, "../layout/viewProjection.ts": projection,
    "../markdown/textColumns.ts": columns, "./crossrefView.ts": {}, "./media.ts": {}, "./mediaControls.ts": {}, "./mediaRefresh.ts": { liveMediaUrl: (url: string) => url, trackLiveMedia: () => () => {} }, "./videoSource.ts": {}, "./messages.ts": {}, "./excalidraw.ts": {}, "./pdfRegion.ts": {}, "./webEmbed.ts": {},
  });
  const layout = model.modelFromBlock(format.findV2Blocks(['<!-- vml {"width":0.5,"align":"right"} -->', '![[a.png]]', 'Text', '<!-- /vml -->'])[0]);
  const root = new Element();
  module.applySizing(root, layout);
  assert.equal(root.props["--vml-block-width"], "");
  assert.equal(root.props["--vml-media-width"], "50%");
  assert.equal(root.classes.has("vml-layout--sized"), false);
  module.applySizing(root, model.setFrameWidth(layout, 0.6));
  assert.equal(root.props["--vml-block-width"], "60%");
  assert.equal(root.props["--vml-media-width"], "50%");
  assert.ok(root.classes.has("vml-layout--positioned"));
  assert.equal(root.props["--vml-frame-offset"], "1");
  module.applySizing(root, model.setFramePosition(model.setFrameWidth(layout, 0.6), 0.28));
  assert.equal(root.props["--vml-frame-offset"], "0.28");
  module.applySizing(root, layout);
  assert.equal(root.props["--vml-block-width"], "");
  assert.equal(root.classes.has("vml-layout--positioned"), false);
  assert.equal(root.props["--vml-frame-offset"], "");
});
