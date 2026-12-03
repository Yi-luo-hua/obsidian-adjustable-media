import test from "node:test";
import assert from "node:assert/strict";

import {
  classifyPrintBlock,
  classifyPrintBlockAcrossWidths,
  keepWithNext,
  listIndicesBesideFloats,
  printPlan,
  type PrintBlockMetrics,
} from "../src/markdown/print.ts";
import { collectRefs, numberMarkdown } from "../src/markdown/crossref.ts";

test("export replaces whole drawable layouts and preserves code and surrounding Markdown", () => {
  const code = ['```html', '<!-- vml -->', '![[example.png]]', '<!-- /vml -->', '```'].join('\n');
  const text = ['# Heading', code, '', '<!-- vml {"v":2,"wrap":"right","skip":3} -->', '![[figure.png|240]]', '<!-- /vml -->',
    'Paragraph.', '', '<!-- vml -->', 'Left text.', '![[other.png]]', 'Right text.', '<!-- /vml -->', 'Tail'].join('\n');
  const plan = printPlan(text, 'export');
  assert.equal(plan.blocks.length, 2);
  assert.ok(plan.markdown.includes(code));
  assert.match(plan.markdown, /data-vml-print="export-0"/);
  assert.match(plan.markdown, /data-vml-print="export-1"/);
  assert.ok(plan.markdown.endsWith('\nTail'));
  assert.equal(plan.blocks[1]?.leftText?.lines.join('\n'), 'Left text.');
  assert.ok(text.includes('![[figure.png|240]]'));
});

test("export leaves ordinary notes and incomplete layouts alone", () => {
  const text = '# Heading\n\n<!-- vml -->\n```python\nprint(1)\n<!-- /vml -->';
  assert.deepEqual(printPlan(text, 'export'), { markdown: text, blocks: [], slotAnchors: [] });
});

test("export preserves block-id anchors before, inside and after layout blocks without mutating source", () => {
  const lines = [
    'Before paragraph ^before-id',
    '',
    '<!-- vml {"v":2,"width":0.4} -->',
    'Inside text ^inside-id',
    '![[chart.png]]',
    '<!-- /vml -->',
    '',
    'After paragraph without inline marker',
    'Tail ^after-id',
  ];
  const text = lines.join('\n');
  const plan = printPlan(text, 'exp', [
    { id: 'before-id', startLine: 0, endLine: 0 },
    { id: 'inside-id', startLine: 3, endLine: 3 },
    { id: 'prefix-id', startLine: 7, endLine: 7 },
    { id: 'after-id', startLine: 8, endLine: 8 },
    { id: 'bad"><script>', startLine: 0, endLine: 0 },
  ]);
  assert.ok(plan.markdown.includes('<span id="^before-id" class="blockid"></span> ^before-id'));
  assert.ok(plan.markdown.includes('<span id="^prefix-id" class="blockid"></span>\n\nAfter paragraph without inline marker'));
  assert.ok(plan.markdown.includes('<span id="^after-id" class="blockid"></span> ^after-id'));
  assert.deepEqual(plan.slotAnchors, [['inside-id']]);
  assert.ok(!plan.markdown.includes('<script>'));
});

test("export body keeps the whole note's numbering after layouts become placeholders", () => {
  const text = ['> [!note] References', '> @fig:chart, @eq:outside and @fig:missing.', '',
    '$$', String.raw`x = 1 \label{eq:outside}`, '$$', '', 'Table caption. {#tbl:outside}', '',
    '<!-- vml {"v":2,"rows":[{"captions":["Chart. {#fig:chart}"]}]} -->', '![[chart.png]]', '<!-- /vml -->', '',
    '```tex', String.raw`\label{eq:example}`, '```'].join('\n');
  const { markdown } = printPlan(text, 'export');
  const numbered = numberMarkdown(markdown, collectRefs(text.split('\n')), 'en');
  assert.match(numbered, /data-vml-ref="fig:chart">Figure 1/);
  assert.match(numbered, /data-vml-ref="eq:outside">Eq\. \(1\)/);
  assert.match(numbered, /is-unresolved/);
  assert.ok(numbered.includes(String.raw`x = 1 \tag{1}`));
  assert.ok(!numbered.includes(String.raw`\label{eq:outside}`));
  assert.ok(numbered.includes(String.raw`\label{eq:example}`));
  assert.match(numbered, /data-vml-label="tbl:outside">Table 1\./);
});

