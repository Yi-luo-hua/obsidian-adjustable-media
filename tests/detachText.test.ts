import assert from "node:assert/strict";
import test from "node:test";

import * as format from "../src/format/v2.ts";
import { findV2Blocks, hasTextColumns, isTextBlock, type V2Block } from "../src/format/v2.ts";
import * as blockIdentityMod from "../src/layout/blockIdentity.ts";
import { bindBlockEdits, identifyBlock } from "../src/layout/blockIdentity.ts";
import * as editsMod from "../src/layout/edits.ts";
import {
  applyEditsToEditor,
  applyEditsToText,
  planDetachTextColumn,
  type BlockEdit,
} from "../src/layout/edits.ts";
import * as floatOrderMod from "../src/layout/floatOrder.ts";
import * as geometryMod from "../src/layout/geometry.ts";
import { textColumnSwapTarget, type Rect } from "../src/layout/geometry.ts";
import * as mediaUrlMod from "../src/layout/mediaUrl.ts";
import * as modelMod from "../src/layout/model.ts";
import { modelFromBlock } from "../src/layout/model.ts";
import * as placementMod from "../src/layout/placement.ts";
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

// ---------------------------------------------------------------------------
// Pure planner: planDetachTextColumn
// ---------------------------------------------------------------------------

test("detach refuses text whose literal +++ would become a column break", () => {
  const source = nth(["<!-- vml -->", "First", "", "+++", "", "Second", "![[a.png]]", "<!-- /vml -->"]);
  assert.equal(planDetachTextColumn(source, "left", "before"), null);
});

test("planDetachTextColumn detaches left-only (before) and right-only (after) with metadata inheritance, cleanup, and keepListOpen", () => {
  // Left-only with textAlign, size, valign, width, caption, row settings, unknown extra, and list ending.
  const leftOnly = [
    "前文",
    "",
    '<!-- vml {"v":2,"width":0.45,"valign":"center","textAlign":"justify","size":1.15,"caption":{"text":"总图注"},"future":"keep","rows":[{"height":260,"captions":["图 1"]}]} -->',
    "## 左侧标题",
    "",
    "- 列表一",
    "- 列表二",
    "![[a.png|240]]",
    "<!-- /vml -->",
    "",
    "后文",
  ];
  const editsLeft = planDetachTextColumn(nth(leftOnly), "left", "before");
  assert.ok(editsLeft);
  assert.equal(editsLeft.length, 1);
  const outLeft = apply(leftOnly, editsLeft);
  assert.deepEqual(outLeft, [
    "前文",
    "",
    '<!-- vml {"v":2,"type":"text","textAlign":"justify","size":1.15} -->',
    "## 左侧标题",
    "",
    "- 列表一",
    "- 列表二",
    "",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"width":0.45,"caption":{"text":"总图注"},"future":"keep","rows":[{"height":260,"captions":["图 1"]}]} -->',
    "![[a.png|240]]",
    "<!-- /vml -->",
    "",
    "后文",
  ]);
  const [detached, remaining] = findV2Blocks(outLeft);
  assert.ok(detached && remaining);
  assert.equal(isTextBlock(detached), true);
  assert.deepEqual(detached.leftText?.lines, ["## 左侧标题", "", "- 列表一", "- 列表二"]);
  assert.equal(hasTextColumns(remaining), false);
  assert.equal(remaining.rows.length, 1);

  // Right-only with frameWidth & align (no width) reconciles frameWidth -> width so align stays valid.
  const rightOnly = [
    '<!-- vml {"v":2,"frameWidth":0.7,"valign":"bottom","textAlign":"right","size":0.9,"align":"center"} -->',
    "![[b.png]]",
    "右侧说明",
    "<!-- /vml -->",
  ];
  const editsRight = planDetachTextColumn(nth(rightOnly), "right", "after");
  assert.ok(editsRight);
  assert.equal(editsRight.length, 1);
  const outRight = apply(rightOnly, editsRight);
  assert.deepEqual(outRight, [
    '<!-- vml {"v":2,"width":0.7,"align":"center"} -->',
    "![[b.png]]",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"type":"text","textAlign":"right","size":0.9} -->',
    "右侧说明",
    "<!-- /vml -->",
  ]);

  // Full-width default block cleans down to bare <!-- vml --> on remaining media block.
  const simple = [
    '<!-- vml {"v":2,"valign":"center","textAlign":"center"} -->',
    "![[c.png]]",
    "简短说明",
    "<!-- /vml -->",
  ];
  const simpleOut = apply(simple, planDetachTextColumn(nth(simple), "right", "after"));
  assert.deepEqual(simpleOut, [
    "<!-- vml -->",
    "![[c.png]]",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"type":"text","textAlign":"center"} -->',
    "简短说明",
    "<!-- /vml -->",
  ]);
});

