import * as editorInfo from "../src/editor/editorInfo.ts";
import * as highlightCursor from "../src/layout/cursorHighlight.ts";
import * as highlightIdentity from "../src/layout/blockIdentity.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import * as stateApi from "@codemirror/state";
import * as viewApi from "@codemirror/view";
import * as format from "../src/format/v2.ts";
import * as edits from "../src/layout/edits.ts";
import * as snapshots from "../src/layout/documentSnapshot.ts";
import * as floatOrder from "../src/layout/floatOrder.ts";
import * as changeScan from "../src/layout/changeScan.ts";
import * as projections from "../src/layout/viewProjection.ts";
import * as model from "../src/layout/model.ts";
import * as crossref from "../src/markdown/crossref.ts";
import * as paragraphBreaks from "../src/markdown/paragraphBreaks.ts";
import * as paragraphParser from "../src/markdown/paragraphParser.ts";
import * as transaction from "../src/layout/editorTransaction.ts";
import * as identity from "../src/layout/blockIdentity.ts";
import { mockedModule } from "./support/mockedModule.ts";

const media = 'Intro\n\n<!-- vml -->\n![[same.png]]\n<!-- /vml -->\n\nTail';

test("dragging a selection keeps layout geometry until release in either direction", async () => {
  const editorInfoField = stateApi.StateField.define({ create: () => ({ editor: {}, file: { path: "note.md" } }), update: value => value });
  const editorLivePreviewField = stateApi.StateField.define({ create: () => true, update: value => value });
  const live = await mockedModule<{
    livePreviewExtension(app: unknown): stateApi.Extension;
    setLayoutSelectionDrag: stateApi.StateEffectType<boolean>;
  }>(new URL("../src/view/livePreview.ts", import.meta.url), {
    obsidian: { editorInfoField, editorLivePreviewField, Component: class {} }, "@codemirror/state": stateApi, "@codemirror/view": viewApi,
    "../layout/cursorHighlight.ts": highlightCursor, "../layout/blockIdentity.ts": highlightIdentity, "../format/v2.ts": format, "../layout/edits.ts": edits,
    "../layout/documentSnapshot.ts": snapshots, "../layout/floatOrder.ts": floatOrder, "../layout/changeScan.ts": changeScan,
    "../layout/viewProjection.ts": projections, "../layout/model.ts": model, "../markdown/crossref.ts": crossref,
    "../markdown/paragraphBreaks.ts": paragraphBreaks, "../markdown/paragraphParser.ts": paragraphParser, "../editor/editorInfo.ts": editorInfo,
    "./blockDrag.ts": {}, "./crossrefView.ts": {}, "./interactions.ts": {}, "./layoutView.ts": { drawnSignature: () => "" }, "./layoutHistory.ts": { layoutHistory: () => [] },
    "./hangingIndent.ts": { nativeListHanging: () => [] }, "./messages.ts": {}, "./textEditing.ts": {}, "./wrapGuard.ts": { wrapGuard: () => [] },
    "./viewEnvironment.ts": {}, "./obsidianInternals.ts": { fileOfEditor: () => null }, "./widgetWhitespace.ts": { guardWidgetWhitespace() {} }, "./windows.ts": {},
  });
  const extensions = [editorInfoField, editorLivePreviewField, live.livePreviewExtension({})];
  const sourceVisible = (state: stateApi.EditorState): boolean => {
    let visible = false;
    for (const decorations of state.facet(viewApi.EditorView.decorations)) {
      if (typeof decorations !== "function") decorations.between(0, state.doc.length, (_from, _to, deco) => {
        const { class: className } = deco.spec as { class?: string };
        if (className?.startsWith("vml-source-line")) visible = true;
      });
    }
    return visible;
  };
  for (const [anchor, edge, head] of [[media.length, media.indexOf("\n\nTail"), 2], [2, media.indexOf("<!-- vml"), media.length]]) {
    const start = stateApi.EditorState.create({ doc: media, selection: { anchor }, extensions });
    let dragging = start.update({ effects: live.setLayoutSelectionDrag.of(true) }).state;
    dragging = dragging.update({ selection: { anchor, head: edge }, userEvent: "select.pointer" }).state;
    assert.equal(sourceVisible(dragging), false, "touching the layout boundary leaves the widget in place");
    dragging = dragging.update({ selection: { anchor, head }, userEvent: "select.pointer" }).state;
    assert.equal(sourceVisible(dragging), false, "crossing the layout leaves the widget in place");
    const released = dragging.update({ effects: live.setLayoutSelectionDrag.of(false) }).state;
    assert.equal(sourceVisible(released), true);
    assert.ok(released.selection.eq(dragging.selection), "releasing keeps the original selection");
    assert.equal(sourceVisible(start.update({ selection: { anchor, head }, userEvent: "select" }).state), true);
  }
  const opened = stateApi.EditorState.create({ doc: media, selection: { anchor: media.indexOf("same.png") }, extensions });
  const dragging = opened.update({ effects: live.setLayoutSelectionDrag.of(true) }).state;
  const outside = dragging.update({ selection: { anchor: 2 }, userEvent: "select.pointer" }).state;
  assert.equal(sourceVisible(outside), true, "a source already visible when dragging starts stays open");
  assert.equal(sourceVisible(outside.update({ effects: live.setLayoutSelectionDrag.of(false) }).state), false);
});