test("export keeps headings attached to floats and layout blocks, and binds adjacent floats", () => {
  assert.deepEqual(keepWithNext(["heading", "float", "float", "other", "float", "heading", "other"]),
    [true, true, false, false, false, false, false]);
  assert.deepEqual(keepWithNext(["heading", "layout-block", "other", "heading", "other"]),
    [true, false, false, false, false]);
  assert.deepEqual(keepWithNext(["other", "float"]), [false, false]);
  assert.deepEqual(keepWithNext([]), []);
});

const baseMetrics: PrintBlockMetrics = {
  hasWrap: false,
  isTextOnly: false,
  hasColumns: false,
  rowCount: 1,
  heightPx: 220,
  mediaHeightPx: 220,
  textHeightPx: 0,
  lineHeightPx: 24,
  maxPreLines: 0,
  textBlockCount: 0,
  textOverflows: false,
  hasCompanionBody: true,
};

test("print classifier downgrades oversized floats and long/overflowing columns while keeping short layouts", () => {
  // 65-line floating C++ code block (wrap-multi blank-page case) -> unfloat to full-width normal flow.
  assert.equal(classifyPrintBlock({
    ...baseMetrics, hasWrap: true, isTextOnly: true, rowCount: 0, heightPx: 1400, maxPreLines: 65, textBlockCount: 1,
  }), "unfloat-flow");

  // Short floating note card (Luna card) -> keep float.
  assert.equal(classifyPrintBlock({
    ...baseMetrics, hasWrap: true, isTextOnly: true, rowCount: 0, heightPx: 120, textBlockCount: 3,
  }), "keep-float");

  // Standard floating portrait image (wrap-test / wrap-multi) -> keep float.
  assert.equal(classifyPrintBlock({
    ...baseMetrics, hasWrap: true, heightPx: 380,
  }), "keep-float");

  // 12-paragraph oversized side-by-side columns -> stack in source order.
  assert.equal(classifyPrintBlock({
    ...baseMetrics, hasColumns: true, heightPx: 980, mediaHeightPx: 360, textHeightPx: 980, textBlockCount: 12,
  }), "stack-columns");

  // Horizontally overflowing narrow side column -> stack.
  assert.equal(classifyPrintBlock({
    ...baseMetrics, hasColumns: true, heightPx: 260, mediaHeightPx: 200, textHeightPx: 240, textOverflows: true,
  }), "stack-columns");

  // Short side-by-side columns (text-test A/B/C/D, Luna section 2) -> keep side-by-side.
  assert.equal(classifyPrintBlock({
    ...baseMetrics, hasColumns: true, heightPx: 260, mediaHeightPx: 220, textHeightPx: 200, textBlockCount: 3,
  }), "keep-columns");

  // Multi-row media block -> allow page breaks between rows.
  assert.equal(classifyPrintBlock({ ...baseMetrics, rowCount: 2, heightPx: 600 }), "break-rows");
  assert.equal(classifyPrintBlock({ ...baseMetrics, rowCount: 1, heightPx: 220 }), "keep-block");
  assert.equal(classifyPrintBlock({ ...baseMetrics, isTextOnly: true, rowCount: 0, heightPx: 500 }), "flow-text");
});

test("listIndicesBesideFloats selects only lists inside active float zones", () => {
  assert.deepEqual(
    listIndicesBesideFloats(["list", "float", "other", "list", "list", "clear", "list", "float", "list"]),
    [3, 4, 8],
  );
});

