import assert from "node:assert/strict";
import { test } from "node:test";

import { hasExportableContent, planStaticExport } from "../src/export/sourcePlan.ts";
import { collectRefs, equationLabels, numberMarkdown } from "../src/markdown/crossref.ts";

test("whole-note export strips valid YAML frontmatter by default and detects empty notes", () => {
  const withFrontmatter = [
    "---",
    "title: Sample",
    "tags: [a, b]",
    "---",
    "",
    "# Heading",
    "Body text.",
  ].join("\n");

  const stripped = planStaticExport(withFrontmatter, "tok");
  assert.equal(stripped.isEmpty, false);
  assert.equal(stripped.leadingContext, "text");
  assert.equal(stripped.markdown, "\n# Heading\nBody text.");
  assert.equal(stripped.fullLines.length, 7);
  assert.equal(hasExportableContent(withFrontmatter), true);

  const kept = planStaticExport(withFrontmatter, "tok", { stripFrontmatter: false });
  assert.equal(kept.markdown, withFrontmatter);

  const onlyFrontmatter = "---\ntitle: Only\n---\n\n";
  const emptyFm = planStaticExport(onlyFrontmatter, "tok");
  assert.equal(emptyFm.isEmpty, true);
  assert.equal(hasExportableContent(onlyFrontmatter), false);

  const onlyFrontmatterNoTrail = "---\ntitle: Only\n---";
  assert.equal(planStaticExport(onlyFrontmatterNoTrail, "tok").isEmpty, true);
  assert.equal(hasExportableContent(onlyFrontmatterNoTrail), false);

  // Unclosed `---` is NOT valid YAML frontmatter per scanMarkdownLines, so it stays intact (guarded by leading newline).
  const unclosedHr = "---\nBody below rule";
  const keptHr = planStaticExport(unclosedHr, "tok");
  assert.equal(keptHr.isEmpty, false);
  assert.equal(keptHr.markdown, "\n---\nBody below rule");
});

test("selection or post-frontmatter body starting with a thematic break `---` is not misread as YAML frontmatter", () => {
  // Case 1: selection starts on a `---` horizontal rule and includes a Callout, ref, and second `---`.
  const source = [
    "Caption one. {#fig:one}",
    "---",
    "See @fig:one between rules.",
    "> [!note] Callout between rules",
    '> <!-- vml {"v":2,"scope":"callout-image","rows":[{"width":0.5}]} -->',
    "> ![[a.png]]",
    "> <!-- /vml -->",
    "---",
    "Tail.",
  ].join("\n");

  const slice = planStaticExport(source, "hr", {
    range: { from: { line: 1, ch: 0 }, to: { line: 8, ch: 5 } },
  });
  assert.equal(slice.leadingContext, "text");
  assert.equal(slice.markdown.startsWith("\n---\n"), true);
  assert.equal(slice.callouts.length, 1);
  assert.equal(slice.callouts[0].images[0].width, 0.5);
  const numbered = numberMarkdown(slice.markdown, collectRefs(source.split("\n")), "en", slice.leadingContext);
  assert.match(numbered, /data-vml-ref="fig:one">Figure 1/);

  // Case 2: real YAML frontmatter stripped immediately above a `--- ... ---` thematic-break section.
  const fmThenHr = [
    "---",
    "title: Note",
    "---",
    "---",
    "Body between rules {#fig:inside}",
    "---",
  ].join("\n");
  const stripped = planStaticExport(fmThenHr, "hr");
  assert.equal(stripped.markdown, "\n---\nBody between rules {#fig:inside}\n---");
  const numberedFm = numberMarkdown(stripped.markdown, collectRefs(fmThenHr.split("\n")), "en", stripped.leadingContext);
  assert.match(numberedFm, /data-vml-label="fig:inside">Figure 1\./);

  // Case 3: stripFrontmatter: false preserves real YAML frontmatter without prepending a blank line.
  const keepFm = planStaticExport(fmThenHr, "hr", { stripFrontmatter: false });
  assert.equal(keepFm.markdown, fmThenHr);
});

