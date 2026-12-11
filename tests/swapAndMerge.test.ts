import assert from "node:assert/strict";
import test from "node:test";

import { lineChangeEdit, planMergeWithNext } from "../src/commands/plans.ts";
import * as format from "../src/format/v2.ts";
import { findV2Blocks, hasTextColumns, readMediaEmbeds, type V2Block } from "../src/format/v2.ts";
import * as blockIdentityMod from "../src/layout/blockIdentity.ts";
import { bindBlockEdits, identifyBlock } from "../src/layout/blockIdentity.ts";
import * as editsMod from "../src/layout/edits.ts";
import {
  applyEditsToEditor,
  applyEditsToText,
  applyLineChanges,
  planAddMediaToTextBlock,
  planMergeTextAndMedia,
  planModelEdit,
  planSwapTextSides,
  type BlockEdit,
} from "../src/layout/edits.ts";
import * as floatOrderMod from "../src/layout/floatOrder.ts";
import * as geometryMod from "../src/layout/geometry.ts";
import { blockMergeDrop, swapTextTarget, textBlockDropSide, type Rect } from "../src/layout/geometry.ts";
import * as mediaUrlMod from "../src/layout/mediaUrl.ts";
import * as modelMod from "../src/layout/model.ts";
import { modelFromBlock, removeItem } from "../src/layout/model.ts";
import * as placementMod from "../src/layout/placement.ts";
import * as plainEmbedMod from "../src/layout/plainEmbed.ts";
import { takePlainEmbed } from "../src/layout/plainEmbed.ts";
import * as rowGeometryMod from "../src/layout/rowGeometry.ts";
import * as projectionsMod from "../src/layout/viewProjection.ts";
import * as textColumnsMod from "../src/markdown/textColumns.ts";
import * as pointerMod from "../src/view/pointer.ts";
import * as videoSourceMod from "../src/view/videoSource.ts";
import { MemoryEditor } from "./support/memoryEditor.ts";
import { mockedModule } from "./support/mockedModule.ts";

function nth(lines: readonly string[], index = 0): V2Block {
  const found = findV2Blocks(lines)[index];
  assert.ok(found, `expected block #${index}`);
  return found;
}

function apply(lines: readonly string[], edits: ReadonlyArray<BlockEdit | null> | null): string[] {
  assert.ok(edits);
  const planned = edits.filter((edit): edit is BlockEdit => edit !== null);
  assert.equal(planned.length, edits.length);
  const result = applyEditsToText(lines.join("\n"), planned);
  assert.ok(result.ok, `expected success, got ${JSON.stringify(result)}`);
  return result.text.split("\n");
}

function embedOf(line: string) {
  const found = readMediaEmbeds(line, 0, true)[0];
  assert.ok(found, `expected embed in ${line}`);
  return found;
}

// ---------------------------------------------------------------------------
// Part A.1: planSwapTextSides
// ---------------------------------------------------------------------------

test("planSwapTextSides swaps left-only, right-only, and both-sides verbatim while applying keepListOpen", () => {
  // Left-only -> right-only (with list ending -> gets trailing blank line before closing comment)
  const leftOnly = [
    '<!-- vml {"v":2,"width":0.45,"valign":"center"} -->',
    "## 标题",
    "",
    "- 项一",
    "- 项二",
    "![[a.png|240]] ![[b.png]]",
    "<!-- /vml -->",
  ];
  const swap1 = planSwapTextSides(nth(leftOnly));
  assert.ok(swap1);
  const after1 = apply(leftOnly, [swap1]);
  assert.deepEqual(after1, [
    '<!-- vml {"v":2,"width":0.45,"valign":"center"} -->',
    "![[a.png|240]] ![[b.png]]",
    "## 标题",
    "",
    "- 项一",
    "- 项二",
    "",
    "<!-- /vml -->",
  ]);
  const parsed1 = nth(after1);
  assert.equal(parsed1.leftText, null);
  assert.deepEqual(parsed1.rightText?.lines, ["## 标题", "", "- 项一", "- 项二"]);

  // Right-only -> left-only (drops unnecessary trailing blank line after list when moving above media)
  const swap2 = planSwapTextSides(parsed1);
  assert.ok(swap2);
  const after2 = apply(after1, [swap2]);
  assert.deepEqual(after2, leftOnly);

  // Both sides left <-> right
  const both = [
    "<!-- vml -->",
    "左段一",
    "",
    "- 左列表",
    "![[a.png]]",
    "![[b.png]]",
    "右段一",
    "右段二",
    "<!-- /vml -->",
  ];
  const swap3 = planSwapTextSides(nth(both));
  assert.ok(swap3);
  const after3 = apply(both, [swap3]);
  assert.deepEqual(after3, [
    "<!-- vml -->",
    "右段一",
    "右段二",
    "![[a.png]]",
    "![[b.png]]",
    "左段一",
    "",
    "- 左列表",
    "",
    "<!-- /vml -->",
  ]);
});

test("planSwapTextSides supports V3 Mermaid, V3 iframe, marked rows, CRLF, and 1-step editor transaction", () => {
  const mermaid = [
    '<!-- vml {"v":3,"kind":"media","rows":[{"items":1}]} -->',
    "左侧说明",
    "```mermaid",
    "flowchart LR",
    "  A --> B",
    "```",
    "<!-- /vml -->",
  ];
  const swapM = planSwapTextSides(nth(mermaid));
  assert.ok(swapM);
  const afterM = apply(mermaid, [swapM]);
  assert.deepEqual(afterM, [
    '<!-- vml {"v":3,"kind":"media","rows":[{"items":1}]} -->',
    "```mermaid",
    "flowchart LR",
    "  A --> B",
    "```",
    "左侧说明",
    "<!-- /vml -->",
  ]);

  const iframe = [
    '<!-- vml {"v":3,"kind":"media","rows":[{"items":1}]} -->',
    "左侧说明",
    '<iframe src="https://example.org/embed" height="300"></iframe>',
    "",
    "<!-- /vml -->",
  ];
  const swapI = planSwapTextSides(nth(iframe));
  assert.ok(swapI);
  const afterI = apply(iframe, [swapI]);
  assert.deepEqual(afterI, [
    '<!-- vml {"v":3,"kind":"media","rows":[{"items":1}]} -->',
    '<iframe src="https://example.org/embed" height="300"></iframe>',
    "",
    "左侧说明",
    "<!-- /vml -->",
  ]);

  // Marked remote image & PDF crop rows stay verbatim
  const marked = [
    "<!-- vml -->",
    "左栏",
    "![图](https://example.org/pic) <!-- vml-image-row -->",
    "![[doc.pdf#page=1&rect=10,20,210,120]] <!-- vml-pdf-row -->",
    "<!-- /vml -->",
  ];
  const swapMarked = planSwapTextSides(nth(marked));
  assert.ok(swapMarked);
  const afterMarked = apply(marked, [swapMarked]);
  assert.deepEqual(afterMarked, [
    "<!-- vml -->",
    "![图](https://example.org/pic) <!-- vml-image-row -->",
    "![[doc.pdf#page=1&rect=10,20,210,120]] <!-- vml-pdf-row -->",
    "左栏",
    "<!-- /vml -->",
  ]);

  // CRLF and MemoryEditor 1-transaction undo
  const crlf = marked.join("\r\n");
  const crlfEdit = planSwapTextSides(nth(crlf.split("\n")));
  assert.ok(crlfEdit);
  const crlfRes = applyEditsToText(crlf, [crlfEdit]);
  assert.ok(crlfRes.ok);
  assert.equal(crlfRes.text, afterMarked.join("\r\n"));

  const editor = new MemoryEditor(marked.join("\n"));
  assert.deepEqual(applyEditsToEditor(editor, [swapMarked]), { ok: true });
  assert.equal(editor.transactionCount, 1);
  assert.equal(editor.getValue(), afterMarked.join("\n"));
});