test("editor initialization recovers from an unavailable getter and preserves subsequent layout identity and writes", async () => {
  const file = { path: "note.md" };
  const editor = {};
  let editMode: { editor: object } | undefined;
  const info: { editor: object; file?: typeof file } = { get editor() { return editMode!.editor; } };
  const editorInfoField = stateApi.StateField.define({ create: () => info, update: value => value });
  const editorLivePreviewField = stateApi.StateField.define({ create: () => true, update: value => value });
  class MarkdownView {}
  const sourceView = Object.assign(new MarkdownView(), { file, editor, getMode: () => "source" });
  const app = { workspace: { getLeavesOfType: () => [{ view: sourceView }] } };
  const caches: projections.PaneMeasurements<number>[] = [];
  class TrackedMeasurements extends projections.PaneMeasurements<number> {
    constructor() { super(); caches.push(this); }
  }
  const obsidian = { editorInfoField, editorLivePreviewField, MarkdownView, Platform: { isMobileApp: false }, Component: class {} };
  const live = await mockedModule<{ livePreviewExtension(app: unknown): stateApi.Extension }>(new URL("../src/view/livePreview.ts", import.meta.url), {
    obsidian, "@codemirror/state": stateApi, "@codemirror/view": viewApi,
    "../layout/cursorHighlight.ts": highlightCursor, "../layout/blockIdentity.ts": highlightIdentity, "../format/v2.ts": format, "../layout/edits.ts": edits, "../layout/documentSnapshot.ts": snapshots,
    "../layout/floatOrder.ts": floatOrder, "../layout/changeScan.ts": changeScan, "../layout/viewProjection.ts": { ...projections, PaneMeasurements: TrackedMeasurements },
    "../layout/model.ts": model, "../markdown/crossref.ts": crossref, "../markdown/paragraphBreaks.ts": paragraphBreaks, "../markdown/paragraphParser.ts": paragraphParser,
    "./blockDrag.ts": {}, "./crossrefView.ts": { refContextOf: () => undefined }, "./interactions.ts": {},
    "./layoutView.ts": { drawnSignature: () => "" }, "./layoutHistory.ts": { layoutHistory: () => [] }, "./hangingIndent.ts": { nativeListHanging: () => [] }, "./messages.ts": {},
    "./textEditing.ts": {}, "./wrapGuard.ts": { wrapGuard: () => [] }, "./viewEnvironment.ts": {},
    "../editor/editorInfo.ts": editorInfo, "./obsidianInternals.ts": { fileOfEditor: (_app: unknown, buffer: object | undefined) => buffer ? sourceView.file : null }, "./widgetWhitespace.ts": { guardWidgetWhitespace() {} }, "./windows.ts": {},
  });
  for (const doc of ["", "Plain note", media]) {
    editMode = undefined;
    let opening = stateApi.EditorState.create({ doc, extensions: [editorInfoField, editorLivePreviewField, live.livePreviewExtension(app)] });
    opening = opening.update({ selection: { anchor: 0 } }).state;
    assert.equal(opening.doc.toString(), doc);
    editMode = { editor };
    opening = opening.update({ selection: { anchor: 0 } }).state;
    if (doc === media) {
      assert.equal(snapshots.snapshotForState(opening)!.origin.file, file);
      assert.equal(snapshots.snapshotForState(opening)!.origin.branch, editor);
    }
    assert.equal(opening.doc.toString(), doc);
  }
  caches.length = 0;
  let state = stateApi.EditorState.create({ doc: media, extensions: [editorInfoField, editorLivePreviewField, live.livePreviewExtension(app)] });
  const initial = snapshots.snapshotForState(state)!;
  const cache = caches[0];
  const key = cache.key(initial.blocks[0].id, 1, "720", "live");
  cache.set(key, 240);
  for (let index = 0; index < 3; index++) state = state.update({ changes: { from: state.doc.length, insert: " x" } }).state;
  const current = snapshots.snapshotForState(state)!;
  assert.equal(current.blocks[0].id, initial.blocks[0].id);
  assert.equal(current.origin.file, file);
  assert.equal(cache.environmentEpoch, 0);
  assert.equal(cache.get(key), 240);
  info.file = file;
  state = state.update({ selection: { anchor: 1 } }).state;
  delete info.file;
  state = state.update({ selection: { anchor: 0 } }).state;
  assert.equal(cache.environmentEpoch, 0);
  assert.equal(snapshots.snapshotForState(state)!.blocks[0].id, initial.blocks[0].id);

  const writer = await mockedModule<{ writeBlockEdits(app: unknown, file: object, edits: edits.BlockEdit[], options: unknown): Promise<{ ok: boolean }> }>(new URL("../src/layout/writeBack.ts", import.meta.url), {
    obsidian, "@codemirror/view": viewApi, "./edits.ts": edits, "./editorTransaction.ts": transaction,
    "./blockIdentity.ts": identity, "./documentSnapshot.ts": snapshots, "../view/canvas.ts": { canvasEditor: () => null },
  });
  let focused = 0;
  const view = { get state() { return state; }, dom: { isConnected: true },
    dispatch(spec: stateApi.TransactionSpec) { state = state.update(spec).state; }, focus() { focused++; } };
  const block = snapshots.snapshotForState(state)!.blocks[0].block;
  const edit = edits.planModelEdit(block, model.setRowHeight(model.modelFromBlock(block), 0, 300))!;
  const result = await writer.writeBlockEdits(app, file, [edit], { view });
  assert.equal(result.ok, true);
  assert.ok(state.doc.toString().includes('"height":300'));
  assert.equal(focused, 1, "desktop gestures retain keyboard undo focus");
  obsidian.Platform.isMobileApp = true;
  const mobileBlock = snapshots.snapshotForState(state)!.blocks[0].block;
  const mobileEdit = edits.planModelEdit(mobileBlock, model.setRowHeight(model.modelFromBlock(mobileBlock), 0, 320))!;
  assert.equal((await writer.writeBlockEdits(app, file, [mobileEdit], { view })).ok, true);
  assert.ok(state.doc.toString().includes('"height":320'));
  assert.equal(focused, 1, "mobile resizing keeps focus away from the unrelated note cursor");
  assert.equal(state.selection.main.from, 0);
  sourceView.editor = {};
  assert.equal((await writer.writeBlockEdits(app, file, [edit], { view })).ok, false);
});

