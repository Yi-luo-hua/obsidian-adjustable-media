import test from "node:test";
import assert from "node:assert/strict";

import { findV2Blocks, serializeBlock, type V2Block } from "../src/format/v2.ts";
import { applyEditsToText, planModelEdit } from "../src/layout/edits.ts";
import {
  canAddText,
  insertItem,
  metaFromModel,
  modelFromBlock,
  moveItem,
  removeItem,
  rowEmbeds,
  setAlign,
  setBlockCaption,
  setCaption,
  onlySizingDiffers,
  keepSingleSizes,
  scaleRows,
  resetSingleSize,
  setRowHeight,
  setSingleWidth,
  setWeights,
  shownCaption,
  type LayoutModel,
} from "../src/layout/model.ts";

function parse(lines: string[]): V2Block {
  const [block] = findV2Blocks(lines);
  assert.ok(block);
  return block;
}

function model(lines: string[]): LayoutModel {
  return modelFromBlock(parse(lines));
}

function names(layout: LayoutModel): string[][] {
  return layout.rows.map((row) => row.items.map((item) => item.embed.target));
}

const sample = [
  '<!-- vml {"v":2,"theme":"x","rows":[{"height":240,"widths":[1,2],"captions":[null,"B"],"future":1},{"width":0.6,"align":"left"}]} -->',
  "![[a.png]] ![[b.png]]",
  "![[c.png]]",
  "<!-- /vml -->",
];

test("model round trip keeps valid settings and unknown keys", () => {
  const block = parse(sample);

  assert.deepEqual(metaFromModel(modelFromBlock(block)), block.meta);
});

test("unset and invalid settings stay out of the written metadata", () => {
  const layout = model(['<!-- vml {"rows":[{"widths":[1],"width":0.5,"height":"tall"}]} -->', "![[a.png]] ![[b.png]]", "<!-- /vml -->"]);

  assert.deepEqual(metaFromModel(layout), { rows: [{}], extra: {} });
});

test("settings for rows that no longer exist are dropped on the next write", () => {
  const layout = model(['<!-- vml {"rows":[{"height":300},{"height":400},{"height":500}]} -->', "![[a.png]]", "<!-- /vml -->"]);

  assert.deepEqual(metaFromModel(layout).rows, [{ height: 300 }]);
});

test("moves an item within its row", () => {
  const layout = model(["<!-- vml -->", "![[a.png]] ![[b.png]] ![[c.png]]", "<!-- /vml -->"]);

  assert.deepEqual(names(moveItem(layout, { row: 0, index: 0 }, { kind: "beside", position: { row: 0, index: 2 }, side: "after" })), [["b.png", "c.png", "a.png"]]);
  assert.deepEqual(names(moveItem(layout, { row: 0, index: 2 }, { kind: "beside", position: { row: 0, index: 0 }, side: "before" })), [["c.png", "a.png", "b.png"]]);
  assert.deepEqual(names(moveItem(layout, { row: 0, index: 0 }, { kind: "beside", position: { row: 0, index: 1 }, side: "before" })), [["a.png", "b.png", "c.png"]]);
});

test("moving onto itself or into the row it already fills alone is a no-op", () => {
  const layout = model(sample);

  assert.equal(moveItem(layout, { row: 0, index: 1 }, { kind: "beside", position: { row: 0, index: 1 }, side: "after" }), layout);
  assert.equal(moveItem(layout, { row: 1, index: 0 }, { kind: "newRow", beforeRow: 1 }), layout);
  assert.equal(moveItem(layout, { row: 1, index: 0 }, { kind: "newRow", beforeRow: 2 }), layout);
  assert.equal(moveItem(layout, { row: 5, index: 0 }, { kind: "newRow", beforeRow: 0 }), layout);
});

test("moving across rows carries the caption and takes the target row's average weight", () => {
  const moved = moveItem(model(sample), { row: 1, index: 0 }, { kind: "beside", position: { row: 0, index: 0 }, side: "after" });

  assert.deepEqual(names(moved), [["a.png", "c.png", "b.png"]]);
  assert.deepEqual(metaFromModel(moved).rows[0], {
    future: 1,
    height: 240,
    widths: [1, 1.5, 2],
    captions: [null, null, "B"],
  });
});

test("moving to a new row removes the emptied row and inherits the source row height", () => {
  const moved = moveItem(model(sample), { row: 0, index: 1 }, { kind: "newRow", beforeRow: 0 });

  assert.deepEqual(names(moved), [["b.png"], ["a.png"], ["c.png"]]);
  assert.deepEqual(metaFromModel(moved).rows[0], { height: 240, captions: ["B"] });

  const lastOut = moveItem(model(sample), { row: 1, index: 0 }, { kind: "newRow", beforeRow: 0 });
  assert.deepEqual(names(lastOut), [["c.png"], ["a.png", "b.png"]]);
});