test("planSwapTextSides refuses read-only, media-only, text-only, and identical-sides no-op blocks", () => {
  assert.equal(planSwapTextSides(nth(["<!-- vml -->", "![[a.png]]", "<!-- /vml -->"])), null);
  assert.equal(planSwapTextSides(nth(['<!-- vml {"v":2,"type":"text"} -->', "文字", "<!-- /vml -->"])), null);
  assert.equal(planSwapTextSides(nth(['<!-- vml {"v":99} -->', "左", "![[a.png]]", "<!-- /vml -->"])), null);
  assert.equal(planSwapTextSides(nth(["<!-- vml -->", "![[a.png]]", "夹在中间", "![[b.png]]", "<!-- /vml -->"])), null);
  assert.equal(planSwapTextSides(nth(["<!-- vml -->", "相同", "![[a.png]]", "相同", "<!-- /vml -->"])), null);
});

// ---------------------------------------------------------------------------
// Part B.1: planMergeTextAndMedia
// ---------------------------------------------------------------------------

test("planMergeTextAndMedia merges text-only and media blocks on either side, respecting keep, spacing, and metadata", () => {
  // Separated by 1 blank line; keep: "media" -> text block removed cleanly with its surplus blank line.
  const doc1 = [
    "前文",
    "",
    '<!-- vml {"v":2,"type":"text","wrap":"left","skip":3,"width":0.5,"textAlign":"justify","size":0.9} -->',
    "说明文字",
    "",
    "- 列表结尾",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"width":0.6,"wrap":"right","skip":2,"align":"center","caption":{"text":"整组图注"},"rows":[{"height":260,"captions":["图 A"]}]} -->',
    "![[a.png]]",
    "<!-- /vml -->",
    "",
    "后文",
  ];
  const textB1 = nth(doc1, 0);
  const mediaB1 = nth(doc1, 1);
  const editsLeft = planMergeTextAndMedia(textB1, mediaB1, "left", "media");
  assert.ok(editsLeft);
  const outLeft = apply(doc1, editsLeft);
  assert.deepEqual(outLeft, [
    "前文",
    "",
    '<!-- vml {"v":2,"width":0.6,"textAlign":"justify","size":0.9,"caption":{"text":"整组图注"},"rows":[{"height":260,"captions":["图 A"]}]} -->',
    "说明文字",
    "",
    "- 列表结尾",
    "![[a.png]]",
    "<!-- /vml -->",
    "",
    "后文",
  ]);
  const mergedLeft = nth(outLeft);
  assert.ok(hasTextColumns(mergedLeft));
  assert.deepEqual(mergedLeft.leftText?.lines, ["说明文字", "", "- 列表结尾"]);
  assert.equal(mergedLeft.rightText, null);

  // Same blocks merged onto right side with keep: "text" -> surviving block stays where textBlock was, list gets keepListOpen!
  const editsRight = planMergeTextAndMedia(textB1, mediaB1, "right", "text");
  assert.ok(editsRight);
  const outRight = apply(doc1, editsRight);
  assert.deepEqual(outRight, [
    "前文",
    "",
    '<!-- vml {"v":2,"width":0.6,"textAlign":"justify","size":0.9,"caption":{"text":"整组图注"},"rows":[{"height":260,"captions":["图 A"]}]} -->',
    "![[a.png]]",
    "说明文字",
    "",
    "- 列表结尾",
    "",
    "<!-- /vml -->",
    "",
    "后文",
  ]);

  // Media width > MAX_WRAP_WIDTH (0.8) resets to null; media width === 0.8 stays 0.8.
  const wideMedia = [
    '<!-- vml {"v":2,"width":0.9} -->',
    "![[a.png]]",
    "<!-- /vml -->",
    "<!-- vml -->",
    "右侧",
    "<!-- /vml -->",
  ];
  const wideEdits = planMergeTextAndMedia(nth(wideMedia, 1), nth(wideMedia, 0), "right", "media");
  assert.ok(wideEdits);
  const wideOut = apply(wideMedia, wideEdits);
  assert.deepEqual(wideOut, ["<!-- vml -->", "![[a.png]]", "右侧", "<!-- /vml -->"]);

  const exactMax = [
    '<!-- vml {"v":2,"width":0.8} -->',
    "![[a.png]]",
    "<!-- /vml -->",
    "<!-- vml -->",
    "右侧",
    "<!-- /vml -->",
  ];
  const exactEdits = planMergeTextAndMedia(nth(exactMax, 1), nth(exactMax, 0), "right", "media");
  assert.ok(exactEdits);
  assert.equal(apply(exactMax, exactEdits)[0], '<!-- vml {"v":2,"width":0.8} -->');
});

test("planMergeTextAndMedia merges into empty side of a hasTextColumns block and handles 0/1 blank lines, V3, PDF++, CRLF, and blockId", () => {
  // Merging into empty left side of a media+rightText block preserves rightText, valign, frameWidth, align, and media textAlign/size.
  const hasRight = [
    '<!-- vml {"v":2,"textAlign":"center","size":1.2} -->',
    "新左栏",
    "<!-- /vml -->",
    '<!-- vml {"v":2,"frameWidth":0.85,"align":"center","valign":"bottom","textAlign":"right","wrap":"left","skip":2,"future":1} -->',
    "![[a.png]]",
    "旧右栏",
    "<!-- /vml -->",
  ];
  const edits = planMergeTextAndMedia(nth(hasRight, 0), nth(hasRight, 1), "left", "media");
  assert.ok(edits);
  const out = apply(hasRight, edits);
  assert.deepEqual(out, [
    '<!-- vml {"v":2,"frameWidth":0.85,"valign":"bottom","textAlign":"right","size":1.2,"align":"center","future":1} -->',
    "新左栏",
    "![[a.png]]",
    "旧右栏",
    "<!-- /vml -->",
  ]);
  // Occupied right side is refused.
  assert.equal(planMergeTextAndMedia(nth(hasRight, 0), nth(hasRight, 1), "right", "media"), null);

  // Unmarked PDF++-only V2 media block gains <!-- vml-pdf-row --> automatically when merged with text.
  const pdfDoc = [
    "<!-- vml -->",
    "![[paper.pdf#page=2&rect=10,20,310,220]]",
    "<!-- /vml -->",
    "",
    "<!-- vml -->",
    "图解说明",
    "<!-- /vml -->",
  ];
  const pdfEdits = planMergeTextAndMedia(nth(pdfDoc, 1), nth(pdfDoc, 0), "right", "media");
  assert.ok(pdfEdits);
  const pdfOut = apply(pdfDoc, pdfEdits);
  assert.deepEqual(pdfOut, [
    "<!-- vml -->",
    "![[paper.pdf#page=2&rect=10,20,310,220]] <!-- vml-pdf-row -->",
    "图解说明",
    "<!-- /vml -->",
    "",
  ]);
  assert.equal(nth(pdfOut).rows.length, 1);

  // V3 Mermaid + V3 iframe preserve version/kind and iframe blank-line terminator.
  const v3Doc = [
    '<!-- vml {"v":3,"kind":"media","rows":[{"items":1}]} -->',
    '<iframe src="https://example.org/page" height="240"></iframe>',
    "",
    "<!-- /vml -->",
    "",
    "<!-- vml -->",
    "右侧说明",
    "<!-- /vml -->",
  ];
  const v3Edits = planMergeTextAndMedia(nth(v3Doc, 1), nth(v3Doc, 0), "right", "media");
  assert.ok(v3Edits);
  const v3Out = apply(v3Doc, v3Edits);
  assert.equal(nth(v3Out).meta.version, 3);
  assert.equal(nth(v3Out).rows.length, 1);
  assert.deepEqual(nth(v3Out).rightText?.lines, ["右侧说明"]);

  // Top-of-note 1-blank-line separation removes surplus blank line without overlapping.
  const topDoc = [
    "<!-- vml -->",
    "文字",
    "<!-- /vml -->",
    "",
    "<!-- vml -->",
    "![[a.png]]",
    "<!-- /vml -->",
  ];
  const topEdits = planMergeTextAndMedia(nth(topDoc, 0), nth(topDoc, 1), "left", "media");
  assert.ok(topEdits);
  assert.deepEqual(apply(topDoc, topEdits), ["<!-- vml -->", "文字", "![[a.png]]", "<!-- /vml -->"]);

  // CRLF preservation & 1-step atomic MemoryEditor commit
  const crlf = topDoc.join("\r\n");
  const crlfEdits = planMergeTextAndMedia(nth(crlf.split("\n"), 0), nth(crlf.split("\n"), 1), "left", "media");
  assert.ok(crlfEdits);
  const crlfApplied = applyEditsToText(crlf, crlfEdits);
  assert.ok(crlfApplied.ok);
  assert.equal(crlfApplied.text, "<!-- vml -->\r\n文字\r\n![[a.png]]\r\n<!-- /vml -->");

  const editor = new MemoryEditor(topDoc.join("\n"));
  assert.deepEqual(applyEditsToEditor(editor, topEdits), { ok: true });
  assert.equal(editor.transactionCount, 1);
  assert.equal(editor.getValue(), "<!-- vml -->\n文字\n![[a.png]]\n<!-- /vml -->");

  // Runtime blockId binding distinguishes duplicate identical blocks accurately.
  const dupDoc = [
    "<!-- vml -->",
    "重复文字",
    "<!-- /vml -->",
    "",
    "<!-- vml -->",
    "重复文字",
    "<!-- /vml -->",
    "",
    "<!-- vml -->",
    "![[a.png]]",
    "<!-- /vml -->",
  ];
  const dupBlocks = findV2Blocks(dupDoc);
  const refs = dupBlocks.map((block, index) => {
    const id = `b${index}`;
    identifyBlock(block, id);
    return { id, block };
  });
  const dupEdits = planMergeTextAndMedia(dupBlocks[1], dupBlocks[2], "left", "media");
  assert.ok(dupEdits);
  assert.equal(dupEdits[0].blockId, "b1");
  assert.equal(dupEdits[1].blockId, "b2");
  const bound = bindBlockEdits(dupEdits, refs);
  assert.ok(bound.ok);
  const dupApplied = applyEditsToText(dupDoc.join("\n"), bound.edits);
  assert.ok(dupApplied.ok);
  assert.equal(findV2Blocks(dupApplied.text.split("\n")).length, 2);
});