test("a buffer without any host file retains its lineage independently of changing documents", () => {
  const buffer = {};
  const first = snapshots.editorDocumentOrigin(undefined, buffer);
  const next = snapshots.editorDocumentOrigin(undefined, buffer, first);
  assert.equal(first.file, next.file);
  assert.equal(first.branch, next.branch);
  const real = snapshots.editorDocumentOrigin({ path: "real.md" }, buffer, next);
  assert.notEqual(real.file, next.file);
});

test("a wrapped text box whose source shows still floats with its text drawn beside the source", async () => {
  const editorInfoField = stateApi.StateField.define({ create: () => ({ editor: {}, file: { path: "note.md" } }), update: value => value });
  const editorLivePreviewField = stateApi.StateField.define({ create: () => true, update: value => value });
  const loaded: string[] = [];
  class Component { load() { loaded.push("load"); } unload() { loaded.push("unload"); } }
  const drawn: Array<{ component?: unknown; refs?: unknown; model: model.LayoutModel }> = [];
  const refs = { index: { signature: "fig:a=1" }, language: "en" };
  const live = await mockedModule<{ livePreviewExtension(app: unknown): stateApi.Extension }>(new URL("../src/view/livePreview.ts", import.meta.url), {
    obsidian: { editorInfoField, editorLivePreviewField, MarkdownView: class {}, Component }, "@codemirror/state": stateApi, "@codemirror/view": viewApi,
    "../layout/cursorHighlight.ts": highlightCursor, "../layout/blockIdentity.ts": highlightIdentity, "../format/v2.ts": format, "../layout/edits.ts": edits, "../layout/documentSnapshot.ts": snapshots,
    "../layout/floatOrder.ts": floatOrder, "../layout/changeScan.ts": changeScan, "../layout/viewProjection.ts": projections,
    "../layout/model.ts": model, "../markdown/crossref.ts": crossref, "../markdown/paragraphBreaks.ts": paragraphBreaks, "../markdown/paragraphParser.ts": paragraphParser,
    "./blockDrag.ts": {}, "./crossrefView.ts": { refContextOf: () => refs }, "./interactions.ts": {},
    "./layoutView.ts": { renderLayout: (_el: unknown, options: (typeof drawn)[number]) => drawn.push(options), drawnSignature: () => "" },
    "./layoutHistory.ts": { layoutHistory: () => [] }, "./hangingIndent.ts": { nativeListHanging: () => [] }, "./messages.ts": {},
    "./textEditing.ts": {}, "./wrapGuard.ts": { wrapGuard: () => [] }, "./viewEnvironment.ts": {},
    "../editor/editorInfo.ts": editorInfo, "./obsidianInternals.ts": { fileOfEditor: () => null }, "./widgetWhitespace.ts": { guardWidgetWhitespace() {} }, "./windows.ts": {},
  }, { createSpan: () => ({ dataset: {} }) });
  const doc = '<!-- vml {"v":2,"wrap":"right"} -->\nA side note, see @fig:a.\n<!-- /vml -->\nBody text.';
  // The cursor in the box shows its source.
  const state = stateApi.EditorState.create({ doc, selection: { anchor: 40 }, extensions: [editorInfoField, editorLivePreviewField, live.livePreviewExtension({})] });
  const widgets: viewApi.WidgetType[] = [];
  for (const source of state.facet(viewApi.EditorView.decorations)) {
    const set = typeof source === "function" ? null : source;
    set?.between(0, state.doc.length, (_from, _to, decoration) => {
      const { widget } = decoration.spec as { widget?: viewApi.WidgetType };
      if (widget) widgets.push(widget);
    });
  }
  assert.equal(widgets.length, 1);
  const [widget] = widgets;
  assert.ok(widget);
  const dom = widget.toDOM({} as viewApi.EditorView);
  assert.equal(drawn.length, 1);
  const [options] = drawn;
  assert.ok(options);
  assert.ok(options.component instanceof Component, "the box's text needs a component to be drawn");
  assert.equal(options.refs, refs);
  assert.equal(options.model.text.left, "A side note, see @fig:a.");
  widget.destroy(dom);
  assert.deepEqual(loaded, ["load", "unload"]);
});

