import { findV2Blocks, hasSideText, isTextBlock, markMediaRow, readEmbedRow, readMediaEmbeds, readStandaloneWebFrame, serializeBlock, serializeRow, DEFAULT_EMBEDS_PER_ROW, type V2Block, type V2Meta } from "../format/v2.ts";
import { planWrap, singleImageMeta, type SingleImageDefaults } from "../input/insertion.ts";
import { isEditable, planMergeTextAndMedia, wrapLines, type BlockEdit, type LineChange } from "../layout/edits.ts";
import { metaFromModel, modelFromBlock, rowEmbeds } from "../layout/model.ts";
import { fencedCodeBlocks, scanMarkdownContainers, scanMarkdownLines } from "../markdown/lineContext.ts";

/**
 * Wraps the non-blank lines of a selection (whole lines) in one layout block. Media lines alone are
 * gathered into rows (planWrap). Lines with text are wrapped as they are, blank lines between them
 * included: text alone makes a text block, text before or after the media makes text columns beside
 * them, and text between rows of media makes a block of text with the media as figures in it. Code,
 * math and comments go in as text, and so do indented media lines (list content or indented code): with
 * one of them the selection becomes a block of text. A selection starting on an indented line is not
 * wrapped: that line belongs to the list item or code block above it. Nothing is planned unless the lines lie outside any block and the
 * new block reads back as one that can be edited, with exactly these lines in it: a code fence the
 * selection only starts, for one, would take the closing comment in.
 */