test("V2 kind survives media/text merges, and colliding V3 upgrades are refused", () => {
  const legacy = [
    '<!-- vml {"v":2,"kind":"legacy"} -->', "![[a.png]]", "<!-- /vml -->", "",
    '<!-- vml {"type":"text"} -->', "Text", "<!-- /vml -->",
  ];
  const merged = planMergeTextAndMedia(nth(legacy, 1), nth(legacy), "right", "media");
  assert.equal(nth(apply(legacy, merged)).meta.extra.kind, "legacy");

  const text = ['<!-- vml {"v":2,"type":"text","kind":"legacy"} -->', "Text", "<!-- /vml -->"];
  const edit = planAddMediaToTextBlock(nth(text), embedOf("![[a.png]]"), "right");
  assert.equal(nth(apply(text, [edit])).meta.extra.kind, "legacy");
  const mermaid = format.mermaidEmbed(["```mermaid", "graph TD", "A-->B", "```"], 0, 3);
  assert.equal(planAddMediaToTextBlock(nth(text), mermaid, "right"), null);
  const v3 = '<!-- vml {"v":3,"kind":"media","rows":[{"items":1}]} -->';
  const withV3 = [...text, "", v3, "![[a.png]]", "<!-- /vml -->"];
  assert.equal(planMergeTextAndMedia(nth(withV3), nth(withV3, 1), "left", "media"), null);
});

test("planMergeTextAndMedia refuses manual +++ breaks, cols, conflicting unknown extra, non-editable, and standalone embeds", () => {
  const media = nth(["<!-- vml -->", "![[a.png]]", "<!-- /vml -->"]);

  // Manual +++ breaks (2 columns) and overflow (5 columns)
  const manual2 = nth(['<!-- vml {"v":2,"type":"text"} -->', "栏一", "+++", "栏二", "<!-- /vml -->"]);
  assert.equal(planMergeTextAndMedia(manual2, media, "left", "media"), null);
  const manual5 = nth(['<!-- vml {"v":2,"type":"text"} -->', "1", "+++", "2", "+++", "3", "+++", "4", "+++", "5", "<!-- /vml -->"]);
  assert.equal(planMergeTextAndMedia(manual5, media, "left", "media"), null);

  // Automatic multi-column cols
  const multiCol = nth(['<!-- vml {"v":2,"type":"text","cols":2} -->', "多栏文字", "<!-- /vml -->"]);
  assert.equal(planMergeTextAndMedia(multiCol, media, "left", "media"), null);

  // Conflicting unknown extra keys
  const extraText = nth(['<!-- vml {"v":2,"type":"text","future":1} -->', "文字", "<!-- /vml -->"]);
  assert.equal(planMergeTextAndMedia(extraText, media, "left", "media"), null);
  const extraMediaConflict = nth(['<!-- vml {"v":2,"future":2} -->', "![[a.png]]", "<!-- /vml -->"]);
  assert.equal(planMergeTextAndMedia(extraText, extraMediaConflict, "left", "media"), null);
  // Same unknown extra key is compatible and preserved
  const extraMediaMatch = nth(['<!-- vml {"v":2,"future":1} -->', "![[a.png]]", "<!-- /vml -->"]);
  const compatDoc = [...extraText.lines, "", ...extraMediaMatch.lines];
  const compatEdits = planMergeTextAndMedia(nth(compatDoc, 0), nth(compatDoc, 1), "left", "media");
  assert.ok(compatEdits);
  assert.match(apply(compatDoc, compatEdits)[0] ?? "", /"future":1/);

  // type:"text" with standalone image embed fails findV2Blocks round-trip and is refused
  const standaloneImg = nth(['<!-- vml {"v":2,"type":"text"} -->', "文字", "![[inline.png]]", "<!-- /vml -->"]);
  assert.equal(planMergeTextAndMedia(standaloneImg, media, "left", "media"), null);
  assert.equal(planMergeTextAndMedia(standaloneImg, media, "right", "media"), null);

  // Indented standalone embed inside type:"text" (e.g. list item) also fails round-trip and is refused
  const indentedImg = nth(['<!-- vml {"v":2,"type":"text"} -->', "- 项", "  ![[inline.png]]", "<!-- /vml -->"]);
  assert.equal(planMergeTextAndMedia(indentedImg, media, "left", "media"), null);

  // type:"text" with Mermaid fence merged into V3 media block fails round-trip and is refused
  const mermaidInText = nth(['<!-- vml {"v":2,"type":"text"} -->', "文字", "```mermaid", "graph TD", "A-->B", "```", "<!-- /vml -->"]);
  const v3Media = nth(['<!-- vml {"v":3,"kind":"media","rows":[{"items":1}]} -->', "```mermaid", "graph LR", "X-->Y", "```", "<!-- /vml -->"]);
  assert.equal(planMergeTextAndMedia(mermaidInText, v3Media, "left", "media"), null);

  // Read-only / wrong block kinds
  const readonlyMedia = nth(['<!-- vml {"v":99} -->', "![[a.png]]", "<!-- /vml -->"]);
  const plainText = nth(["<!-- vml -->", "文字", "<!-- /vml -->"]);
  assert.equal(planMergeTextAndMedia(plainText, readonlyMedia, "left", "media"), null);
  assert.equal(planMergeTextAndMedia(media, media, "left", "media"), null);
  assert.equal(planMergeTextAndMedia(plainText, plainText, "left", "media"), null);
});

// ---------------------------------------------------------------------------
// Part B.2: planAddMediaToTextBlock
// ---------------------------------------------------------------------------