test("planDetachTextColumn on both-sides blocks keeps the surviving column and source opener intact", () => {
  const opener = '<!-- vml {"v":2,"width":0.4,"frameWidth":0.85,"valign":"center","textAlign":"center","size":1.1,"align":"right"} -->';
  const both = [
    opener,
    "左栏段落",
    "![[a.png]]",
    "- 右栏列表",
    "",
    "<!-- /vml -->",
  ];

  // Detach left -> right stays with keepListOpen, opener stays verbatim.
  const outLeft = apply(both, planDetachTextColumn(nth(both), "left", "before"));
  assert.deepEqual(outLeft, [
    '<!-- vml {"v":2,"type":"text","textAlign":"center","size":1.1} -->',
    "左栏段落",
    "<!-- /vml -->",
    "",
    opener,
    "![[a.png]]",
    "- 右栏列表",
    "",
    "<!-- /vml -->",
  ]);
  const [d1, r1] = findV2Blocks(outLeft);
  assert.ok(d1 && r1);
  assert.equal(isTextBlock(d1), true);
  assert.equal(hasTextColumns(r1), true);
  assert.equal(r1.leftText, null);
  assert.deepEqual(r1.rightText?.lines, ["- 右栏列表"]);

  // Detach right -> left stays, opener stays verbatim, detached list gets keepListOpen.
  const outRight = apply(both, planDetachTextColumn(nth(both), "right", "after"));
  assert.deepEqual(outRight, [
    opener,
    "左栏段落",
    "![[a.png]]",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"type":"text","textAlign":"center","size":1.1} -->',
    "- 右栏列表",
    "",
    "<!-- /vml -->",
  ]);
  const [r2, d2] = findV2Blocks(outRight);
  assert.ok(r2 && d2);
  assert.equal(hasTextColumns(r2), true);
  assert.deepEqual(r2.leftText?.lines, ["左栏段落"]);
  assert.equal(r2.rightText, null);
  assert.equal(isTextBlock(d2), true);
  assert.deepEqual(d2.leftText?.lines, ["- 右栏列表"]);
});

test("planDetachTextColumn supports V3 Mermaid, V3 iframe, CRLF, and 1-step MemoryEditor transaction", () => {
  const mermaid = [
    '<!-- vml {"v":3,"kind":"media","textAlign":"right","rows":[{"items":1}]} -->',
    "流程图说明",
    "```mermaid",
    "flowchart LR",
    "  A --> B",
    "```",
    "<!-- /vml -->",
  ];
  const afterM = apply(mermaid, planDetachTextColumn(nth(mermaid), "left", "before"));
  assert.deepEqual(afterM, [
    '<!-- vml {"v":2,"type":"text","textAlign":"right"} -->',
    "流程图说明",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":3,"kind":"media","rows":[{"items":1}]} -->',
    "```mermaid",
    "flowchart LR",
    "  A --> B",
    "```",
    "<!-- /vml -->",
  ]);
  const [mText, mMedia] = findV2Blocks(afterM);
  assert.equal(mText?.meta.version, undefined);
  assert.equal(mMedia?.meta.version, 3);
  assert.equal(mMedia?.rows.length, 1);

  const iframe = [
    '<!-- vml {"v":3,"kind":"media","rows":[{"items":1}]} -->',
    '<iframe src="https://example.org/embed" height="300"></iframe>',
    "",
    "网页说明",
    "<!-- /vml -->",
  ];
  const afterI = apply(iframe, planDetachTextColumn(nth(iframe), "right", "after"));
  assert.deepEqual(afterI, [
    '<!-- vml {"v":3,"kind":"media","rows":[{"items":1}]} -->',
    '<iframe src="https://example.org/embed" height="300"></iframe>',
    "",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"type":"text"} -->',
    "网页说明",
    "<!-- /vml -->",
  ]);
  assert.equal(findV2Blocks(afterI).length, 2);

  // CRLF preservation
  const crlf = iframe.join("\r\n");
  const crlfEdits = planDetachTextColumn(nth(crlf.split("\n")), "right", "after");
  assert.ok(crlfEdits);
  const crlfApplied = applyEditsToText(crlf, crlfEdits);
  assert.ok(crlfApplied.ok);
  assert.equal(crlfApplied.text, afterI.join("\r\n"));

  // MemoryEditor 1-step atomic transaction
  const editor = new MemoryEditor(iframe.join("\n"));
  const edEdits = planDetachTextColumn(nth(iframe), "right", "after");
  assert.ok(edEdits);
  assert.deepEqual(applyEditsToEditor(editor, edEdits), { ok: true });
  assert.equal(editor.transactionCount, 1);
  assert.equal(editor.getValue(), afterI.join("\n"));
});