test("selection range normalizes reversed endpoints, clamps bounds, and honors half-open line ends", () => {
  const source = [
    "Alpha line",
    "<!-- vml -->",
    "![[a.png]]",
    "<!-- /vml -->",
    "Omega line",
  ].join("\n");

  // Reversed single-line selection.
  const rev = planStaticExport(source, "t", {
    range: { from: { line: 0, ch: 10 }, to: { line: 0, ch: 6 } },
  });
  assert.equal(rev.markdown, "line");
  assert.equal(rev.blocks.length, 0);
  assert.equal(rev.isEmpty, false);

  // Out-of-bounds clamping covers the whole note.
  const clamped = planStaticExport(source, "t", {
    range: { from: { line: -5, ch: 99 }, to: { line: 99, ch: 99 } },
  });
  assert.equal(clamped.blocks.length, 1);
  assert.ok(clamped.markdown.startsWith("Alpha line"));
  assert.ok(clamped.markdown.endsWith("Omega line"));

  // Half-open end at (1, 0) selects ONLY line 0 and does NOT touch the layout opener on line 1.
  const firstLineOnly = planStaticExport(source, "t", {
    range: { from: { line: 0, ch: 0 }, to: { line: 1, ch: 0 } },
  });
  assert.equal(firstLineOnly.markdown, "Alpha line");
  assert.equal(firstLineOnly.blocks.length, 0);

  // Empty selection and newline-only selection are empty.
  assert.equal(hasExportableContent(source, { from: { line: 0, ch: 3 }, to: { line: 0, ch: 3 } }), false);
  assert.equal(hasExportableContent(source, { from: { line: 0, ch: 10 }, to: { line: 1, ch: 0 } }), false);
});

test("full-block selection disambiguates duplicate image sequences with distinct widths and preserves V3 blocks", () => {
  const source = [
    '<!-- vml {"v":2,"rows":[{"widths":[1,2]}]} -->',
    "![[a.png]] ![[b.png]]",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":2,"rows":[{"widths":[2,1]}]} -->',
    "![[a.png]] ![[b.png]]",
    "<!-- /vml -->",
    "",
    '<!-- vml {"v":3,"kind":"media","rows":[{"items":1}]} -->',
    "```mermaid",
    "graph LR",
    "A-->B",
    "```",
    "<!-- /vml -->",
  ].join("\n");

  const first = planStaticExport(source, "dup", {
    range: { from: { line: 0, ch: 0 }, to: { line: 3, ch: 0 } },
  });
  assert.equal(first.blocks.length, 1);
  assert.deepEqual(first.blocks[0].meta.rows[0].widths, [1, 2]);
  assert.equal(first.blocks[0].openLine, 0);

  const second = planStaticExport(source, "dup", {
    range: { from: { line: 4, ch: 0 }, to: { line: 6, ch: 13 } },
  });
  assert.equal(second.blocks.length, 1);
  assert.deepEqual(second.blocks[0].meta.rows[0].widths, [2, 1]);
  assert.equal(second.blocks[0].openLine, 4);

  const v3 = planStaticExport(source, "v3", {
    range: { from: { line: 8, ch: 0 }, to: { line: 13, ch: 13 } },
  });
  assert.equal(v3.blocks.length, 1);
  assert.equal(v3.blocks[0].meta.version, 3);
  assert.match(v3.markdown, /data-vml-print="v3-0"/);
});

test("half-block selections never expand and strip only parsed V2/V3 opener/closer spans while leaving code untouched", () => {
  const source = [
    "Intro",
    '<!-- vml {"v":2,"width":0.5} -->',
    "Left column prose.",
    "![[photo.png]]",
    "<!-- /vml -->",
    "Outro",
    "```html",
    "<!-- vml -->",
    "![[code.png]]",
    "<!-- /vml -->",
    "```",
  ].join("\n");

  // Intro + truncated opener ("<!-- vml {"): opener span stripped so it cannot swallow prose.
  const truncOpener = planStaticExport(source, "h", {
    range: { from: { line: 0, ch: 0 }, to: { line: 1, ch: 10 } },
  });
  assert.equal(truncOpener.blocks.length, 0);
  assert.equal(truncOpener.markdown, "Intro\n");

  // Opener + left text without closer: opener stripped (line break kept), does NOT pull in photo/closer.
  const topHalf = planStaticExport(source, "h", {
    range: { from: { line: 1, ch: 0 }, to: { line: 2, ch: 18 } },
  });
  assert.equal(topHalf.blocks.length, 0);
  assert.equal(topHalf.markdown, "\nLeft column prose.");
  assert.ok(!topHalf.markdown.includes("photo.png"));

  // Started mid-opener through closer: not a complete block -> both opener and closer spans stripped.
  const midOpener = planStaticExport(source, "h", {
    range: { from: { line: 1, ch: 5 }, to: { line: 4, ch: 13 } },
  });
  assert.equal(midOpener.blocks.length, 0);
  assert.equal(midOpener.markdown, "\nLeft column prose.\n![[photo.png]]\n");

  // Body-only selection inside block: renders verbatim without pulling in comments or neighbors.
  const bodyOnly = planStaticExport(source, "h", {
    range: { from: { line: 2, ch: 0 }, to: { line: 2, ch: 18 } },
  });
  assert.equal(bodyOnly.blocks.length, 0);
  assert.equal(bodyOnly.markdown, "Left column prose.");

  // Selecting only inside an opener comment strips to empty.
  const openerOnly = planStaticExport(source, "h", {
    range: { from: { line: 1, ch: 0 }, to: { line: 1, ch: 12 } },
  });
  assert.equal(openerOnly.isEmpty, true);
  assert.equal(hasExportableContent(source, { from: { line: 1, ch: 0 }, to: { line: 1, ch: 12 } }), false);

  // Literal `<!-- vml -->` inside fenced code block is untouched even on partial code selection.
  const insideCode = planStaticExport(source, "h", {
    range: { from: { line: 7, ch: 0 }, to: { line: 9, ch: 13 } },
  });
  assert.equal(insideCode.blocks.length, 0);
  assert.equal(insideCode.leadingContext, "text");
  assert.equal(insideCode.markdown, "```html\n<!-- vml -->\n![[code.png]]\n<!-- /vml -->");
});