test("a note without layouts is not parsed while typing, until a layout is written into it", async () => {
  const editorInfoField = stateApi.StateField.define({ create: () => ({ editor: {}, file: { path: "note.md" } }), update: value => value });
  const editorLivePreviewField = stateApi.StateField.define({ create: () => true, update: value => value });
  const live = await mockedModule<{ livePreviewExtension(app: unknown): stateApi.Extension }>(new URL("../src/view/livePreview.ts", import.meta.url), {
    obsidian: { editorInfoField, editorLivePreviewField, MarkdownView: class {}, Component: class {} }, "@codemirror/state": stateApi, "@codemirror/view": viewApi,
    "../layout/cursorHighlight.ts": highlightCursor, "../layout/blockIdentity.ts": highlightIdentity, "../format/v2.ts": format, "../layout/edits.ts": edits, "../layout/documentSnapshot.ts": snapshots,
    "../layout/floatOrder.ts": floatOrder, "../layout/changeScan.ts": changeScan, "../layout/viewProjection.ts": projections,
    "../layout/model.ts": model, "../markdown/crossref.ts": crossref, "../markdown/paragraphBreaks.ts": paragraphBreaks, "../markdown/paragraphParser.ts": paragraphParser,
    "./blockDrag.ts": {}, "./crossrefView.ts": { refContextOf: () => undefined }, "./interactions.ts": {},
    "./layoutView.ts": { drawnSignature: () => "" }, "./layoutHistory.ts": { layoutHistory: () => [] }, "./hangingIndent.ts": { nativeListHanging: () => [] }, "./messages.ts": {},
    "./textEditing.ts": {}, "./wrapGuard.ts": { wrapGuard: () => [] }, "./viewEnvironment.ts": {},
    "../editor/editorInfo.ts": editorInfo, "./obsidianInternals.ts": { fileOfEditor: () => null }, "./widgetWhitespace.ts": { guardWidgetWhitespace() {} }, "./windows.ts": {},
  });
  let state = stateApi.EditorState.create({ doc: "Plain note\n", extensions: [editorInfoField, editorLivePreviewField, live.livePreviewExtension({})] });
  for (const letter of "more text") state = state.update({ changes: { from: state.doc.length, insert: letter } }).state;
  assert.equal(snapshots.snapshotForState(state), null);
  // Typed one letter at a time, the block is found once its opening comment is complete.
  for (const letter of "\n<!-- vml -->\n![[a.png]]\n<!-- /vml -->") state = state.update({ changes: { from: state.doc.length, insert: letter } }).state;
  assert.equal(snapshots.snapshotForState(state)?.blocks.length, 1);
});