test("caption size follows the item through a move and round trip, and clears with the caption", () => {
  const position = { row: 0, index: 1 };
  const enlarged = setCaption(model(sample), position, "B", 1.5);
  assert.deepEqual(metaFromModel(enlarged).rows[0]?.captionScales, [null, 1.5]);

  const moved = moveItem(enlarged, position, { kind: "newRow", beforeRow: 0 });
  const reparsed = model(serializeBlock(metaFromModel(moved), rowEmbeds(moved)));
  assert.deepEqual(metaFromModel(reparsed).rows[0], { height: 240, captions: ["B"], captionScales: [1.5] });
  assert.equal(reparsed.rows[1]?.items[0]?.captionScale, null);

  const movedPosition = { row: 0, index: 0 };
  assert.deepEqual(metaFromModel(setCaption(reparsed, movedPosition, "New text")).rows[0]?.captionScales, [1.5]);
  assert.equal(metaFromModel(setCaption(reparsed, movedPosition, "New text", null)).rows[0]?.captionScales, undefined);
  assert.equal(metaFromModel(setCaption(reparsed, movedPosition, "")).rows[0]?.captionScales, undefined);
});

test("an automatic caption's explicit font size round trips without saving the description", () => {
  const embed = "![Typical circuit](Assets/circuit.png)";
  const position = { row: 0, index: 0 };
  const original = model(["<!-- vml -->", embed, "<!-- /vml -->"]);
  const enlarged = setCaption(original, position, " ", 1.5);
  assert.deepEqual(metaFromModel(enlarged).rows[0], { captionScales: [1.5] });

  const lines = serializeBlock(metaFromModel(enlarged), rowEmbeds(enlarged));
  assert.equal(lines[1], embed);
  const reparsed = model(lines);
  const item = reparsed.rows[0].items[0];
  assert.equal(item.captionScale, 1.5);
  assert.equal(shownCaption(item, true), "Typical circuit");
  assert.equal(shownCaption(item, false), null);
  assert.deepEqual(metaFromModel(setCaption(reparsed, position, "", null)).rows[0], {});
});

test("a layout caption saves in the opening comment independently of item captions", () => {
  const lines = [sample[0], "![[a.png]]  ![[b.png]]  ", "", ...sample.slice(2)];
  const block = parse(lines);
  const caption = { text: "**Layout** -- 50%\n{#fig:layout}", align: "left", scale: 1.5 } as const;
  const updated = setBlockCaption(modelFromBlock(block), { ...caption, text: `  ${caption.text}  ` });
  const edit = planModelEdit(block, updated);
  assert.ok(edit);
  const saved = applyEditsToText(lines.join("\r\n"), [edit]);
  assert.ok(saved.ok);
  const savedLines = saved.text.split("\r\n");
  assert.deepEqual(savedLines.slice(1), lines.slice(1));
  const restored = model(savedLines);
  assert.deepEqual(restored.caption, caption);
  assert.equal(restored.rows[0].items[1].caption, "B");

  const moved = moveItem(restored, { row: 0, index: 1 }, { kind: "newRow", beforeRow: 0 });
  assert.deepEqual(model(serializeBlock(metaFromModel(moved), rowEmbeds(moved))).caption, caption);
  assert.equal(metaFromModel(setBlockCaption(restored, { ...caption, text: " " })).extra.caption, undefined);
});

test("ordinary dragging keeps the default four-item row limit", () => {
  const layout = model(["<!-- vml -->", "![[a.png]] ![[b.png]] ![[c.png]] ![[d.png]]", "![[e.png]]", "<!-- /vml -->"]);
  const moved = moveItem(setRowHeight(layout, 0, 300), { row: 1, index: 0 }, { kind: "beside", position: { row: 0, index: 0 }, side: "before" });

  assert.deepEqual(names(moved), [["e.png", "a.png", "b.png", "c.png"], ["d.png"]]);
  assert.deepEqual(metaFromModel(moved).rows.map((row) => row.height), [300, 300]);
});