test("selection resumes a clipped code fence without consuming later prose", () => {
  const source = ["Before", "> ~~~~js", "> const value = 1;", ">     ~~~~", "> ~~~~", "", "**After**"].join("\n");
  const plan = planStaticExport(source, "c", {
    range: { from: { line: 2, ch: 8 }, to: { line: 6, ch: 9 } },
  });
  assert.equal(plan.markdown, "~~~~~js\nvalue = 1;\n    ~~~~\n~~~~~\n\n**After**");

  const nestedList = ["- ```js", "  before();", "  selected();", "  ```"].join("\r\n");
  assert.equal(planStaticExport(nestedList, "c", {
    range: { from: { line: 2, ch: 0 }, to: { line: 3, ch: 3 } },
  }).markdown, "```js\nselected();\n```");
});

test("callouts preserve exact top-level index alignment including unsized placeholders across slices", () => {
  const source = [
    "> [!info] Plain callout without images",
    "> Just text.",
    "",
    '<!-- vml {"v":2} -->',
    "> [!warning] Inside layout slot",
    "![[slot.png]]",
    "<!-- /vml -->",
    "",
    "> [!note] Sized callout",
    '> <!-- vml {"v":2,"scope":"callout-image","rows":[{"width":0.55}]} -->',
    "> ![[inside-callout.png]]",
    "> <!-- /vml -->",
  ].join("\n");

  // Whole note: 2 top-level Callouts outside layout slots (index 0 unsized placeholder, index 1 width 0.55).
  const whole = planStaticExport(source, "cal");
  assert.equal(whole.blocks.length, 1);
  assert.equal(whole.callouts.length, 2);
  assert.equal(whole.callouts[0].images.length, 0);
  assert.equal(whole.callouts[1].images.length, 1);
  assert.equal(whole.callouts[1].images[0].width, 0.55);

  // Selection covering only the second Callout: single aligned entry with width 0.55.
  const secondOnly = planStaticExport(source, "cal", {
    range: { from: { line: 8, ch: 0 }, to: { line: 11, ch: 15 } },
  });
  assert.equal(secondOnly.callouts.length, 1);
  assert.equal(secondOnly.callouts[0].images[0].width, 0.55);

  // Selection starting inside a Callout body (missing `> [!note]`): plain blockquote, 0 Callouts.
  const bodyQuote = planStaticExport(source, "cal", {
    range: { from: { line: 9, ch: 0 }, to: { line: 11, ch: 15 } },
  });
  assert.equal(bodyQuote.callouts.length, 0);

  // Half-block selection including the Callout inside the V2 block + the sized Callout after it:
  // the V2 block's Callout becomes a top-level placeholder (index 0), keeping sized Callout at index 1!
  const halfPlusSized = planStaticExport(source, "cal", {
    range: { from: { line: 4, ch: 0 }, to: { line: 11, ch: 15 } },
  });
  assert.equal(halfPlusSized.blocks.length, 0);
  assert.equal(halfPlusSized.callouts.length, 2);
  assert.equal(halfPlusSized.callouts[1].images[0].width, 0.55);
});