test("planAddMediaToTextBlock adds single embeds on left or right, preserving text, item metadata, V3, and atomic undo", () => {
  const note = [
    "![[photo.png|300]]",
    "",
    '<!-- vml {"v":2,"type":"text","wrap":"right","width":0.4,"textAlign":"center","size":1.1,"future":7} -->',
    "正文说明",
    "- 要点",
    "<!-- /vml -->",
  ];
  const taken = takePlainEmbed(note, 0, 0);
  assert.ok(taken);
  const textBlock = nth(note);

  // Drop on left half -> media left, text right (with keepListOpen)
  const addLeft = planAddMediaToTextBlock(textBlock, taken.embed, "left", { caption: "图注", captionScale: 1.25 });
  assert.ok(addLeft);
  const editorLeft = new MemoryEditor(note.join("\n"));
  assert.deepEqual(applyEditsToEditor(editorLeft, [taken.edit, addLeft]), { ok: true });
  assert.equal(editorLeft.transactionCount, 1);
  assert.equal(editorLeft.getValue(), [
    '<!-- vml {"v":2,"textAlign":"center","size":1.1,"future":7,"rows":[{"captions":["图注"],"captionScales":[1.25]}]} -->',
    "![[photo.png|300]]",
    "正文说明",
    "- 要点",
    "",
    "<!-- /vml -->",
  ].join("\n"));

  // Drop on right half -> text left, media right
  const addRight = planAddMediaToTextBlock(textBlock, taken.embed, "right");
  assert.ok(addRight);
  const aliasSource = "![[photo.png|原厂典型应用|300]]";
  const alias = takePlainEmbed([aliasSource], 0, 0);
  assert.ok(alias);
  const sizedAlias = planAddMediaToTextBlock(textBlock, alias.embed, "right", { captionScale: 1.5 });
  assert.ok(sizedAlias);
  assert.match(sizedAlias.replacement[0], /"rows":\[\{"captionScales":\[1\.5\]\}\]/);
  assert.ok(sizedAlias.replacement.includes(aliasSource));
  assert.deepEqual(apply(note, [taken.edit, addRight]), [
    '<!-- vml {"v":2,"textAlign":"center","size":1.1,"future":7} -->',
    "正文说明",
    "- 要点",
    "![[photo.png|300]]",
    "<!-- /vml -->",
  ]);

  // Moving the last item out of a media layout into a text-only block removes the emptied media block atomically.
  const twoBlocks = [
    "<!-- vml -->",
    "![[a.png]]",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"type":"text"} -->',
    "文字",
    "<!-- /vml -->",
  ];
  const sourceBlock = nth(twoBlocks, 0);
  const targetBlock = nth(twoBlocks, 1);
  const removed = removeItem(modelFromBlock(sourceBlock), { row: 0, index: 0 });
  assert.ok(removed);
  const srcEdit = planModelEdit(sourceBlock, removed.model);
  const dstEdit = planAddMediaToTextBlock(targetBlock, removed.item.embed, "left");
  assert.ok(srcEdit && dstEdit);
  assert.deepEqual(apply(twoBlocks, [srcEdit, dstEdit]), [
    "<!-- vml -->",
    "![[a.png]]",
    "文字",
    "<!-- /vml -->",
  ]);

  // V3 Mermaid, V3 iframe, remote image marker, PDF crop marker
  const plainText = nth(['<!-- vml {"v":2,"type":"text"} -->', "文字", "<!-- /vml -->"]);
  const mermaid = format.mermaidEmbed(["```mermaid", "graph TD", "A-->B", "```"], 0, 3);
  const addMermaid = planAddMediaToTextBlock(plainText, mermaid, "left");
  assert.ok(addMermaid);
  assert.equal(nth(apply(plainText.lines, [addMermaid])).meta.version, 3);

  const iframeEmbed = format.readStandaloneWebFrame(['<iframe src="https://example.org/w" height="200"></iframe>'], 0);
  assert.ok(iframeEmbed);
  const addIframe = planAddMediaToTextBlock(plainText, iframeEmbed, "left", { height: 320 });
  assert.ok(addIframe);
  const iframeAfter = apply(plainText.lines, [addIframe]);
  assert.equal(nth(iframeAfter).meta.version, 3);
  assert.deepEqual(nth(iframeAfter).rightText?.lines, ["文字"]);

  const pdfEmbed = embedOf("![[paper.pdf#page=1&rect=0,0,100,100]]");
  const addPdf = planAddMediaToTextBlock(plainText, pdfEmbed, "right");
  assert.ok(addPdf);
  assert.deepEqual(apply(plainText.lines, [addPdf]), [
    "<!-- vml -->",
    "文字",
    "![[paper.pdf#page=1&rect=0,0,100,100]] <!-- vml-pdf-row -->",
    "<!-- /vml -->",
  ]);

  // Refusals: +++ breaks, cols, standalone embed in type:"text", non-text-only
  const embed = embedOf("![[x.png]]");
  assert.equal(planAddMediaToTextBlock(nth(['<!-- vml {"v":2,"type":"text"} -->', "a", "+++", "b", "<!-- /vml -->"]), embed, "left"), null);
  assert.equal(planAddMediaToTextBlock(nth(['<!-- vml {"v":2,"type":"text","cols":2} -->', "a", "<!-- /vml -->"]), embed, "left"), null);
  assert.equal(planAddMediaToTextBlock(nth(['<!-- vml {"v":2,"type":"text"} -->', "a", "![[inline.png]]", "<!-- /vml -->"]), embed, "left"), null);
  assert.equal(planAddMediaToTextBlock(nth(["<!-- vml -->", "![[a.png]]", "<!-- /vml -->"]), embed, "left"), null);
});

// ---------------------------------------------------------------------------
// Part B.4: planMergeWithNext extension
// ---------------------------------------------------------------------------

test("planMergeWithNext merges adjacent text-only + media-only pairs in either order with full safety checks", () => {
  // Text before media -> text on left
  const textFirst = [
    '<!-- vml {"v":2,"type":"text","size":1.1} -->',
    "左侧文字",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"width":0.5} -->',
    "![[a.png]]",
    "<!-- /vml -->",
  ];
  const change1 = planMergeWithNext(textFirst, 1);
  assert.ok(change1);
  const editor = new MemoryEditor(textFirst.join("\n"));
  assert.deepEqual(applyEditsToEditor(editor, [lineChangeEdit(textFirst, change1)]), { ok: true });
  assert.equal(editor.transactionCount, 1);
  assert.equal(editor.getValue(), [
    '<!-- vml {"v":2,"width":0.5,"size":1.1} -->',
    "左侧文字",
    "![[a.png]]",
    "<!-- /vml -->",
  ].join("\n"));

  // Media before text -> text on right (with keepListOpen for trailing list)
  const mediaFirst = [
    '<!-- vml {"v":2,"rows":[{"height":280}]} -->',
    "![[a.png]] ![[b.png]]",
    "<!-- /vml -->",
    '<!-- vml {"v":2,"type":"text","textAlign":"right"} -->',
    "- 列表一",
    "<!-- /vml -->",
  ];
  const change2 = planMergeWithNext(mediaFirst, 0);
  assert.ok(change2);
  assert.deepEqual(applyLineChanges(mediaFirst, [change2]), [
    '<!-- vml {"v":2,"textAlign":"right","rows":[{"height":280}]} -->',
    "![[a.png]] ![[b.png]]",
    "- 列表一",
    "",
    "<!-- /vml -->",
  ]);

  // Refusals: +++ columns, cols, standalone embed, conflicting extra, two text blocks, non-blank gap, hasTextColumns
  const manualCols = ['<!-- vml {"v":2,"type":"text"} -->', "a", "+++", "b", "<!-- /vml -->", "", "<!-- vml -->", "![[a.png]]", "<!-- /vml -->"];
  assert.equal(planMergeWithNext(manualCols, 0), null);

  const autoCols = ['<!-- vml {"v":2,"type":"text","cols":3} -->', "a", "<!-- /vml -->", "", "<!-- vml -->", "![[a.png]]", "<!-- /vml -->"];
  assert.equal(planMergeWithNext(autoCols, 0), null);

  const standalone = ['<!-- vml {"v":2,"type":"text"} -->', "文字", "![[in.png]]", "<!-- /vml -->", "", "<!-- vml -->", "![[a.png]]", "<!-- /vml -->"];
  assert.equal(planMergeWithNext(standalone, 0), null);

  const separated = ["<!-- vml -->", "文字", "<!-- /vml -->", "正文", "<!-- vml -->", "![[a.png]]", "<!-- /vml -->"];
  assert.equal(planMergeWithNext(separated, 0), null);

  const twoText = ["<!-- vml -->", "甲", "<!-- /vml -->", "", "<!-- vml -->", "乙", "<!-- /vml -->"];
  assert.equal(planMergeWithNext(twoText, 0), null);

  const columnsAndText = ["<!-- vml -->", "左", "![[a.png]]", "<!-- /vml -->", "", "<!-- vml -->", "右", "<!-- /vml -->"];
  assert.equal(planMergeWithNext(columnsAndText, 0), null);
});