export function planWrapSelection(lines: readonly string[], fromLine: number, toLine: number, defaults?: SingleImageDefaults): LineChange | null {
  const targets: number[] = [];
  for (let line = Math.min(fromLine, toLine); line <= Math.max(fromLine, toLine); line += 1) {
    if ((lines[line] ?? "").trim() !== "") {
      targets.push(line);
    }
  }
  const first = targets[0];
  const last = targets[targets.length - 1];
  if (first === undefined || last === undefined) {
    return null;
  }
  const text = (line: number): string => stripCarriageReturn(lines[line] ?? "");
  const mediaRows = new Map(targets.map(line => [line, readEmbedRow(text(line), line, true)]));
  const isMedia = (line: number): boolean => mediaRows.get(line) != null;
  // An indented first line belongs to the list item or indented code block above it: a block
  // starting there would take it out of the list, and code would read as layout text or rows.
  if (INDENTED.test(text(first))) {
    return null;
  }
  const hasWeb = targets.some(line => readStandaloneWebFrame(lines, line) !== null || readMediaEmbeds(text(line), line).some(embed => embed.kind === "web"));
  const containers = hasWeb ? scanMarkdownContainers(lines).topLevel : [];
  // A whole list can be wrapped as text; selecting only its lazy continuation cannot detach it.
  if (hasWeb && !containers[first] && !/^(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/.test(text(first))) return null;
  const containedWeb = hasWeb && targets.some(line => !containers[line]
    && (readStandaloneWebFrame(lines, line) !== null || readMediaEmbeds(text(line), line).some(embed => embed.kind === "web")));
  if (!hasWeb && targets.every(isMedia)) {
    return planWrap(lines, targets, { mergeWithPrevious: false, defaults });
  }

  const contexts = scanMarkdownLines(lines);
  for (let line = 0; line <= last; line++) {
    const frame = contexts[line] === "text" ? readStandaloneWebFrame(lines, line) : null;
    if (!frame) continue;
    const end = frame.endLine ?? line;
    if (first <= end && last >= line && (first > line || last < end)) return null;
    line = end;
  }
  const blocks = findV2Blocks(lines, contexts);
  if (blocks.some((block) => block.openLine <= last && block.closeLine >= first)) {
    return null;
  }

  const body = lines.slice(first, last + 1).map(stripCarriageReturn);
  // Text before or after the media makes text columns beside them; anything else is a block of text,
  // with its media lines as figures in it. An indented media line is list content or indented code:
  // as a row it would lose its indentation once rewritten, so it stays text, in a block of text.
  const columns = targets.some(isMedia) && !targets.some((line) => isMedia(line) && INDENTED.test(text(line)));
  const hasDiagram = fencedCodeBlocks(lines).some((fence) => fence.language === "mermaid" && fence.from >= first && fence.to <= last);
  const mediaBody = body.map((line, index) => {
    const row = mediaRows.get(first + index);
    return row && contexts[first + index] === "text" && !INDENTED.test(line) ? markMediaRow(line, row) : line;
  });
  const attempts = containedWeb ? [wrapLines(body, TEXT_META)] : [
    ...(hasDiagram || hasWeb ? [wrapLines(mediaBody, { version: 3, rows: [], extra: { kind: "media" } })] : []),
    ...(columns ? [wrapLines(mediaBody), wrapLines(body, TEXT_META)] : [wrapLines(body, TEXT_META)]),
  ];
  for (const replacement of attempts) {
    const after = [...lines.slice(0, first), ...replacement, ...lines.slice(last + 1)];
    const closeLine = first + replacement.length - 1;
    const found = findV2Blocks(after);
    const wrapped = found.filter((block) => block.openLine <= closeLine && block.closeLine >= first);
    const block = wrapped[0];
    const fits = wrapped.length === 1
      && block !== undefined
      && block.openLine === first
      && block.closeLine === closeLine
      && isEditable(block)
      && blocks.length === found.length - 1;
    if (fits) {
      if (hasWeb && block.meta.version === 3 && !hasSideText(block)) {
        const model = modelFromBlock(block), items = model.rows.flatMap(row => row.items);
        const prototype = model.rows[0];
        model.rows = [];
        for (let index = 0; index < items.length; index += DEFAULT_EMBEDS_PER_ROW) model.rows.push({ ...prototype, items: items.slice(index, index + DEFAULT_EMBEDS_PER_ROW) });
        return { from: first, to: last, replacement: serializeBlock(metaFromModel(model), rowEmbeds(model)) };
      }
      return { from: first, to: last, replacement };
    }
  }
  return null;
}

const TEXT_META: V2Meta = { rows: [], extra: { type: "text" } };
const INDENTED = /^[ \t]/;

/** The image menu targets an embed, whereas the selection command deliberately wraps whole lines. */
export function planWrapImage(lines: readonly string[], line: number, column: number, defaults?: SingleImageDefaults): LineChange | null {
  const text = stripCarriageReturn(lines[line] ?? "");
  const contexts = scanMarkdownLines(lines);
  const blocks = findV2Blocks(lines, contexts);
  if (contexts[line] !== "text" || INDENTED.test(text)
    || blocks.some(block => block.openLine <= line && line <= block.closeLine)) return null;
  const embed = readMediaEmbeds(text, line, true).find(item => item.from <= column && column < item.to);
  if (!embed) return null;
  // Retain the existing behaviour for a row consisting entirely of media.
  if (readEmbedRow(text, line, true)) return planWrapSelection(lines, line, line, defaults);
  // A block-level layout cannot split a heading, list item or quoted paragraph.
  if (/^(?:>|#{1,6}(?:\s|$)|(?:[-*+]|\d+[.)])[ \t]|\|)/.test(text)) return null;
  const before = text.slice(0, embed.from);
  const after = text.slice(embed.to);
  const replacement = [
    ...(before ? [before, ""] : []),
    ...wrapLines([serializeRow([embed])], singleImageMeta(embed, defaults)),
    ...(after ? ["", after] : []),
  ];
  const result = findV2Blocks([...lines.slice(0, line), ...replacement, ...lines.slice(line + 1)]);
  const opening = line + (before ? 2 : 0);
  const block = result.find(block => block.openLine === opening);
  return block && isEditable(block) && block.closeLine === opening + 2 && result.length === blocks.length + 1
    ? { from: line, to: line, replacement } : null;
}

interface Position {
  line: number;
  ch: number;
}

/**
 * The lines a selection covers. Whole lines selected with Shift+Down or by dragging end at the start
 * of the line after them, which the selection does not take any of.
 */
export function selectedLines(from: Position, to: Position): { from: number; to: number } {
  const [start, end] = from.line < to.line || (from.line === to.line && from.ch <= to.ch) ? [from, to] : [to, from];
  return { from: start.line, to: end.ch === 0 && end.line > start.line ? end.line - 1 : end.line };
}

function stripCarriageReturn(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

export function blockAt(lines: readonly string[], line: number): V2Block | null {
  return findV2Blocks(lines).find((block) => block.openLine <= line && line <= block.closeLine) ?? null;
}

/**
 * Merges the block around `line` with the next one, when only blank lines separate them. Media-only
 * pairs combine their rows (keeping the first block's settings, so the next block may only set what
 * the first sets the same way, unknown keys included). An adjacent text-only + media-only pair
 * merges into a side-by-side media+text layout (text before media -> text on left; media before
 * text -> text on right) through `planMergeTextAndMedia`. Blocks that already have text beside
 * media, or two text-only blocks, are not merged.
 */
export function planMergeWithNext(lines: readonly string[], line: number): LineChange | null {
  const blocks = findV2Blocks(lines);
  const index = blocks.findIndex((block) => block.openLine <= line && line <= block.closeLine);
  const current = blocks[index];
  const next = blocks[index + 1];
  if (index < 0 || !current || !next || !isEditable(current) || !isEditable(next)) {
    return null;
  }
  for (let between = current.closeLine + 1; between < next.openLine; between += 1) {
    if ((lines[between] ?? "").trim() !== "") {
      return null;
    }
  }

  const isMediaOnly = (block: V2Block): boolean => block.rows.length > 0 && !hasSideText(block);
  if (isTextBlock(current) && isMediaOnly(next)) {
    const merged = planMergeTextAndMedia(current, next, "left", "media");
    return merged ? { from: current.openLine, to: next.closeLine, replacement: merged[1].replacement } : null;
  }
  if (isMediaOnly(current) && isTextBlock(next)) {
    const merged = planMergeTextAndMedia(next, current, "right", "media");
    return merged ? { from: current.openLine, to: next.closeLine, replacement: merged[1].replacement } : null;
  }
  if (!isMediaOnly(current) || !isMediaOnly(next) || !settingsKept(current, next)) {
    return null;
  }

  const first = modelFromBlock(current);
  const merged = { ...first, rows: [...first.rows, ...modelFromBlock(next).rows] };
  const replacement = serializeBlock(metaFromModel(merged), rowEmbeds(merged));
  const reread = findV2Blocks(replacement);
  if (reread.length !== 1 || !isEditable(reread[0])
    || JSON.stringify(reread[0].rows.map(row => row.embeds.map(item => item.raw)))
      !== JSON.stringify(merged.rows.map(row => row.items.map(item => item.embed.raw)))) return null;
  return { from: current.openLine, to: next.closeLine, replacement };
}

/** Whether every block setting of `next` is set the same way in `first`, which the merged block keeps. */
function settingsKept(first: V2Block, next: V2Block): boolean {
  // The initial frame disappears when the image becomes one row of a multi-row block.
  const initial = next.meta.extra.imageFrame === true && next.meta.extra.width === undefined;
  return Object.entries(next.meta.extra).every(([key, value]) =>
    (initial && (key === "imageFrame" || (key === "align" && value === (next.meta.rows[0]?.align ?? "center"))))
    || (next.meta.version === 3 && key === "kind" && first.meta.extra.kind === undefined)
    || JSON.stringify(first.meta.extra[key]) === JSON.stringify(value));
}

/** Commands and input conversion use the same source validation and write boundary as gestures. */
export function lineChangeEdit(lines: readonly string[], change: LineChange): BlockEdit {
  const contexts = scanMarkdownLines(lines, true);
  // A complete fence/equation selection is enclosed at its following text boundary; its body
  // stays verbatim. Partial constructs were already rejected by the planner's round-trip check.
  let textOffset = 0;
  while (change.from + textOffset <= change.to && contexts[change.from + textOffset] !== "text") textOffset++;
  return { anchorLine: change.from, anchorLines: lines.slice(change.from, change.to + 1).map(stripCarriageReturn),
    textOffset, start: 0, end: change.to - change.from, replacement: change.replacement };
}