test("anchors respect frontmatter offsets, selection bounds, slot overlaps, and case-insensitive dedup", () => {
  const source = [
    "---",
    "title: Anchored",
    "---",
    "Before ^before-id",
    "<!-- vml -->",
    "![[a.png]]",
    "<!-- /vml -->",
    "After ^after-id",
  ].join("\n");

  // Whole note (frontmatter lines 0..2 stripped): fullLines line indices still route every anchor accurately!
  const whole = planStaticExport(source, "anc", {
    anchors: [
      { id: "fm-skip", startLine: 1, endLine: 1 },
      { id: "before-id", startLine: 3, endLine: 3 },
      { id: "BEFORE-ID", startLine: 3, endLine: 3 },
      { id: "slot-id", startLine: 5, endLine: 5 },
      { id: "after-id", startLine: 7, endLine: 7 },
    ],
  });
  assert.ok(!whole.markdown.includes("fm-skip"));
  assert.ok(whole.markdown.includes('Before <span id="^before-id" class="blockid"></span> ^before-id'));
  assert.ok(whole.markdown.includes('After <span id="^after-id" class="blockid"></span> ^after-id'));
  assert.deepEqual(whole.slotAnchors, [["slot-id"]]);

  // Selection covering only lines 4..7 excludes out-of-range `before-id` and preserves `slot-id` + `after-id`.
  const slice = planStaticExport(source, "anc", {
    range: { from: { line: 4, ch: 0 }, to: { line: 7, ch: 15 } },
    anchors: [
      { id: "before-id", startLine: 3, endLine: 3 },
      { id: "slot-id", startLine: 5, endLine: 5 },
      { id: "after-id", startLine: 7, endLine: 7 },
    ],
  });
  assert.ok(!slice.markdown.includes("before-id"));
  assert.deepEqual(slice.slotAnchors, [["slot-id"]]);
  assert.ok(slice.markdown.includes('After <span id="^after-id" class="blockid"></span> ^after-id'));
});

test("leadingContext preserves code/math/comment state across partial selections for numberMarkdown", () => {
  const source = [
    "First caption. {#fig:one}",
    "",
    "Second caption. {#fig:two}",
    "",
    "$$",
    String.raw`a = 1 \label{eq:first}`,
    "$$",
    "",
    "$$",
    String.raw`b = 2 \label{eq:second}`,
    "$$",
    "",
    "```ts",
    'const sample = "@fig:two {#fig:fake}";',
    "```",
    "See @fig:two and @eq:second.",
    "<!--",
    "Hidden @fig:two",
    "-->",
    "Visible @fig:one.",
  ].join("\n");

  const refIndex = collectRefs(source.split("\n"));

  // Selection starting inside the second math block (line 9..10): tags eq:second as \tag{2}!
  const mathSlice = planStaticExport(source, "m", {
    range: { from: { line: 9, ch: 0 }, to: { line: 10, ch: 2 } },
  });
  assert.equal(mathSlice.leadingContext, "math");
  const numberedMath = numberMarkdown(mathSlice.markdown, refIndex, "en", mathSlice.leadingContext);
  assert.equal(numberedMath, String.raw`b = 2 \tag{2}` + "\n$$");
  assert.deepEqual(equationLabels(mathSlice.markdown, mathSlice.leadingContext), ["eq:second"]);

  // Selection starting inside fenced code and continuing into prose (lines 13..15):
  // line 13 stays untouched code, line 15 numbers @fig:two -> Figure 2 and @eq:second -> Eq. (2)!
  const codeToProse = planStaticExport(source, "c", {
    range: { from: { line: 13, ch: 0 }, to: { line: 15, ch: 28 } },
  });
  assert.equal(codeToProse.leadingContext, "text");
  const numberedCode = numberMarkdown(codeToProse.markdown, refIndex, "en", codeToProse.leadingContext);
  const codeLines = numberedCode.split("\n");
  assert.deepEqual(codeLines.slice(0, 3), ["```ts", 'const sample = "@fig:two {#fig:fake}";', "```"]);
  assert.match(codeLines[3] ?? "", /data-vml-ref="fig:two">Figure 2/);
  assert.match(codeLines[3] ?? "", /data-vml-ref="eq:second">Eq\. \(2\)/);

  // Selection starting inside HTML comment and continuing into prose (lines 17..19):
  const commentToProse = planStaticExport(source, "cm", {
    range: { from: { line: 17, ch: 0 }, to: { line: 19, ch: 17 } },
  });
  assert.equal(commentToProse.leadingContext, "comment");
  const numberedComment = numberMarkdown(commentToProse.markdown, refIndex, "en", commentToProse.leadingContext);
  assert.equal(numberedComment.split("\n")[0], "Hidden @fig:two");
  assert.match(numberedComment.split("\n")[2] ?? "", /data-vml-ref="fig:one">Figure 1/);

  // Mid-line slice past opening `$$`: leadingContext becomes "math".
  const inlineMath = String.raw`$$ c = 3 \label{eq:third} $$`;
  const midMath = planStaticExport(inlineMath, "im", {
    range: { from: { line: 0, ch: 3 }, to: { line: 0, ch: inlineMath.length } },
  });
  assert.equal(midMath.leadingContext, "math");
  assert.equal(
    numberMarkdown(midMath.markdown, collectRefs([inlineMath]), "en", midMath.leadingContext),
    String.raw`c = 3 \tag{1} $$`,
  );
});
