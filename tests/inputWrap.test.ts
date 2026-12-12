import test from "node:test";
import assert from "node:assert/strict";

import { planWrap } from "../src/input/insertion.ts";
import { applyLineChanges } from "../src/layout/edits.ts";

function run(lines: string[], targets: number[], mergeWithPrevious = true): string[] | null {
  const change = planWrap(lines, targets, { mergeWithPrevious });
  return change ? applyLineChanges(lines, [change]) : null;
}

test("a single inserted embed line is wrapped in a new block", () => {
  assert.deepEqual(run(["正文", "", "![[a.png]]"], [2]), ["正文", "", "<!-- vml -->", "![[a.png]]", "<!-- /vml -->"]);
});

test("embeds dropped together are gathered into rows of four and their blank lines dropped", () => {
  const dropped = ["---", "![[1.png]]", "", "![[2.png]]", "", "![[3.png]]", "", "![[4.png]]", "", "![[5.png]]"];

  assert.deepEqual(run(dropped, [1, 3, 5, 7, 9]), [
    "---",
    "<!-- vml -->",
    "![[1.png]] ![[2.png]] ![[3.png]] ![[4.png]]",
    "![[5.png]]",
    "<!-- /vml -->",
  ]);
});

test("embeds pasted with no space between keep their exact text", () => {
  assert.deepEqual(run(["![[a.png]]![b](c.jpg)"], [0]), ["<!-- vml -->", "![[a.png]] ![b](c.jpg)", "<!-- /vml -->"]);
});

test("media inserted right below a layout joins its last row", () => {
  const lines = ['<!-- vml {"v":2,"rows":[{"height":300}]} -->', "![[a.png]] ![[b.png]]", "<!-- /vml -->", "", "![[c.png]]"];

  assert.deepEqual(run(lines, [4]), ['<!-- vml {"v":2,"rows":[{"height":300}]} -->', "![[a.png]] ![[b.png]] ![[c.png]]", "<!-- /vml -->"]);
  assert.deepEqual(run(lines, [4], false), [...lines.slice(0, 4), "<!-- vml -->", "![[c.png]]", "<!-- /vml -->"]);
});

test("a full last row spills into a new row with the same height", () => {
  const lines = ['<!-- vml {"v":2,"rows":[{"height":300}]} -->', "![[1.png]] ![[2.png]] ![[3.png]] ![[4.png]]", "<!-- /vml -->", "![[5.png]]"];

  assert.deepEqual(run(lines, [3]), [
    '<!-- vml {"v":2,"rows":[{"height":300},{"height":300}]} -->',
    "![[1.png]] ![[2.png]] ![[3.png]] ![[4.png]]",
    "![[5.png]]",
    "<!-- /vml -->",
  ]);
});

test("a smaller append limit leaves existing rows intact and carries their height into the next row", () => {
  const row = "![[1.png]] ![[2.png]] ![[3.png]]";
  const lines = ['<!-- vml {"v":2,"rows":[{"height":300,"captions":["a",null,null]}]} -->', row, "<!-- /vml -->", "![[4.png]]"];
  const change = planWrap(lines, [3], { mergeWithPrevious: true, appendLimit: 2 });
  assert.deepEqual(change?.replacement, [
    '<!-- vml {"v":2,"rows":[{"height":300,"captions":["a",null,null]},{"height":300}]} -->',
    row, "![[4.png]]", "<!-- /vml -->",
  ]);
});

test("the append limit does not split batches, videos, manual wraps or separate layouts", () => {
  const lines = ["<!-- vml -->", "![[1.png]]", "<!-- /vml -->"];
  const options = { mergeWithPrevious: true, appendLimit: 1 };
  const batch = "![[2.png]] ![[3.png]]";
  for (const raw of [batch, "![[video.mp4]]"]) {
    assert.deepEqual(planWrap([...lines, raw], [3], options)?.replacement, [lines[0], lines[1] + " " + raw, lines[2]]);
  }
  assert.deepEqual(planWrap([batch], [0], { ...options, mergeWithPrevious: false })?.replacement, [lines[0], batch, lines[2]]);
  assert.equal(planWrap([...lines, "![[2.png]]"], [3], { ...options, mergeSingleImageWithPrevious: false })?.from, 3);
});

test("a block above with unreadable settings is left alone; the new lines get their own block", () => {
  const lines = ['<!-- vml {"v":3} -->', "![[a.png]]", "<!-- /vml -->", "", "![[b.png]]"];

  assert.deepEqual(run(lines, [4]), [...lines.slice(0, 4), "<!-- vml -->", "![[b.png]]", "<!-- /vml -->"]);
});

test("nothing is planned for other text, code, existing blocks or non-media embeds", () => {
  assert.equal(run(["![[a.png]] 说明"], [0]), null);
  assert.equal(run(["```", "![[a.png]]", "```"], [1]), null);
  assert.equal(run(["<!-- vml -->", "![[a.png]]", "<!-- /vml -->"], [1]), null);
  assert.equal(run(["![[a.png]]", "正文", "![[b.png]]"], [0, 2]), null);
  assert.equal(run(["![[笔记]]"], [0]), null);
  assert.equal(run(["![[a.png]]"], []), null);
});

test("indented media lines, in a list item or an indented code block, are left alone", () => {
  // Content of a list item: wrapping it would end the list and take the image out of it.
  assert.equal(run(["- item one", "", "    ![[a.png]]", "", "- item two"], [2], false), null);
  assert.equal(run(["- item", "  ![[a.png]]"], [1], false), null);
  // An indented code block: the line is code, not an image.
  assert.equal(run(["Text", "", "    ![[a.png]]", "", "More"], [2], false), null);
  assert.equal(run(["Text", "", "\t![[a.png]]"], [2], false), null);
  // Any indented line among several spoils the whole wrap.
  assert.equal(run(["![[a.png]]", "  ![[b.png]]"], [0, 1], false), null);
});

test("media dropped below a floating layout get a block of their own", () => {
  const floating = ['<!-- vml {"v":2,"wrap":"left"} -->', "![[a.png]]", "<!-- /vml -->", "", "![[b.png]]"];
  assert.deepEqual(run(floating, [4]), [...floating.slice(0, 4), "<!-- vml -->", "![[b.png]]", "<!-- /vml -->"]);
  // A block that does not float still takes them in.
  const plain = ["<!-- vml -->", "![[a.png]]", "<!-- /vml -->", "", "![[b.png]]"];
  assert.deepEqual(run(plain, [4]), ["<!-- vml -->", "![[a.png]] ![[b.png]]", "<!-- /vml -->"]);
});

test("disabling single-image appending keeps batches and single videos eligible to join", () => {
  const previous = ["<!-- vml -->", "![[a.png]]", "<!-- /vml -->"];
  const options = { mergeWithPrevious: true, mergeSingleImageWithPrevious: false, defaults: { align: "right", maxWidthPx: 480 } } as const;
  const wrap = (...lines: string[]) => planWrap([...previous, ...lines], lines.map((_, index) => previous.length + index), options);
  assert.deepEqual(wrap("![[b.jpg]]"), { from: 3, to: 3, replacement: [
    '<!-- vml {"v":2,"imageFrame":true,"align":"right","rows":[{"align":"right","maxWidthPx":480}]} -->', "![[b.jpg]]", "<!-- /vml -->",
  ] });
  for (const change of [wrap("![[b.jpg]]", "![[c.jpg]]"), wrap("![[clip.mp4]]")]) {
    assert.equal(change?.from, 0);
    assert.equal(change?.replacement[0], "<!-- vml -->");
  }
});