test("planDetachTextColumn gapLine placement: arbitrary gaps above/below/EOF, adjacent collapse without overlap, blockId, and 1-step undo", () => {
  const note = [
    "顶段", // 0
    "", // 1
    "上段", // 2
    "", // 3
    '<!-- vml {"v":2,"textAlign":"center"} -->', // 4
    "左栏文字", // 5
    "![[a.png]]", // 6
    "<!-- /vml -->", // 7
    "", // 8
    "下段", // 9
    "", // 10
    "尾段", // 11
  ];
  const srcBlock = nth(note);
  identifyBlock(srcBlock, "blk-main");

  // 1. Arbitrary gap at top of note (gapLine = 0) -> 2 atomic edits, runtime blockId preserved, 1-step editor transaction.
  const topEdits = planDetachTextColumn(srcBlock, "left", { gapLine: 0, docLines: note });
  assert.ok(topEdits);
  assert.equal(topEdits.length, 2);
  assert.equal(topEdits[0]?.blockId, "blk-main");
  assert.equal(topEdits[1]?.blockId, undefined);
  const editor = new MemoryEditor(note.join("\n"));
  assert.deepEqual(applyEditsToEditor(editor, topEdits), { ok: true });
  assert.equal(editor.transactionCount, 1);
  assert.deepEqual(editor.getValue().split("\n"), [
    '<!-- vml {"v":2,"type":"text","textAlign":"center"} -->',
    "左栏文字",
    "<!-- /vml -->",
    "",
    "顶段",
    "",
    "上段",
    "",
    "<!-- vml -->",
    "![[a.png]]",
    "<!-- /vml -->",
    "",
    "下段",
    "",
    "尾段",
  ]);

  // 2. Arbitrary gap below another paragraph (gapLine = 11 before 尾段) -> 2 edits.
  const lowerEdits = planDetachTextColumn(srcBlock, "left", { gapLine: 11, docLines: note });
  assert.ok(lowerEdits);
  assert.equal(lowerEdits.length, 2);
  assert.deepEqual(apply(note, lowerEdits), [
    "顶段",
    "",
    "上段",
    "",
    "<!-- vml -->",
    "![[a.png]]",
    "<!-- /vml -->",
    "",
    "下段",
    "",
    '<!-- vml {"v":2,"type":"text","textAlign":"center"} -->',
    "左栏文字",
    "<!-- /vml -->",
    "",
    "尾段",
  ]);

  // 3. EOF gap (gapLine = note.length = 12) -> 2 edits.
  const eofEdits = planDetachTextColumn(srcBlock, "left", { gapLine: 12, docLines: note });
  assert.ok(eofEdits);
  assert.equal(eofEdits.length, 2);
  assert.deepEqual(apply(note, eofEdits), [
    "顶段",
    "",
    "上段",
    "",
    "<!-- vml -->",
    "![[a.png]]",
    "<!-- /vml -->",
    "",
    "下段",
    "",
    "尾段",
    "",
    '<!-- vml {"v":2,"type":"text","textAlign":"center"} -->',
    "左栏文字",
    "<!-- /vml -->",
  ]);

  // 4. Adjacent gap immediately before block (gapLine = block.openLine = 4) -> collapses into 1 edit ("before"), zero overlap!
  const beforeEdits = planDetachTextColumn(srcBlock, "left", { gapLine: 4, docLines: note });
  assert.ok(beforeEdits);
  assert.equal(beforeEdits.length, 1);
  assert.equal(beforeEdits[0]?.blockId, "blk-main");
  assert.deepEqual(apply(note, beforeEdits), [
    "顶段",
    "",
    "上段",
    "",
    '<!-- vml {"v":2,"type":"text","textAlign":"center"} -->',
    "左栏文字",
    "<!-- /vml -->",
    "",
    "<!-- vml -->",
    "![[a.png]]",
    "<!-- /vml -->",
    "",
    "下段",
    "",
    "尾段",
  ]);

  // 5. Adjacent gap immediately after block with 1 blank line (gapLine = 9) -> collapses into 1 edit ("after"), zero overlap!
  const afterEdits = planDetachTextColumn(srcBlock, "left", { gapLine: 9, docLines: note });
  assert.ok(afterEdits);
  assert.equal(afterEdits.length, 1);
  assert.deepEqual(apply(note, afterEdits), [
    "顶段",
    "",
    "上段",
    "",
    "<!-- vml -->",
    "![[a.png]]",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"type":"text","textAlign":"center"} -->',
    "左栏文字",
    "<!-- /vml -->",
    "",
    "下段",
    "",
    "尾段",
  ]);

  // 6. Block at very end of file (no trailing newline & with trailing newline) -> collapses cleanly with zero overlap!
  const atEof = ["<!-- vml -->", "左栏", "![[a.png]]", "<!-- /vml -->"];
  const atEofEdits = planDetachTextColumn(nth(atEof), "left", { gapLine: 4, docLines: atEof });
  assert.ok(atEofEdits);
  assert.equal(atEofEdits.length, 1);
  assert.deepEqual(apply(atEof, atEofEdits), [
    "<!-- vml -->",
    "![[a.png]]",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"type":"text"} -->',
    "左栏",
    "<!-- /vml -->",
  ]);

  const atEofNl = ["<!-- vml -->", "左栏", "![[a.png]]", "<!-- /vml -->", ""];
  const atEofNlEdits = planDetachTextColumn(nth(atEofNl), "left", { gapLine: 5, docLines: atEofNl });
  assert.ok(atEofNlEdits);
  assert.equal(atEofNlEdits.length, 1);
  assert.deepEqual(apply(atEofNl, atEofNlEdits), [
    "<!-- vml -->",
    "![[a.png]]",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"type":"text"} -->',
    "左栏",
    "<!-- /vml -->",
    "",
  ]);

  // 7. Block immediately followed by paragraph (no blank line) -> gapLine = closeLine + 1 collapses cleanly!
  const tightAfter = ["<!-- vml -->", "左栏", "![[a.png]]", "<!-- /vml -->", "紧接后文"];
  const tightEdits = planDetachTextColumn(nth(tightAfter), "left", { gapLine: 4, docLines: tightAfter });
  assert.ok(tightEdits);
  assert.equal(tightEdits.length, 1);
  assert.deepEqual(apply(tightAfter, tightEdits), [
    "<!-- vml -->",
    "![[a.png]]",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"type":"text"} -->',
    "左栏",
    "<!-- /vml -->",
    "紧接后文",
  ]);

  // 8. Multiple blank lines after block -> gapLine on 2nd blank line uses non-overlapping 2-edit array.
  const multiBlank = ["<!-- vml -->", "左栏", "![[a.png]]", "<!-- /vml -->", "", "", "后文"];
  const multiEdits = planDetachTextColumn(nth(multiBlank), "left", { gapLine: 5, docLines: multiBlank });
  assert.ok(multiEdits);
  assert.equal(multiEdits.length, 2);
  assert.equal(findV2Blocks(apply(multiBlank, multiEdits)).length, 2);

  // 9. CRLF with 2-edit gap detach
  const crlfNote = note.join("\r\n");
  const crlfLines = crlfNote.split("\n");
  const crlfGapEdits = planDetachTextColumn(nth(crlfLines), "left", { gapLine: 0, docLines: crlfLines });
  assert.ok(crlfGapEdits);
  const crlfRes = applyEditsToText(crlfNote, crlfGapEdits);
  assert.ok(crlfRes.ok);
  assert.equal(crlfRes.text.includes("\r\n"), true);
  assert.equal(crlfRes.text.replace(/\r\n/g, "\n"), editor.getValue());
});