test("the first reading of a pane's environment draws nothing again; a later change does", async () => {
  const editorInfoField = stateApi.StateField.define({ create: () => ({ editor: {}, file: { path: "note.md" } }), update: value => value });
  const editorLivePreviewField = stateApi.StateField.define({ create: () => true, update: value => value });
  const caches: projections.PaneMeasurements<number>[] = [];
  class TrackedMeasurements extends projections.PaneMeasurements<number> {
    constructor() { super(); caches.push(this); }
  }
  const live = await mockedModule<{ livePreviewExtension(app: unknown): stateApi.Extension; setEnvironment: stateApi.StateEffectType<string> }>(new URL("../src/view/livePreview.ts", import.meta.url), {
    obsidian: { editorInfoField, editorLivePreviewField, MarkdownView: class {}, Component: class {} }, "@codemirror/state": stateApi, "@codemirror/view": viewApi,
    "../layout/cursorHighlight.ts": highlightCursor, "../layout/blockIdentity.ts": highlightIdentity, "../format/v2.ts": format, "../layout/edits.ts": edits, "../layout/documentSnapshot.ts": snapshots,
    "../layout/floatOrder.ts": floatOrder, "../layout/changeScan.ts": changeScan,
    "../layout/viewProjection.ts": { ...projections, PaneMeasurements: TrackedMeasurements },
    "../layout/model.ts": model, "../markdown/crossref.ts": crossref, "../markdown/paragraphBreaks.ts": paragraphBreaks, "../markdown/paragraphParser.ts": paragraphParser,
    "./blockDrag.ts": {}, "./crossrefView.ts": { refContextOf: () => undefined }, "./interactions.ts": {},
    "./layoutView.ts": { drawnSignature: () => "" }, "./layoutHistory.ts": { layoutHistory: () => [] }, "./hangingIndent.ts": { nativeListHanging: () => [] }, "./messages.ts": {},
    "./textEditing.ts": {}, "./wrapGuard.ts": { wrapGuard: () => [], resetWrapGaps: stateApi.StateEffect.define<null>() }, "./viewEnvironment.ts": {},
    "../editor/editorInfo.ts": editorInfo, "./obsidianInternals.ts": { fileOfEditor: () => null }, "./widgetWhitespace.ts": { guardWidgetWhitespace() {} }, "./windows.ts": {},
  });
  const widgetOf = (state: stateApi.EditorState): viewApi.WidgetType => {
    const found: viewApi.WidgetType[] = [];
    for (const source of state.facet(viewApi.EditorView.decorations)) {
      if (typeof source !== "function") source.between(0, state.doc.length, (_from, _to, decoration) => {
        const { widget } = decoration.spec as { widget?: viewApi.WidgetType };
        if (widget) found.push(widget);
      });
    }
    const [widget] = found;
    assert.ok(widget && found.length === 1);
    return widget;
  };
  let state = stateApi.EditorState.create({ doc: media, extensions: [editorInfoField, editorLivePreviewField, live.livePreviewExtension({})] });
  const drawn = widgetOf(state);
  const cache = caches[0];
  assert.ok(cache);
  cache.set("measured", 240);

  state = state.update({ effects: live.setEnvironment.of("720px") }).state;
  assert.ok(widgetOf(state).eq(drawn), "the layout drawn at opening stays");
  assert.equal(cache.environmentEpoch, 0);
  assert.equal(cache.get("measured"), 240);

  state = state.update({ effects: live.setEnvironment.of("540px") }).state;
  assert.equal(widgetOf(state).eq(drawn), false, "a new width draws the layout again");
  assert.equal(cache.environmentEpoch, 1);
  assert.equal(cache.get("measured"), undefined);
});