test("a wide image row survives reordering, other row edits and serialization", () => {
  const wide = Array.from({ length: 8 }, (_, i) => `![[${i}.png]]`).join(" ");
  const layout = model(["<!-- vml -->", wide, "![[a.png]]", "<!-- /vml -->"]);
  const reordered = moveItem(layout, { row: 0, index: 7 }, { kind: "beside", position: { row: 0, index: 0 }, side: "before" });
  assert.deepEqual(names(reordered)[0], ["7.png", "0.png", "1.png", "2.png", "3.png", "4.png", "5.png", "6.png"]);
  const changed = insertItem(reordered, layout.rows[0].items[0], { kind: "beside", position: { row: 1, index: 0 }, side: "after" });
  assert.deepEqual(changed.rows.map(row => row.items.length), [8, 2]);
  const restored = model(serializeBlock(metaFromModel(changed), rowEmbeds(changed)));
  assert.deepEqual(names(restored), names(changed));
  const overflow = moveItem(restored, { row: 1, index: 0 }, { kind: "beside", position: { row: 0, index: 7 }, side: "after" });
  assert.deepEqual(overflow.rows.map(row => row.items.length), [8, 1, 1]);
});

test("removing an item returns its embed and drops the emptied row", () => {
  const result = removeItem(model(sample), { row: 1, index: 0 });

  assert.equal(result?.item.embed.raw, "![[c.png]]");
  assert.deepEqual(names(result?.model ?? model(sample)), [["a.png", "b.png"]]);
  assert.equal(removeItem(model(sample), { row: 3, index: 0 }), null);
});

test("inserting an item taken from another layout", () => {
  const layout = model(sample);
  const item = model(["<!-- vml -->", "![[z.png]]", "<!-- /vml -->"]).rows[0]?.items[0];
  assert.ok(item);

  const beside = insertItem(layout, { ...item, caption: "Z" }, { kind: "beside", position: { row: 0, index: 1 }, side: "before" });
  assert.deepEqual(names(beside), [["a.png", "z.png", "b.png"], ["c.png"]]);
  assert.deepEqual(metaFromModel(beside).rows[0]?.widths, [1, 1.5, 2]);
  assert.deepEqual(metaFromModel(beside).rows[0]?.captions, [null, "Z", "B"]);

  assert.deepEqual(names(insertItem(layout, item, { kind: "newRow", beforeRow: 2 })), [["a.png", "b.png"], ["c.png"], ["z.png"]]);
  assert.equal(insertItem(layout, item, { kind: "beside", position: { row: 9, index: 0 }, side: "after" }), layout);
});

test("setters validate and clamp their input", () => {
  const layout = model(sample);

  assert.equal(metaFromModel(setRowHeight(layout, 1, 20)).rows[1]?.height, 80);
  assert.equal(metaFromModel(setRowHeight(layout, 1, 1234.4)).rows[1]?.height, 900);
  assert.equal(setRowHeight(layout, 1, Number.NaN), layout);
  assert.deepEqual(metaFromModel(setWeights(layout, 0, [3, 1])).rows[0]?.widths, [3, 1]);
  assert.equal(setWeights(layout, 0, [1]), layout);
  assert.equal(setWeights(layout, 0, [1, 0]), layout);
  assert.equal(metaFromModel(setSingleWidth(layout, 1, 3)).rows[1]?.width, 1);
  assert.equal(setSingleWidth(layout, 0, 0.5), layout);
  assert.equal(metaFromModel(setAlign(layout, 1, "right")).rows[1]?.align, "right");
  assert.equal(setAlign(layout, 0, "right"), layout);
  assert.deepEqual(metaFromModel(setCaption(layout, { row: 0, index: 0 }, "  A  ")).rows[0]?.captions, ["A", "B"]);
  assert.equal(metaFromModel(setCaption(layout, { row: 0, index: 1 }, "   ")).rows[0]?.captions, undefined);
});

test("single-row settings are dropped once the row holds several items", () => {
  const moved = moveItem(model(sample), { row: 0, index: 0 }, { kind: "beside", position: { row: 1, index: 0 }, side: "after" });

  assert.deepEqual(names(moved), [["b.png"], ["c.png", "a.png"]]);
  assert.deepEqual(metaFromModel(moved).rows[1], {});
});

test("serializing a changed model re-parses to the same model with embeds untouched", () => {
  const moved = moveItem(model(sample), { row: 1, index: 0 }, { kind: "newRow", beforeRow: 0 });
  const lines = serializeBlock(metaFromModel(moved), rowEmbeds(moved));
  const reparsed = modelFromBlock(parse(lines));

  assert.deepEqual(names(reparsed), names(moved));
  assert.deepEqual(metaFromModel(reparsed), metaFromModel(moved));
  assert.deepEqual(rowEmbeds(reparsed).flat().map((embed) => embed.raw), ["![[c.png]]", "![[a.png]]", "![[b.png]]"]);
});