// ---------------------------------------------------------------------------
// Geometry helpers: swapTextTarget, textBlockDropSide, blockMergeDrop
// ---------------------------------------------------------------------------

test("geometry helpers compute swapTextTarget, textBlockDropSide, and blockMergeDrop accurately", () => {
  const leftRect: Rect = { left: 0, top: 0, right: 120, bottom: 100 };
  const rightRect: Rect = { left: 280, top: 0, right: 400, bottom: 100 };
  assert.equal(swapTextTarget(60, 50, [{ side: "left", rect: leftRect }, { side: "right", rect: rightRect }]), "left");
  assert.equal(swapTextTarget(320, 50, [{ side: "left", rect: leftRect }, { side: "right", rect: rightRect }]), "right");
  assert.equal(swapTextTarget(200, 50, [{ side: "left", rect: leftRect }, { side: "right", rect: rightRect }]), null);

  const box: Rect = { left: 100, top: 50, right: 300, bottom: 150 };
  assert.equal(textBlockDropSide(150, 100, box), "left");
  assert.equal(textBlockDropSide(250, 100, box), "right");
  assert.equal(textBlockDropSide(50, 100, box), null);

  const textOnly = modelFromBlock(nth(['<!-- vml {"v":2,"type":"text"} -->', "文字", "<!-- /vml -->"]));
  const mediaOnly = modelFromBlock(nth(["<!-- vml -->", "![[a.png]]", "<!-- /vml -->"]));
  const mediaWithRight = modelFromBlock(nth(["<!-- vml -->", "![[a.png]]", "右", "<!-- /vml -->"]));
  const mediaWithBoth = modelFromBlock(nth(["<!-- vml -->", "左", "![[a.png]]", "右", "<!-- /vml -->"]));

  // Text-only over media-only
  assert.deepEqual(blockMergeDrop(150, 100, box, textOnly, mediaOnly), { hoverSide: "left", textSide: "left", keep: "media" });
  assert.deepEqual(blockMergeDrop(250, 100, box, textOnly, mediaOnly), { hoverSide: "right", textSide: "right", keep: "media" });
  // Text-only over media+rightText: left empty succeeds, right occupied returns null
  assert.deepEqual(blockMergeDrop(150, 100, box, textOnly, mediaWithRight), { hoverSide: "left", textSide: "left", keep: "media" });
  assert.equal(blockMergeDrop(250, 100, box, textOnly, mediaWithRight), null);
  assert.equal(blockMergeDrop(150, 100, box, textOnly, mediaWithBoth), null);
  // Media-only over text-only: pointer side is where media lands, text goes on opposite side, target text stays in place
  assert.deepEqual(blockMergeDrop(150, 100, box, mediaOnly, textOnly), { hoverSide: "left", textSide: "right", keep: "text" });
  assert.deepEqual(blockMergeDrop(250, 100, box, mediaOnly, textOnly), { hoverSide: "right", textSide: "left", keep: "text" });
  // Incompatible pairs return null
  assert.equal(blockMergeDrop(150, 100, box, mediaWithRight, textOnly), null);
  assert.equal(blockMergeDrop(150, 100, box, textOnly, textOnly), null);
  assert.equal(blockMergeDrop(150, 100, box, mediaOnly, mediaOnly), null);
});