test("planDetachTextColumn refuses non-editable, missing side, text-only, media-only, invalid gaps, and stale sources", () => {
  assert.equal(planDetachTextColumn(nth(["<!-- vml -->", "![[a.png]]", "<!-- /vml -->"]), "left", "before"), null);
  assert.equal(planDetachTextColumn(nth(['<!-- vml {"v":2,"type":"text"} -->', "文字", "<!-- /vml -->"]), "left", "before"), null);
  assert.equal(planDetachTextColumn(nth(['<!-- vml {"v":99} -->', "左", "![[a.png]]", "<!-- /vml -->"]), "left", "before"), null);
  assert.equal(planDetachTextColumn(nth(["<!-- vml -->", "左", "![[a.png]]", "<!-- /vml -->"]), "right", "after"), null);

  const note = [
    "```ts",
    "const x = 1;",
    "```",
    "",
    "<!-- vml -->",
    "左栏",
    "![[a.png]]",
    "<!-- /vml -->",
  ];
  const blk = nth(note);
  // Gap inside code fence or inside block itself -> null
  assert.equal(planDetachTextColumn(blk, "left", { gapLine: 1, docLines: note }), null);
  assert.equal(planDetachTextColumn(blk, "left", { gapLine: 6, docLines: note }), null);
  // Stale docLines (block edited elsewhere) -> null
  const staleDoc = [...note];
  staleDoc[5] = "改掉了";
  assert.equal(planDetachTextColumn(blk, "left", { gapLine: 0, docLines: staleDoc }), null);

  // Stale source rejection at applyEditsToText & bindBlockEdits time
  const validEdits = planDetachTextColumn(blk, "left", "before")!;
  assert.ok(validEdits);
  const failed = applyEditsToText(staleDoc.join("\n"), validEdits);
  assert.deepEqual(failed, { ok: false, reason: "not-found" });

  identifyBlock(blk, "b-stale");
  const taggedEdits = planDetachTextColumn(blk, "left", "before")!;
  const boundFail = bindBlockEdits(taggedEdits, [{ id: "b-stale", block: nth(staleDoc) }]);
  assert.deepEqual(boundFail, { ok: false, reason: "not-found" });
});