test("printPlan preserves adversarial block-id anchors without corrupting wikilinks, code, math, prefix IDs, or lists", () => {
  const lines = [
    'See [[Other#^abc-long]] and `^abc` and $2^1$ ^abc',
    'Ref [[Other#^foo-long]] without trailing marker',
    'Prefix target ^foo',
    'Mixed case target ^myblock',
    '```js',
    'const token = "^code-id";',
    '```',
    '^code-id',
    '```ts',
    'const insideOnly = "^fence-only";',
    '```',
    '$$',
    'x^math-id',
    '$$',
    '- First item without marker',
    '  2. [ ] Nested task without marker',
    '> Quoted line without marker',
    '> - Quoted list item',
    '<!-- vml {"v":2,"wrap":"left"} -->',
    '![[chart.png]]',
    '<!-- /vml -->',
    'Tight line touching block end',
  ];
  const text = lines.join('\n');
  const plan = printPlan(text, 'adv', [
    { id: 'abc', startLine: 0, endLine: 0 },
    { id: 'foo', startLine: 1, endLine: 1 },
    // Duplicate of `foo` (same ID, different case) must be globally deduplicated.
    { id: 'FOO', startLine: 2, endLine: 2 },
    // Prefix ID `f` on line 2 must not corrupt `^foo` or any injected span.
    { id: 'f', startLine: 2, endLine: 2 },
    // Uppercase DOM ID matching lowercase source marker.
    { id: 'MyBlock', startLine: 3, endLine: 3 },
    // Fenced code with trailing `^code-id` on the text line after closing fence.
    { id: 'code-id', startLine: 4, endLine: 7 },
    // Fenced code whose body contains `^fence-only` without an external text marker.
    { id: 'fence-only', startLine: 8, endLine: 10 },
    // Math block containing `x^math-id` without an external text marker.
    { id: 'math-id', startLine: 11, endLine: 13 },
    // Fallback anchors inside lists and blockquotes must not insert stray blank lines.
    { id: 'list-a', startLine: 14, endLine: 14 },
    { id: 'task-b', startLine: 15, endLine: 15 },
    { id: 'quote-c', startLine: 16, endLine: 16 },
    { id: 'quote-list-d', startLine: 17, endLine: 17 },
    // Straddling anchor overlapping closeLine (line 20) moves into slotAnchors.
    { id: 'straddle-id', startLine: 20, endLine: 21 },
    // Duplicate case-variant of slot anchor must not also inject outside.
    { id: 'STRADDLE-ID', startLine: 21, endLine: 21 },
  ]);

  assert.ok(plan.markdown.includes('See [[Other#^abc-long]] and `^abc` and $2^1$ <span id="^abc" class="blockid"></span> ^abc'));
  assert.ok(plan.markdown.includes('<span id="^foo" class="blockid"></span>\n\nRef [[Other#^foo-long]] without trailing marker'));
  assert.ok(plan.markdown.includes('<span id="^f" class="blockid"></span>\n\nPrefix target ^foo'));
  assert.ok(plan.markdown.includes('Mixed case target <span id="^MyBlock" class="blockid"></span> ^myblock'));
  // Fenced code body untouched; trailing line after closing fence replaced.
  assert.ok(plan.markdown.includes('const token = "^code-id";\n```\n<span id="^code-id" class="blockid"></span> ^code-id'));
  assert.ok(plan.markdown.includes('<span id="^fence-only" class="blockid"></span>\n\n```ts\nconst insideOnly = "^fence-only";'));
  assert.ok(plan.markdown.includes('<span id="^math-id" class="blockid"></span>\n\n$$\nx^math-id\n$$'));
  // List and blockquote fallback anchors stay inline without `\n\n` breaks.
  assert.ok(plan.markdown.includes('- <span id="^list-a" class="blockid"></span>First item without marker'));
  assert.ok(plan.markdown.includes('  2. [ ] <span id="^task-b" class="blockid"></span>Nested task without marker'));
  assert.ok(plan.markdown.includes('> <span id="^quote-c" class="blockid"></span>Quoted line without marker'));
  assert.ok(plan.markdown.includes('> - <span id="^quote-list-d" class="blockid"></span>Quoted list item'));
  // Straddling anchor goes into slotAnchors and is globally deduplicated.
  assert.deepEqual(plan.slotAnchors, [['straddle-id']]);
  assert.ok(!plan.markdown.includes('STRADDLE-ID'));
  assert.ok(!plan.markdown.includes('id="^FOO"'));
});