// ---------------------------------------------------------------------------
// View adapter tests (interactions.ts, plainDrag.ts, blockDrag.ts)
// ---------------------------------------------------------------------------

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
  hitTarget: MockElement | null = null;
  defaultView: {
    getComputedStyle(el: MockElement): { paddingLeft: string; paddingRight: string };
    requestAnimationFrame(fn: () => void): number;
    cancelAnimationFrame(id: number): void;
  };
  constructor() {
    this.body = new MockElement(this, "body");
    this.defaultView = {
      getComputedStyle: (el: MockElement) => ({ paddingLeft: `${el.paddingLeft}px`, paddingRight: `${el.paddingRight}px` }),
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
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
  elementFromPoint(): MockElement | null {
    return this.hitTarget;
  }
  querySelectorAll(selector: string): MockElement[] {
    return this.body.querySelectorAll(selector);
  }
}

class MockElement {
  ownerDocument: MockDocument;
  tagName: string;
  classes: Set<string>;
  props: Record<string, string> = {};
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  children: MockElement[] = [];
  parentElement: MockElement | null = null;
  listeners = new Map<string, Array<(event: unknown) => void>>();
  tabIndex = -1;
  clientWidth = 0;
  paddingLeft = 0;
  paddingRight = 0;
  textContent = "";
  isConnected = true;
  rect: RectStub = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  win = { Event, setTimeout, clearTimeout };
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
  getBoundingClientRect(): RectStub { return this.rect; }
  createDiv(options?: { cls?: string; attr?: Record<string, string>; text?: string }): MockElement { return this.appendTag("div", options); }
  createEl(tag: string, options?: { cls?: string; attr?: Record<string, string>; text?: string }): MockElement { return this.appendTag(tag, options); }
  createSvg(tag: string, options?: { cls?: string; attr?: Record<string, string> }): MockElement { return this.createEl(tag, options); }
  appendTag(tag: string, options?: { cls?: string; attr?: Record<string, string>; text?: string }): MockElement {
    const child = new MockElement(this.ownerDocument, tag, options?.cls);
    child.parentElement = this;
    if (options?.text) child.textContent = options.text;
    for (const [key, value] of Object.entries(options?.attr ?? {})) {
      child.attrs[key] = value;
      if (key.startsWith("data-")) child.dataset[key.slice(5)] = value;
    }
    this.children.push(child);
    return child;
  }
  setText(text: string): void { this.textContent = text; }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
    if (name.startsWith("data-")) this.dataset[name.slice(5)] = value;
  }
  removeAttribute(name: string): void {
    delete this.attrs[name];
    if (name.startsWith("data-")) delete this.dataset[name.slice(5)];
  }
  getAttribute(name: string): string | null { return this.attrs[name] ?? null; }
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
  focus(): void {}
  remove(): void {
    this.isConnected = false;
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }
  toggleClass(cls: string, on: boolean): void {
    if (on) this.classes.add(cls);
    else this.classes.delete(cls);
  }
  addClass(...cls: string[]): void { cls.forEach((name) => this.classes.add(name)); }
  hasClass(cls: string): boolean { return this.classes.has(cls); }
  removeClass(...cls: string[]): void { cls.forEach((name) => this.classes.delete(name)); }
  setCssProps(props: Record<string, string>): void { Object.assign(this.props, props); }
  closest(selector: string): MockElement | null {
    if (matchesSimple(this, selector)) return this;
    for (let node = this.parentElement; node; node = node.parentElement) {
      if (matchesSimple(node, selector)) return node;
    }
    return null;
  }
  descendants(): MockElement[] {
    return this.children.flatMap((child) => [child, ...child.descendants()]);
  }
  querySelectorAll(selector: string): MockElement[] {
    const parts = selector.split(",").map((part) => part.trim()).filter(Boolean);
    const seen = new Set<MockElement>();
    const out: MockElement[] = [];
    for (const part of parts) {
      for (const el of matchSelector(this, part)) {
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
  const attrMatch = /^([^[]*)\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector);
  if (attrMatch) {
    const base = attrMatch[1] ?? "";
    const attrName = attrMatch[2] ?? "";
    const attrVal = attrMatch[3];
    if (base && !matchesSimple(el, base)) return false;
    return attrVal === undefined ? attrName in el.attrs : el.attrs[attrName] === attrVal;
  }
  if (!selector.startsWith(".")) return false;
  return selector.slice(1).split(".").every((cls) => el.classes.has(cls));
}

function matchSelector(scope: MockElement, selector: string): MockElement[] {
  if (selector.includes(">")) {
    const tokens = selector.split(">").map((token) => token.trim());
    let current: MockElement[] = tokens[0] === ":scope" ? [scope] : scope.descendants().filter((el) => matchesSimple(el, tokens[0] ?? ""));
    for (let i = 1; i < tokens.length; i += 1) {
      const token = tokens[i] ?? "";
      current = current.flatMap((parent) => parent.children.filter((child) => matchesSimple(child, token)));
    }
    return current;
  }
  return scope.descendants().filter((el) => matchesSimple(el, selector));
}

function pointerEvent(clientX: number, clientY: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    button: 0,
    buttons: 1,
    pointerId: 1,
    pointerType: "mouse",
    clientX,
    clientY,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
    ...extra,
  };
}

class FakeFile {}

interface RecordedMenuItem {
  title: string;
  icon: string;
  section: string;
  click: (() => void) | null;
}

class MockMenu {
  static opened: MockMenu[] = [];
  items: RecordedMenuItem[] = [];
  addItem(fn: (entry: {
    setTitle(t: string): unknown;
    setIcon(i: string): unknown;
    setSection(s: string): unknown;
    setChecked(c: boolean): unknown;
    onClick(cb: () => void): unknown;
  }) => void): this {
    const item: RecordedMenuItem = { title: "", icon: "", section: "", click: null };
    const entry = {
      setTitle(title: string) { item.title = title; return entry; },
      setIcon(icon: string) { item.icon = icon; return entry; },
      setSection(section: string) { item.section = section; return entry; },
      setChecked() { return entry; },
      onClick(cb: () => void) { item.click = cb; return entry; },
    };
    fn(entry);
    this.items.push(item);
    return this;
  }
  showAtMouseEvent(): this { MockMenu.opened.push(this); return this; }
  showAtPosition(): this { MockMenu.opened.push(this); return this; }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

async function createViewHarness() {
  const notices: string[] = [];
  const commits: BlockEdit[][] = [];
  MockMenu.opened = [];

  const layoutView = await mockedModule<{
    renderLayout(container: unknown, opts: unknown): MockElement;
    applySizing(root: unknown, layout: modelMod.LayoutModel): void;
  }>(new URL("../src/view/layoutView.ts", import.meta.url), {
    obsidian: { MarkdownRenderer: { render: () => Promise.resolve() } },
    "../format/v2.ts": format,
    "../layout/mediaUrl.ts": mediaUrlMod,
    "../layout/model.ts": modelMod,
    "../layout/rowGeometry.ts": rowGeometryMod,
    "../layout/viewProjection.ts": projectionsMod,
    "../markdown/textColumns.ts": textColumnsMod,
    "./crossrefView.ts": { numbered: (text: string) => text, markCaptions() {} },
    "./media.ts": { resolveMedia: (_app: unknown, embed: format.V2Embed) => ({ url: `app://vault/${embed.target}`, file: null }) },
    "./mediaControls.ts": { isolateMediaControls() {} },
    "./mediaRefresh.ts": { liveMediaUrl: (url: string) => url, trackLiveMedia: () => () => {} },
    "./videoSource.ts": videoSourceMod,
    "./messages.ts": { t: (key: string) => key },
    "./excalidraw.ts": {},
    "./pdfRegion.ts": {},
    "./webEmbed.ts": { renderWebFrame() {}, renderWebLink() {} },
  });

  const interactions = await mockedModule<{
    attachInteractions(root: unknown, context: unknown): void;
    findDrop(doc: unknown, sourcePath: string, leaf: unknown, x: number, y: number, sourceRoot?: unknown): unknown;
    showDropIndicator(drop: unknown): void;
    clearDropIndicators(doc: unknown): void;
    layoutContextOf(root: unknown): unknown;
    commitEdits(app: unknown, path: string, edits: Array<BlockEdit | null>): Promise<boolean>;
    DRAG_THRESHOLD: number;
    swallowNextClick(doc: unknown): void;
  }>(new URL("../src/view/interactions.ts", import.meta.url), {
    obsidian: {
      Menu: MockMenu,
      Notice: class { constructor(msg: string) { notices.push(msg); } },
      TFile: FakeFile,
      setIcon() {},
    },
    "../format/v2.ts": format,
    "../layout/edits.ts": editsMod,
    "../layout/geometry.ts": geometryMod,
    "../layout/rowGeometry.ts": rowGeometryMod,
    "../layout/model.ts": modelMod,
    "../layout/writeBack.ts": {
      writeBlockEdits: async (_app: unknown, _file: unknown, planned: BlockEdit[]) => {
        commits.push(planned);
        return { ok: true };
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
    "./pointer.ts": pointerMod,
    "./textLayoutModal.ts": { TextLayoutModal: class {} },
    "../markdown/textColumns.ts": textColumnsMod,
    "./windows.ts": { eventElement: (e: { target?: unknown }) => e.target ?? null },
    "./menuToggle.ts": { menuToggle: () => (fn: () => void) => fn() },
  }, {
    window: { setTimeout },
    getComputedStyle: (el: MockElement) => ({ paddingLeft: `${el.paddingLeft}px`, paddingRight: `${el.paddingRight}px` }),
  });

  const plainDrag = await mockedModule<{
    startPlainDrag(
      app: unknown,
      view: unknown,
      media: unknown,
      sourcePath: string,
      initial: plainEmbedMod.TakenEmbed,
      start: unknown,
      onFinish: () => void,
      options?: { retake?: () => plainEmbedMod.TakenEmbed | null },
    ): () => void;
  }>(new URL("../src/view/plainDrag.ts", import.meta.url), {
    obsidian: {
      Notice: class { constructor(msg: string) { notices.push(msg); } },
      editorInfoField: {},
      setIcon() {},
    },
    "@codemirror/view": { EditorView: class {}, ViewPlugin: { define: (fn: unknown) => fn } },
    "../layout/edits.ts": editsMod,
    "../layout/model.ts": modelMod,
    "../layout/plainEmbed.ts": plainEmbedMod,
    "./dragGhost.ts": { createDragGhost: () => ({ move() {}, hide() {}, remove() {} }) },
    "./interactions.ts": interactions,
    "./obsidianInternals.ts": { fileOfEditor: () => null },
    "./messages.ts": { t: (key: string) => key },
    "./pointer.ts": pointerMod,
    "./windows.ts": { eventElement: (e: { target?: unknown }) => e.target ?? null },
  }, { window: { setTimeout } });

  const editorViews = new WeakMap<MockElement, unknown>();
  const blockDrag = await mockedModule<{
    setUpBlockMove(root: unknown, context: unknown): void;
  }>(new URL("../src/view/blockDrag.ts", import.meta.url), {
    obsidian: {
      Notice: class { constructor(msg: string) { notices.push(msg); } },
      setIcon() {},
    },
    "@codemirror/view": {
      EditorView: { findFromDOM: (el: MockElement) => editorViews.get(el) ?? null },
    },
    "../format/v2.ts": format,
    "../layout/blockIdentity.ts": blockIdentityMod,
    "../layout/edits.ts": editsMod,
    "../layout/geometry.ts": geometryMod,
    "../layout/floatOrder.ts": floatOrderMod,
    "../layout/model.ts": modelMod,
    "../layout/placement.ts": placementMod,
    "./dragGhost.ts": { createDragGhost: () => ({ move() {}, hide() {}, remove() {} }) },
    "./interactions.ts": interactions,
    "./layoutView.ts": layoutView,
    "./messages.ts": { t: (key: string) => key },
    "./pointer.ts": pointerMod,
  }, { window: { setTimeout } });

  return { notices, commits, layoutView, interactions, plainDrag, blockDrag, editorViews };
}

test("interactions view: menu swap action, internal drag-to-swap over text column, and drag item into text-only block", async () => {
  const { notices, commits, layoutView, interactions } = await createViewHarness();
  const doc = new MockDocument();
  const leaf = doc.body.createDiv({ cls: "workspace-leaf" });
  const app = { vault: { getAbstractFileByPath: () => new FakeFile() } };

  const noteLines = [
    '<!-- vml {"v":2,"width":0.4} -->',
    "左侧文字",
    "![[a.png]]",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"type":"text"} -->',
    "纯文字块",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"type":"text"} -->',
    "栏一",
    "+++",
    "栏二",
    "<!-- /vml -->",
  ];
  const blocks = findV2Blocks(noteLines);
  const mountBlock = (block: V2Block) => {
    const widget = leaf.createDiv({ cls: "vml-live-preview" });
    const model = modelFromBlock(block);
    const root = layoutView.renderLayout(widget, { app: {}, sourcePath: "note.md", model, editable: true, warning: null });
    const context = { app, sourcePath: "note.md", block, model };
    interactions.attachInteractions(root, context);
    return { root, context };
  };

  const colBlock = mountBlock(blocks[0]);
  const textBlock = mountBlock(blocks[1]);
  const manualBlock = mountBlock(blocks[2]);

  // 1. Item context menu & side-text layout menu both expose swapTextMedia (arrow-left-right) and commit swap.
  const itemEl = colBlock.root.querySelector(".vml-item")!;
  itemEl.dispatch("contextmenu", pointerEvent(260, 40, { target: itemEl }));
  const itemMenu = MockMenu.opened.at(-1)!;
  const swapItem = itemMenu.items.find((entry) => entry.title === "swapTextMedia");
  assert.ok(swapItem);
  assert.equal(swapItem.icon, "arrow-left-right");
  swapItem.click!();
  await flushMicrotasks();
  assert.equal(commits.length, 1);
  assert.deepEqual(commits[0][0].replacement, ['<!-- vml {"v":2,"width":0.4} -->', "![[a.png]]", "左侧文字", "<!-- /vml -->"]);

  const textColEl = colBlock.root.querySelector(".vml-layout__text")!;
  colBlock.root.dispatch("contextmenu", pointerEvent(60, 40, { target: textColEl }));
  const sideMenu = MockMenu.opened.at(-1)!;
  assert.ok(sideMenu.items.some((entry) => entry.title === "swapTextMedia" && entry.icon === "arrow-left-right"));

  // 2. Internal drag-to-swap: dragging the single media item (even with sideways free space!) onto .vml-layout__text swaps sides.
  const rowEl = colBlock.root.querySelector(".vml-row")!;
  textColEl.setRect(200, 100, 0, 0);
  rowEl.setRect(200, 100, 220, 0);
  itemEl.setRect(120, 100, 260, 0);
  colBlock.root.setRect(420, 100, 0, 0);

  doc.hitTarget = textColEl;
  itemEl.dispatch("pointerdown", pointerEvent(280, 50, { target: itemEl }));
  doc.dispatch("pointermove", pointerEvent(80, 50));
  assert.equal(textColEl.hasClass("vml-drop-swap"), true);
  assert.equal(textColEl.getAttribute("data-vml-drop-label"), "swapTextMedia");
  doc.dispatch("pointerup", pointerEvent(80, 50));
  await flushMicrotasks();
  assert.equal(commits.length, 2);
  assert.equal(textColEl.hasClass("vml-drop-swap"), false);
  assert.equal(textColEl.getAttribute("data-vml-drop-label"), null);

  // 2b. Short top-aligned text column beside a tall image still accepts horizontal swap across lower half of root.
  textColEl.setRect(200, 30, 0, 0);
  rowEl.setRect(200, 200, 220, 0);
  itemEl.setRect(120, 200, 260, 0);
  colBlock.root.setRect(420, 200, 0, 0);
  doc.hitTarget = colBlock.root;
  itemEl.dispatch("pointerdown", pointerEvent(280, 160, { target: itemEl }));
  doc.dispatch("pointermove", pointerEvent(80, 160));
  assert.equal(textColEl.hasClass("vml-drop-swap"), true);
  doc.dispatch("pointerup", pointerEvent(80, 160));
  await flushMicrotasks();
  assert.equal(commits.length, 3);

  // 3. Dragging item from colBlock onto left half of textBlock merges atomically.
  textBlock.root.setRect(400, 100, 0, 240);
  doc.hitTarget = textBlock.root;
  itemEl.dispatch("pointerdown", pointerEvent(280, 50, { target: itemEl }));
  doc.dispatch("pointermove", pointerEvent(100, 290));
  assert.equal(textBlock.root.hasClass("vml-drop-merge-left"), true);
  assert.equal(textBlock.root.getAttribute("data-vml-drop-label"), "mergeLeft");
  doc.dispatch("pointerup", pointerEvent(100, 290));
  await flushMicrotasks();
  assert.equal(commits.length, 4);
  assert.equal(commits[3].length, 2);
  assert.deepEqual(commits[3][1].replacement, ["<!-- vml -->", "![[a.png]]", "纯文字块", "<!-- /vml -->"]);

  // 4. Dragging item onto a +++ manual-column text block refuses with cannotMergeTextMedia and writes nothing.
  manualBlock.root.setRect(400, 100, 0, 380);
  doc.hitTarget = manualBlock.root;
  itemEl.dispatch("pointerdown", pointerEvent(280, 50, { target: itemEl }));
  doc.dispatch("pointermove", pointerEvent(300, 430));
  assert.equal(manualBlock.root.hasClass("vml-drop-merge-right"), true);
  doc.dispatch("pointerup", pointerEvent(300, 430));
  await flushMicrotasks();
  assert.equal(commits.length, 4);
  assert.equal(notices.at(-1), "cannotMergeTextMedia");
});

test("plainDrag view: dropping plain image onto text-only block commits atomically and refuses +++ with notice", async () => {
  const { notices, commits, layoutView, interactions, plainDrag } = await createViewHarness();
  const doc = new MockDocument();
  const leaf = doc.body.createDiv({ cls: "workspace-leaf" });
  const app = { vault: { getAbstractFileByPath: () => new FakeFile() } };
  const lines = [
    "![[plain.png]]",
    "",
    '<!-- vml {"v":2,"type":"text"} -->',
    "说明",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"type":"text"} -->',
    "左",
    "+++",
    "右",
    "<!-- /vml -->",
  ];
  const [textBlock, manualBlock] = findV2Blocks(lines);
  assert.ok(textBlock && manualBlock);

  const mount = (block: V2Block) => {
    const widget = leaf.createDiv({ cls: "vml-live-preview" });
    const model = modelFromBlock(block);
    const root = layoutView.renderLayout(widget, { app: {}, sourcePath: "note.md", model, editable: true, warning: null });
    interactions.attachInteractions(root, { app, sourcePath: "note.md", block, model });
    return root;
  };
  const textRoot = mount(textBlock);
  textRoot.setRect(400, 100, 0, 100);
  const manualRoot = mount(manualBlock);
  manualRoot.setRect(400, 100, 0, 250);

  const media = leaf.createDiv({ cls: "plain-img" });
  const taken = takePlainEmbed(lines, 0, 0)!;
  assert.ok(taken);

  // Drop plain image onto right half of textBlock -> text left, image right
  doc.hitTarget = textRoot;
  plainDrag.startPlainDrag(app, {}, media, "note.md", taken, pointerEvent(20, 20), () => {}, { retake: () => taken });
  doc.dispatch("pointermove", pointerEvent(300, 150));
  assert.equal(textRoot.hasClass("vml-drop-merge-right"), true);
  doc.dispatch("pointerup", pointerEvent(300, 150));
  await flushMicrotasks();
  assert.equal(commits.length, 1);
  assert.equal(commits[0].length, 2);
  assert.deepEqual(commits[0][1].replacement, ["<!-- vml -->", "说明", "![[plain.png]]", "<!-- /vml -->"]);

  // Drop onto +++ manual text block -> notice, zero writes
  doc.hitTarget = manualRoot;
  plainDrag.startPlainDrag(app, {}, media, "note.md", taken, pointerEvent(20, 20), () => {}, { retake: () => taken });
  doc.dispatch("pointermove", pointerEvent(100, 300));
  doc.dispatch("pointerup", pointerEvent(100, 300));
  await flushMicrotasks();
  assert.equal(commits.length, 1);
  assert.equal(notices.at(-1), "cannotMergeTextMedia");
});

test("blockDrag view: moveHere label, same-place suppression, diagonal horizontal-to-vertical escape, and whole-block merge", async () => {
  const { notices, commits, layoutView, interactions, blockDrag, editorViews } = await createViewHarness();
  const doc = new MockDocument();
  const leaf = doc.body.createDiv({ cls: "workspace-leaf" });
  const editorEl = leaf.createDiv({ cls: "cm-editor" });
  const contentDOM = editorEl.createDiv({ cls: "cm-content" });
  contentDOM.setRect(600, 1000, 0, 0);
  const scrollDOM = editorEl.createDiv({ cls: "cm-scroller" });
  scrollDOM.setRect(600, 1000, 0, 0);
  const app = { vault: { getAbstractFileByPath: () => new FakeFile() } };

  const noteLines = [
    "上段", // 0
    "", // 1
    '<!-- vml {"v":2,"frameWidth":0.5,"width":0.4} -->', // 2
    "左栏", // 3
    "![[col.png]]", // 4
    "<!-- /vml -->", // 5
    "", // 6
    "中段", // 7
    "", // 8
    '<!-- vml {"v":2,"type":"text"} -->', // 9
    "纯文字", // 10
    "<!-- /vml -->", // 11
    "", // 12
    "<!-- vml -->", // 13
    "![[pic.png]]", // 14
    "<!-- /vml -->", // 15
    "", // 16
    '<!-- vml {"v":2,"type":"text"} -->', // 17
    "栏A", // 18
    "+++", // 19
    "栏B", // 20
    "<!-- /vml -->", // 21
  ];
  const noteText = noteLines.join("\n");
  const lineStarts: number[] = [];
  let cursor = 0;
  for (const line of noteLines) {
    lineStarts.push(cursor);
    cursor += line.length + 1;
  }
  const fakeView = {
    dom: editorEl,
    contentDOM,
    scrollDOM,
    documentTop: 0,
    defaultLineHeight: 20,
    posAtDOM: () => 0,
    state: {
      doc: {
        lines: noteLines.length,
        length: noteText.length,
        toString: () => noteText,
        line: (n: number) => ({ number: n, from: lineStarts[n - 1] ?? noteText.length }),
        lineAt: (pos: number) => {
          let lineIdx = 0;
          for (let i = 0; i < lineStarts.length; i += 1) {
            if ((lineStarts[i] ?? 0) <= pos) lineIdx = i;
          }
          return { number: lineIdx + 1, from: lineStarts[lineIdx] ?? 0 };
        },
      },
    },
    lineBlockAt: (pos: number) => {
      let lineIdx = 0;
      for (let i = 0; i < lineStarts.length; i += 1) {
        if ((lineStarts[i] ?? 0) <= pos) lineIdx = i;
      }
      const top = lineIdx * 20;
      return { top, bottom: top + 20 };
    },
  };
  editorViews.set(editorEl, fakeView);

  const blocks = findV2Blocks(noteLines);
  const mount = (block: V2Block, width: number, top: number) => {
    const widget = contentDOM.createDiv({ cls: "vml-live-preview" });
    widget.setRect(600, 100, 0, top);
    const model = modelFromBlock(block);
    const root = layoutView.renderLayout(widget, { app: {}, sourcePath: "note.md", model, editable: true, warning: null });
    root.setRect(width, 100, 0, top);
    const context = { app, sourcePath: "note.md", block, model, position: () => lineStarts[block.openLine] ?? 0 };
    interactions.attachInteractions(root, context);
    blockDrag.setUpBlockMove(root, context);
    return { root, context, moveHandle: root.querySelector(".vml-frame__move")! };
  };

  const colWidget = mount(blocks[0], 300, 40);
  const textWidget = mount(blocks[1], 600, 180);
  const mediaWidget = mount(blocks[2], 600, 260);
  const manualWidget = mount(blocks[3], 600, 340);

  // 1. hasTextColumns block: in-place gap hides drop indicator and writes nothing; another gap shows moveHere (not wrapNone).
  doc.hitTarget = contentDOM;
  colWidget.moveHandle.dispatch("pointerdown", pointerEvent(150, 40));
  doc.dispatch("pointermove", pointerEvent(150, 50)); // near line 2 (same place)
  let dropEl = doc.body.querySelector(".vml-block-drop")!;
  assert.equal(dropEl.hasClass("is-hidden"), true, "same-place no-op gap must hide indicator");
  doc.dispatch("pointermove", pointerEvent(150, 140)); // near line 7 (right after block -> also same place!)
  assert.equal(dropEl.hasClass("is-hidden"), true, "gap immediately after block is also same place");
  doc.dispatch("pointerup", pointerEvent(150, 140));
  await flushMicrotasks();
  assert.equal(commits.length, 0);

  // 2. Narrow frameWidth < 1 block starts horizontally, then escapes vertically when |dy| >= 32 && |dy| > |dx|!
  colWidget.moveHandle.dispatch("pointerdown", pointerEvent(150, 40));
  doc.dispatch("pointermove", pointerEvent(170, 44)); // |dx|=20 > |dy|=4 -> horizontal slide
  assert.notEqual(colWidget.root.props["--vml-preview-frame-offset"], "");
  doc.dispatch("pointermove", pointerEvent(170, 180)); // |dy|=140 >= 32 && > |dx|=20 -> line 9 (distinct gap!)
  assert.equal(colWidget.root.props["--vml-preview-frame-offset"], "");
  assert.equal(colWidget.root.hasClass("vml-layout--moving"), true);
  dropEl = doc.body.querySelector(".vml-block-drop")!;
  assert.equal(dropEl.hasClass("is-hidden"), false);
  assert.equal(dropEl.querySelector(".vml-block-drop__label")?.textContent, "moveHere");
  doc.dispatch("pointerup", pointerEvent(170, 180));
  await flushMicrotasks();
  assert.equal(commits.length, 1);

  // 3. Whole-block drag-to-merge: text-only onto left half of media-only -> mergeLeft + atomic 2-edit commit.
  doc.hitTarget = mediaWidget.root;
  textWidget.moveHandle.dispatch("pointerdown", pointerEvent(300, 180));
  doc.dispatch("pointermove", pointerEvent(120, 300)); // left half of mediaWidget (width 600)
  dropEl = doc.body.querySelector(".vml-block-drop")!;
  assert.equal(dropEl.hasClass("vml-block-drop--merge"), true);
  assert.equal(dropEl.querySelector(".vml-block-drop__label")?.textContent, "mergeLeft");
  doc.dispatch("pointerup", pointerEvent(120, 300));
  await flushMicrotasks();
  assert.equal(commits.length, 2);
  assert.equal(commits[1].length, 2);
  assert.deepEqual(commits[1][1].replacement, ["<!-- vml -->", "纯文字", "![[pic.png]]", "<!-- /vml -->"]);

  // 4. Whole-block drag-to-merge: media-only onto left half of text-only -> mergeLeft, text moves to right, keeps text position!
  doc.hitTarget = textWidget.root;
  mediaWidget.moveHandle.dispatch("pointerdown", pointerEvent(300, 260));
  doc.dispatch("pointermove", pointerEvent(100, 220));
  dropEl = doc.body.querySelector(".vml-block-drop")!;
  assert.equal(dropEl.hasClass("vml-block-drop--merge"), true);
  assert.equal(dropEl.querySelector(".vml-block-drop__label")?.textContent, "mergeLeft");
  doc.dispatch("pointerup", pointerEvent(100, 220));
  await flushMicrotasks();
  assert.equal(commits.length, 3);
  assert.deepEqual(commits[2][1].replacement, ["<!-- vml -->", "![[pic.png]]", "纯文字", "<!-- /vml -->"]);

  // 5. Whole-block drag-to-merge: +++ manual-column text block onto media-only -> notice, zero writes!
  doc.hitTarget = mediaWidget.root;
  manualWidget.moveHandle.dispatch("pointerdown", pointerEvent(300, 340));
  doc.dispatch("pointermove", pointerEvent(450, 300)); // right half
  dropEl = doc.body.querySelector(".vml-block-drop")!;
  assert.equal(dropEl.querySelector(".vml-block-drop__label")?.textContent, "mergeRight");
  doc.dispatch("pointerup", pointerEvent(450, 300));
  await flushMicrotasks();
  assert.equal(commits.length, 3);
  assert.equal(notices.at(-1), "cannotMergeTextMedia");
});