// ---------------------------------------------------------------------------
// Geometry helper: textColumnSwapTarget
// ---------------------------------------------------------------------------

test("textColumnSwapTarget distinguishes own column (no-op), opposite side (swap), and outside root (detach)", () => {
  const rootRect: Rect = { left: 0, top: 100, right: 400, bottom: 260 };
  const mediaRight: Rect = { left: 200, top: 100, right: 400, bottom: 260 };
  const mediaLeft: Rect = { left: 0, top: 100, right: 200, bottom: 260 };
  const mediaMid: Rect = { left: 140, top: 100, right: 260, bottom: 260 };

  // Dragging left text: own side -> no-op, media side -> swap, outside -> detach
  assert.deepEqual(textColumnSwapTarget(80, 150, "left", rootRect, mediaRight), { insideRoot: true, swapRect: null });
  assert.deepEqual(textColumnSwapTarget(250, 150, "left", rootRect, mediaRight), {
    insideRoot: true,
    swapRect: { left: 200, right: 400, top: 100, bottom: 260 },
  });
  assert.deepEqual(textColumnSwapTarget(200, 50, "left", rootRect, mediaRight), { insideRoot: false, swapRect: null });

  // Dragging right text: own side -> no-op, media side -> swap, outside -> detach
  assert.deepEqual(textColumnSwapTarget(320, 150, "right", rootRect, mediaLeft), { insideRoot: true, swapRect: null });
  assert.deepEqual(textColumnSwapTarget(120, 150, "right", rootRect, mediaLeft), {
    insideRoot: true,
    swapRect: { left: 0, right: 200, top: 100, bottom: 260 },
  });
  assert.deepEqual(textColumnSwapTarget(120, 300, "right", rootRect, mediaLeft), { insideRoot: false, swapRect: null });

  // RTL reverses the on-screen sides without changing the stored text-side identity.
  assert.deepEqual(textColumnSwapTarget(320, 150, "left", rootRect, mediaLeft, true), { insideRoot: true, swapRect: null });
  assert.deepEqual(textColumnSwapTarget(120, 150, "left", rootRect, mediaLeft, true), {
    insideRoot: true,
    swapRect: { left: 0, right: 200, top: 100, bottom: 260 },
  });

  // Both-sides layout: dragging left over media or right column swaps; dragging right over media or left swaps
  assert.deepEqual(textColumnSwapTarget(200, 150, "left", rootRect, mediaMid), {
    insideRoot: true,
    swapRect: { left: 140, right: 400, top: 100, bottom: 260 },
  });
  assert.deepEqual(textColumnSwapTarget(320, 150, "left", rootRect, mediaMid), {
    insideRoot: true,
    swapRect: { left: 140, right: 400, top: 100, bottom: 260 },
  });
  assert.deepEqual(textColumnSwapTarget(60, 150, "right", rootRect, mediaMid), {
    insideRoot: true,
    swapRect: { left: 0, right: 260, top: 100, bottom: 260 },
  });
});