test("host paragraph results install only in the exact buffer version; structural edits use the fallback", async () => {
  const info = { editor: {}, file: { path: "note.md" } };
  const editorInfoField = stateApi.StateField.define({ create: () => info, update: value => value });
  const editorLivePreviewField = stateApi.StateField.define({ create: () => true, update: value => value });
  const live = await mockedModule<{
    livePreviewExtension(app: unknown): stateApi.Extension;
    setParagraphSections: stateApi.StateEffectType<{ snapshot: snapshots.DocumentSnapshot; sections: paragraphBreaks.MarkdownSection[] }>;
  }>(new URL("../src/view/livePreview.ts", import.meta.url), {
    obsidian: { editorInfoField, editorLivePreviewField, Component: class {} }, "@codemirror/state": stateApi, "@codemirror/view": viewApi,
    "../layout/cursorHighlight.ts": highlightCursor, "../layout/blockIdentity.ts": highlightIdentity,
    "../format/v2.ts": format, "../layout/edits.ts": edits, "../layout/documentSnapshot.ts": snapshots,
    "../layout/floatOrder.ts": floatOrder, "../layout/changeScan.ts": changeScan, "../layout/viewProjection.ts": projections,
    "../layout/model.ts": model, "../markdown/crossref.ts": crossref, "../markdown/paragraphBreaks.ts": paragraphBreaks,
    "../markdown/paragraphParser.ts": paragraphParser,
    "./blockDrag.ts": {}, "./crossrefView.ts": {}, "./interactions.ts": {}, "./layoutView.ts": { drawnSignature: () => "" },
    "./layoutHistory.ts": { layoutHistory: () => [] }, "./hangingIndent.ts": { nativeListHanging: () => [] }, "./messages.ts": {}, "./textEditing.ts": {},
    "./wrapGuard.ts": { wrapGuard: () => [] }, "./viewEnvironment.ts": {}, "../editor/editorInfo.ts": editorInfo, "./obsidianInternals.ts": { fileOfEditor: () => null }, "./widgetWhitespace.ts": { guardWidgetWhitespace() {} }, "./windows.ts": {},
  });
  let state = stateApi.EditorState.create({ doc: media + '\n> quote\n    code one\n\n    code two',
    extensions: [editorInfoField, editorLivePreviewField, live.livePreviewExtension({})] });
  const after = (current: stateApi.EditorState): number[] => {
    const found: number[] = [];
    for (const source of current.facet(viewApi.EditorView.decorations)) {
      if (typeof source !== "function") source.between(0, current.doc.length, (from, _to, deco) => {
        if ((deco.spec as { class?: string }).class === "vml-break-after") found.push(current.doc.lineAt(from).number - 1);
      });
    }
    return found;
  };
  const original = snapshots.snapshotForState(state)!;
  const sections: paragraphBreaks.MarkdownSection[] = [
    { type: "paragraph", from: 0, to: 0 }, { type: "html", from: 2, to: 2 }, { type: "paragraph", from: 3, to: 3 },
    { type: "html", from: 4, to: 4 }, { type: "paragraph", from: 6, to: 6 }, { type: "blockquote", from: 7, to: 7 },
    { type: "code", from: 8, to: 10 },
  ];
  const result = live.setParagraphSections.of({ snapshot: original, sections });
  state = state.update({ effects: result }).state;
  assert.deepEqual(after(state), [6, 7]);
  state = state.update({ changes: { from: state.doc.line(8).from, to: state.doc.line(8).to, insert: 'ordinary paragraph' } }).state;
  assert.deepEqual(after(state), [], "a structural edit does not map old boundaries onto new text");
  state = state.update({ effects: result }).state;
  assert.deepEqual(after(state), [], "a late worker response cannot undo the edit's fallback");
  const beforeRename = snapshots.snapshotForState(state)!;
  info.file.path = "renamed.md";
  state = state.update({ selection: { anchor: 0 } }).state;
  assert.equal(snapshots.snapshotForState(state)!.blocks[0].id, beforeRename.blocks[0].id, "renaming preserves the layout instance");
  const oldBuffer = snapshots.snapshotForState(state)!;
  info.editor = {};
  state = state.update({ effects: live.setParagraphSections.of({ snapshot: oldBuffer, sections }) }).state;
  assert.notEqual(snapshots.snapshotForState(state), oldBuffer);
  assert.deepEqual(after(state), [], "the same document in a replacement buffer rejects the old callback");
});