test("text can be added beside media only while the layout does not wrap", () => {
  assert.equal(canAddText(modelFromBlock(parse(["<!-- vml -->", "![[a.png]]", "<!-- /vml -->"]))), true);
  assert.equal(canAddText(modelFromBlock(parse(['<!-- vml {"v":2,"wrap":"right"} -->', "![[a.png]]", "<!-- /vml -->"]))), false);
  assert.equal(canAddText(modelFromBlock(parse(['<!-- vml {"v":2,"type":"text"} -->', "Text", "<!-- /vml -->"]))), false);
});

test("with alt captions on, an item without its own caption shows its image or video description", () => {
  const layout = model([
    '<!-- vml {"v":2,"rows":[{"captions":["Own",null,null,null]},{},{}]} -->',
    "![[a.png|Alias]] ![[b.png|Board|300]] ![Typical circuit](Assets/circuit.png) ![[clip.mp4|Clip]]",
    "![[c.png|300x200]] ![circuit.png](Assets/circuit.png) ![circuit](Assets/circuit.png) ![  ](d.png)",
    "![[e.excalidraw|Sketch]] ![[f.pdf#page=1&rect=0,0,10,10|Region]] <!-- vml-pdf-row -->",
    "<!-- /vml -->",
  ]);
  const shown = (on: boolean): Array<Array<string | null>> => layout.rows.map((row) => row.items.map((item) => shownCaption(item, on)));
  assert.deepEqual(shown(true), [["Own", "Board", "Typical circuit", "Clip"], [null, null, null, null], [null, null]]);
  assert.deepEqual(shown(false), [["Own", null, null, null], [null, null, null, null], [null, null]]);
  assert.deepEqual(metaFromModel(layout).rows[1], {});
});

test("automatic captions skip remote filenames and fall back past blank manual captions", () => {
  const layout = model([
    '<!-- vml {"v":2,"rows":[{},{"captions":["","  ","Manual"]}]} -->',
    "![circuit.png](https://example.com/circuit.png?raw=1) ![circuit](https://example.com/circuit.png#view) ![circuit board.png](https://example.com/circuit%20board.png?raw=1) ![clip.mp4](https://example.com/clip.mp4#t=10)",
    "![Diagram with query](https://example.com/circuit.png?name=other.png) ![Nonempty alias](diagram.png) ![[clip.mp4|Clip]]",
    "<!-- /vml -->",
  ]);
  const shown = (on: boolean) => layout.rows.map((row) => row.items.map((item) => shownCaption(item, on)));
  assert.deepEqual(shown(true), [[null, null, null, null], ["Diagram with query", "Nonempty alias", "Manual"]]);
  assert.deepEqual(shown(false), [[null, null, null, null], [null, null, "Manual"]]);
  assert.deepEqual(metaFromModel(layout).rows[1]?.captions, ["", "  ", "Manual"]);
});

test("single-image caps survive frame narrowing and are cleared by scaling, reset or joining a row", () => {
  const lines = ['<!-- vml {"v":2,"rows":[{"maxWidthPx":300,"align":"right","captions":["A"],"future":1}]} -->', "![[a.png]]", "<!-- /vml -->"];
  const layout = model(lines);
  const row = layout.rows[0];
  const reset = resetSingleSize(layout, 0);
  assert.deepEqual(reset.rows[0], { ...row, width: null, maxWidthPx: null });
  assert.equal(resetSingleSize(reset, 0), reset);
  assert.equal(resetSingleSize(layout, 1), layout);
  assert.ok(onlySizingDiffers(layout, reset));
  assert.equal(keepSingleSizes(layout, { ...layout, width: 0.4 }, 1000).rows[0].maxWidthPx, 300);
  for (const resized of [setSingleWidth(layout, 0, 0.6), scaleRows(layout, 2, [0.3]),
    model([lines[0].replace('"maxWidthPx"', '"width":0.6,"maxWidthPx"'), ...lines.slice(1)])]) {
    assert.equal(resized.rows[0].maxWidthPx, null);
    assert.equal(metaFromModel(resized).rows[0].width, 0.6);
    assert.equal(metaFromModel(resized).rows[0].maxWidthPx, undefined);
    assert.deepEqual(resetSingleSize(resized, 0).rows[0], reset.rows[0]);
  }
  const joined = insertItem(layout, row.items[0], { kind: "beside", position: { row: 0, index: 0 }, side: "after" });
  assert.equal(resetSingleSize(joined, 0), joined);
  assert.equal(metaFromModel(joined).rows[0].maxWidthPx, undefined);
  const split = moveItem(joined, { row: 0, index: 1 }, { kind: "newRow", beforeRow: 1 });
  assert.deepEqual(metaFromModel(split).rows.map(meta => meta.maxWidthPx), [undefined, undefined]);
});