// ---------------------------------------------------------------------------
// View adapter tests: context menus + drag-out text column grip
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
    propagationStopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.propagationStopped = true; },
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
  const icons: Array<{ el: MockElement; name: string }> = [];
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
    layoutContextOf(root: unknown): unknown;
    commitEdits(app: unknown, path: string, edits: Array<BlockEdit | null>): Promise<boolean>;
    DRAG_THRESHOLD: number;
    swallowNextClick(doc: unknown): void;
  }>(new URL("../src/view/interactions.ts", import.meta.url), {
    obsidian: {
      Menu: MockMenu,
      Notice: class { constructor(msg: string) { notices.push(msg); } },
      TFile: FakeFile,
      setIcon(el: MockElement, name: string) { icons.push({ el, name }); },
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

  const editorViews = new WeakMap<MockElement, unknown>();
  const blockDrag = await mockedModule<{
    setUpBlockMove(root: unknown, context: unknown): void;
  }>(new URL("../src/view/blockDrag.ts", import.meta.url), {
    obsidian: {
      Notice: class { constructor(msg: string) { notices.push(msg); } },
      setIcon(el: MockElement, name: string) { icons.push({ el, name }); },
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

  return { notices, commits, icons, layoutView, interactions, blockDrag, editorViews };
}

test("interactions menus: detach entries in setUpLayoutMenu (per clicked side) and showItemMenu (1-side vs both-sides)", async () => {
  const { commits, layoutView, interactions } = await createViewHarness();
  const doc = new MockDocument();
  const leaf = doc.body.createDiv({ cls: "workspace-leaf" });
  const app = { vault: { getAbstractFileByPath: () => new FakeFile() } };

  const lines = [
    '<!-- vml {"v":2,"textAlign":"center"} -->',
    "左栏",
    "![[a.png]]",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"size":1.2} -->',
    "双侧左",
    "![[b.png]]",
    "双侧右",
    "<!-- /vml -->",
  ];
  const [oneSideBlock, bothSidesBlock] = findV2Blocks(lines);
  assert.ok(oneSideBlock && bothSidesBlock);

  const mount = (block: V2Block) => {
    const widget = leaf.createDiv({ cls: "vml-live-preview" });
    const model = modelFromBlock(block);
    const root = layoutView.renderLayout(widget, { app: {}, sourcePath: "note.md", model, editable: true, warning: null });
    interactions.attachInteractions(root, { app, sourcePath: "note.md", block, model });
    return root;
  };
  const oneRoot = mount(oneSideBlock);
  const bothRoot = mount(bothSidesBlock);

  // 1. One-side block item menu shows single "detachText" (section vml-text), detaching left -> before.
  const oneItem = oneRoot.querySelector(".vml-item")!;
  oneItem.dispatch("contextmenu", pointerEvent(200, 40, { target: oneItem }));
  const oneMenu = MockMenu.opened.at(-1)!;
  const oneDetach = oneMenu.items.find((entry) => entry.title === "detachText");
  assert.ok(oneDetach);
  assert.equal(oneDetach.section, "vml-text");
  assert.equal(oneDetach.icon, "panel-left-close");
  assert.equal(oneMenu.items.some((entry) => entry.title === "detachTextLeft" || entry.title === "detachTextRight"), false);
  oneDetach.click!();
  await flushMicrotasks();
  assert.equal(commits.length, 1);
  assert.deepEqual(commits[0][0].replacement, [
    '<!-- vml {"v":2,"type":"text","textAlign":"center"} -->',
    "左栏",
    "<!-- /vml -->",
    "",
    "<!-- vml -->",
    "![[a.png]]",
    "<!-- /vml -->",
  ]);

  // 2. Both-sides block item menu shows both "detachTextLeft" and "detachTextRight".
  const bothItem = bothRoot.querySelector(".vml-item")!;
  bothItem.dispatch("contextmenu", pointerEvent(200, 140, { target: bothItem }));
  const bothItemMenu = MockMenu.opened.at(-1)!;
  const leftEntry = bothItemMenu.items.find((entry) => entry.title === "detachTextLeft");
  const rightEntry = bothItemMenu.items.find((entry) => entry.title === "detachTextRight");
  assert.ok(leftEntry && rightEntry);
  assert.equal(leftEntry.section, "vml-text");
  assert.equal(rightEntry.section, "vml-text");
  rightEntry.click!();
  await flushMicrotasks();
  assert.equal(commits.length, 2);
  assert.deepEqual(commits[1][0].replacement, [
    '<!-- vml {"v":2,"size":1.2} -->',
    "双侧左",
    "![[b.png]]",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"type":"text","size":1.2} -->',
    "双侧右",
    "<!-- /vml -->",
  ]);

  // 3. Right-clicking right .vml-layout__text on both-sides block knows side === "right" -> single "detachText" -> after!
  const rightTextEl = bothRoot.querySelector('.vml-layout__text[data-side="right"]')!;
  bothRoot.dispatch("contextmenu", pointerEvent(340, 140, { target: rightTextEl }));
  const rightTextMenu = MockMenu.opened.at(-1)!;
  const rightClickDetach = rightTextMenu.items.find((entry) => entry.title === "detachText");
  assert.ok(rightClickDetach);
  assert.equal(rightClickDetach.icon, "panel-right-close");
  assert.ok(rightTextMenu.items.some((entry) => entry.title === "swapTextMedia"));
  rightClickDetach.click!();
  await flushMicrotasks();
  assert.equal(commits.length, 3);
  assert.equal(commits[2][0].replacement.at(-2), "双侧右");

  // 4. Right-clicking inside .vml-text-editor does NOT open layout menu.
  const editorInside = rightTextEl.createDiv({ cls: "vml-text-editor" });
  const beforeCount = MockMenu.opened.length;
  bothRoot.dispatch("contextmenu", pointerEvent(340, 140, { target: editorInside }));
  assert.equal(MockMenu.opened.length, beforeCount);
});

test("blockDrag text-column grip: setup, click isolation, drag-to-swap, drag-to-gap detach, and Escape zero-write cleanup", async () => {
  const { commits, icons, layoutView, interactions, blockDrag, editorViews } = await createViewHarness();
  const doc = new MockDocument();
  const leaf = doc.body.createDiv({ cls: "workspace-leaf" });
  const editorEl = leaf.createDiv({ cls: "cm-editor" });
  const contentDOM = editorEl.createDiv({ cls: "cm-content" });
  contentDOM.setRect(600, 1000, 0, 0);
  const scrollDOM = editorEl.createDiv({ cls: "cm-scroller" });
  scrollDOM.setRect(600, 1000, 0, 0);
  const app = { vault: { getAbstractFileByPath: () => new FakeFile() } };

  const noteLines = [
    "上段", // 0 (y=0)
    "", // 1 (y=20)
    '<!-- vml {"v":2,"textAlign":"justify"} -->', // 2 (y=40)
    "![[col.png]]", // 3
    "右侧文字", // 4
    "<!-- /vml -->", // 5
    "", // 6
    "下段", // 7 (y=140)
    "", // 8
    '<!-- vml {"v":2,"type":"text"} -->', // 9
    "纯文字", // 10
    "<!-- /vml -->", // 11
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

  const [colBlock, textBlock] = findV2Blocks(noteLines);
  assert.ok(colBlock && textBlock);
  identifyBlock(colBlock, "col-rt-id");

  const mount = (block: V2Block, top: number) => {
    const widget = contentDOM.createDiv({ cls: "vml-live-preview" });
    widget.setRect(600, 100, 0, top);
    const model = modelFromBlock(block);
    const root = layoutView.renderLayout(widget, { app: {}, sourcePath: "note.md", model, editable: true, warning: null });
    root.setRect(600, 100, 0, top);
    const context = { app, sourcePath: "note.md", block, model, position: () => lineStarts[block.openLine] ?? 0 };
    interactions.attachInteractions(root, context);
    blockDrag.setUpBlockMove(root, context);
    return root;
  };

  const colRoot = mount(colBlock, 40);
  const textRoot = mount(textBlock, 180);

  // Text-only block gets NO .vml-text__grip.
  assert.equal(textRoot.querySelector(".vml-text__grip"), null);

  // Media+text block gets .vml-text__grip with proper ARIA/icon/tabIndex.
  const rightTextEl = colRoot.querySelector('.vml-layout__text[data-side="right"]')!;
  const mediaEl = colRoot.querySelector(".vml-layout__media")!;
  mediaEl.setRect(240, 100, 0, 40);
  rightTextEl.setRect(340, 100, 260, 40);
  const grip = rightTextEl.querySelector(".vml-text__grip")!;
  assert.ok(grip);
  assert.equal(grip.hasClass("vml-handle"), true);
  assert.equal(grip.getAttribute("role"), "button");
  assert.equal(grip.tabIndex, 0);
  assert.equal(grip.getAttribute("aria-label"), "detachText");
  assert.equal(grip.getAttribute("title"), "detachText");
  assert.ok(icons.some((entry) => entry.el === grip && entry.name === "grip-vertical"));

  // Clicking .vml-text__grip stops propagation and writes nothing.
  const clickEv = pointerEvent(580, 45);
  grip.dispatch("click", clickEv);
  assert.equal(clickEv.propagationStopped, true);
  assert.equal(clickEv.defaultPrevented, true);
  assert.equal(commits.length, 0);

  // 1. Dragging right-text grip over media column (left side of same block) shows swapTextMedia and commits swap!
  grip.dispatch("pointerdown", pointerEvent(580, 50));
  doc.dispatch("pointermove", pointerEvent(120, 80));
  let dropEl = doc.body.querySelector(".vml-block-drop")!;
  assert.equal(grip.hasClass("is-active"), true);
  assert.equal(colRoot.hasClass("vml-layout--moving"), true);
  assert.equal(rightTextEl.hasClass("vml-layout__text--dragging"), true);
  assert.equal(dropEl.hasClass("is-hidden"), false);
  assert.equal(dropEl.querySelector(".vml-block-drop__label")?.textContent, "swapTextMedia");
  doc.dispatch("pointerup", pointerEvent(120, 80));
  await flushMicrotasks();
  assert.equal(commits.length, 1);
  assert.equal(commits[0][0].blockId, "col-rt-id");
  assert.deepEqual(commits[0][0].replacement, [
    '<!-- vml {"v":2,"textAlign":"justify"} -->',
    "右侧文字",
    "![[col.png]]",
    "<!-- /vml -->",
  ]);
  // Cleanup verified
  assert.equal(grip.hasClass("is-active"), false);
  assert.equal(colRoot.hasClass("vml-layout--moving"), false);
  assert.equal(rightTextEl.hasClass("vml-layout__text--dragging"), false);
  assert.equal(doc.body.hasClass("vml-is-dragging"), false);
  assert.equal(doc.body.querySelector(".vml-block-drop"), null);

  // 2. Dragging grip back over its own column hides indicator and writes nothing.
  grip.dispatch("pointerdown", pointerEvent(580, 50));
  doc.dispatch("pointermove", pointerEvent(360, 80));
  dropEl = doc.body.querySelector(".vml-block-drop")!;
  assert.equal(dropEl.hasClass("is-hidden"), true);
  doc.dispatch("pointerup", pointerEvent(360, 80));
  await flushMicrotasks();
  assert.equal(commits.length, 1);

  // 3. Dragging grip outside block to top paragraph gap (y=5 -> line 0) shows detachTextHere line & commits 2 atomic edits!
  grip.dispatch("pointerdown", pointerEvent(580, 50));
  doc.dispatch("pointermove", pointerEvent(300, 5));
  dropEl = doc.body.querySelector(".vml-block-drop")!;
  assert.equal(dropEl.hasClass("is-hidden"), false);
  assert.equal(dropEl.hasClass("vml-block-drop--line"), true);
  assert.equal(dropEl.querySelector(".vml-block-drop__label")?.textContent, "detachTextHere");
  doc.dispatch("pointerup", pointerEvent(300, 5));
  await flushMicrotasks();
  assert.equal(commits.length, 2);
  assert.equal(commits[1].length, 2);
  assert.equal(commits[1][0].blockId, "col-rt-id");
  assert.deepEqual(apply(noteLines, commits[1]), [
    '<!-- vml {"v":2,"type":"text","textAlign":"justify"} -->',
    "右侧文字",
    "<!-- /vml -->",
    "",
    "上段",
    "",
    "<!-- vml -->",
    "![[col.png]]",
    "<!-- /vml -->",
    "",
    "下段",
    "",
    '<!-- vml {"v":2,"type":"text"} -->',
    "纯文字",
    "<!-- /vml -->",
  ]);

  // 4. Pressing Escape mid-drag cancels with zero writes and cleans up all classes/indicators!
  grip.dispatch("pointerdown", pointerEvent(580, 50));
  doc.dispatch("pointermove", pointerEvent(300, 5));
  assert.equal(grip.hasClass("is-active"), true);
  assert.equal(colRoot.hasClass("vml-layout--moving"), true);
  doc.dispatch("keydown", { key: "Escape", preventDefault() {}, stopPropagation() {} });
  await flushMicrotasks();
  assert.equal(commits.length, 2);
  assert.equal(grip.hasClass("is-active"), false);
  assert.equal(colRoot.hasClass("vml-layout--moving"), false);
  assert.equal(rightTextEl.hasClass("vml-layout__text--dragging"), false);
  assert.equal(doc.body.hasClass("vml-is-dragging"), false);
  assert.equal(doc.body.querySelector(".vml-block-drop"), null);
});