test("printPlan handles prefix IDs in sequence on the same line and CRLF endings cleanly", () => {
  const text = ['Alpha ^foobar', '<!-- vml -->', '![[a.png]]', '<!-- /vml -->', 'Beta ^bar'].join('\r\n');
  const plan = printPlan(text, 'crlf', [
    { id: 'foobar', startLine: 0, endLine: 0 },
    { id: 'foo', startLine: 0, endLine: 0 },
    { id: 'bar', startLine: 4, endLine: 4 },
  ]);
  assert.ok(plan.markdown.includes('<span id="^foo" class="blockid"></span>\n\nAlpha <span id="^foobar" class="blockid"></span> ^foobar\r'));
  assert.ok(plan.markdown.includes('Beta <span id="^bar" class="blockid"></span> ^bar'));
  assert.ok(!plan.markdown.includes('<span id="<span'));
});

test("classifyPrintBlockAcrossWidths evaluates wide and narrow measurements independently", () => {
  // Mixing wide mediaHeight (400) with narrow textHeight (600) would give 1.5x (< 1.8x) and keep columns.
  // Evaluating independently recognizes narrow's 600 / 250 = 2.4x ratio and stacks columns safely.
  const wideColumns: PrintBlockMetrics = {
    ...baseMetrics,
    hasColumns: true,
    heightPx: 500,
    mediaHeightPx: 400,
    textHeightPx: 500,
    textBlockCount: 3,
  };
  const narrowColumns: PrintBlockMetrics = {
    ...baseMetrics,
    hasColumns: true,
    heightPx: 600,
    mediaHeightPx: 250,
    textHeightPx: 600,
    textBlockCount: 3,
  };
  assert.equal(classifyPrintBlock(wideColumns), "keep-columns");
  assert.equal(classifyPrintBlock(narrowColumns), "stack-columns");
  assert.equal(classifyPrintBlockAcrossWidths(wideColumns, narrowColumns), "stack-columns");
  assert.equal(classifyPrintBlockAcrossWidths(wideColumns, null), "keep-columns");

  // Non-floating text-only block that fits shortTextBudget when wide but exceeds it when narrow -> flow-text.
  const wideText: PrintBlockMetrics = { ...baseMetrics, isTextOnly: true, rowCount: 0, heightPx: 240 };
  const narrowText: PrintBlockMetrics = { ...baseMetrics, isTextOnly: true, rowCount: 0, heightPx: 360 };
  assert.equal(classifyPrintBlock(wideText), "keep-block");
  assert.equal(classifyPrintBlock(narrowText), "flow-text");
  assert.equal(classifyPrintBlockAcrossWidths(wideText, narrowText), "flow-text");

  // Floating text block that exceeds narrow budget -> unfloat-flow.
  const wideFloat: PrintBlockMetrics = { ...baseMetrics, hasWrap: true, isTextOnly: true, rowCount: 0, heightPx: 260 };
  const narrowFloat: PrintBlockMetrics = { ...baseMetrics, hasWrap: true, isTextOnly: true, rowCount: 0, heightPx: 420 };
  assert.equal(classifyPrintBlockAcrossWidths(wideFloat, narrowFloat), "unfloat-flow");
});
