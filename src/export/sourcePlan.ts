import { findV2Blocks, isDrawable, type V2Block } from "../format/v2.ts";
import { calloutImages, type CalloutImages } from "../layout/calloutImages.ts";
import {
  resumeCodeFence,
  scanMarkdownConstructs,
  scanMarkdownContainers,
  scanMarkdownLines,
  type LineContext,
} from "../markdown/lineContext.ts";
import type { ExportBlockAnchor, ExportPoint, ExportRange } from "./contract.ts";

export interface StaticExportPlanOptions {
  readonly range?: ExportRange;
  readonly anchors?: readonly ExportBlockAnchor[];
  readonly stripFrontmatter?: boolean; // default: range === undefined
}

export interface StaticExportPlan {
  readonly markdown: string;
  readonly blocks: V2Block[];
  readonly fullLines: string[];
  readonly slotAnchors: string[][];
  readonly callouts: CalloutImages[]; // includes unsized top-level Callouts in slice as placeholders
  readonly isEmpty: boolean;
  readonly leadingContext: LineContext;
}

const SAFE_BLOCK_ID = /^[A-Za-z0-9-]+$/;

/** Whether a block-reference identifier is safe to emit inside an HTML `id` attribute. */
export function isSafeBlockId(id: string): boolean {
  return SAFE_BLOCK_ID.test(id);
}

/**
 * Plans a static export copy from the full source snapshot (never parsing a raw selection alone).
 * Whole-note exports strip valid leading YAML frontmatter by default. Selection exports keep
 * completely contained V2/V3 blocks as layout slots and strip only intersecting opener/closer
 * comment spans of partially selected parsed V2/V3 blocks without expanding the selection.
 */
export function planStaticExport(
  source: string,
  token: string,
  options?: StaticExportPlanOptions,
): StaticExportPlan {
  const fullLines = source.split("\n");
  const { contexts, opens } = scanMarkdownConstructs(fullLines);
  const allBlocks = findV2Blocks(fullLines, contexts);
  const stripFrontmatter = options?.stripFrontmatter ?? (options?.range === undefined);
  const anchors = options?.anchors ?? [];

  let fmEnd = 0;
  if (stripFrontmatter) {
    while (fmEnd < contexts.length && contexts[fmEnd] === "frontmatter") {
      fmEnd += 1;
    }
  }

  let normalizedRange: { from: ExportPoint; to: ExportPoint; lastIncludedLine: number } | null = null;
  let sliceFirstLine = fmEnd;
  let sliceLastLine = fullLines.length - 1;

  if (options?.range !== undefined) {
    const clampedFrom = clampPoint(options.range.from, fullLines);
    const clampedTo = clampPoint(options.range.to, fullLines);
    const [from, to] = comparePoints(clampedFrom, clampedTo) <= 0
      ? [clampedFrom, clampedTo]
      : [clampedTo, clampedFrom];
    if (from.line === to.line && from.ch === to.ch) {
      return emptyPlan(fullLines);
    }
    const lastIncludedLine = to.line > from.line && to.ch === 0 ? to.line - 1 : to.line;
    normalizedRange = { from, to, lastIncludedLine };
    sliceFirstLine = Math.max(from.line, fmEnd);
    sliceLastLine = lastIncludedLine;
  }

  if (sliceFirstLine > sliceLastLine || sliceFirstLine >= fullLines.length) {
    return emptyPlan(fullLines);
  }

  const selStart = (line: number): number => (
    normalizedRange && line === normalizedRange.from.line ? normalizedRange.from.ch : 0
  );
  const selEnd = (line: number): number => (
    normalizedRange && line === normalizedRange.to.line
      ? normalizedRange.to.ch
      : stripCarriageReturn(fullLines[line] ?? "").length
  );

  const includedBlocks: V2Block[] = [];
  const blockByOpenLine = new Map<number, number>();
  const strippedCommentLines = new Set<number>();

  for (const block of allBlocks) {
    if (block.closeLine < sliceFirstLine || block.openLine > sliceLastLine) {
      continue;
    }
    const fullyContained = normalizedRange === null
      ? block.openLine >= sliceFirstLine && block.closeLine <= sliceLastLine
      : block.openLine >= sliceFirstLine
        && block.closeLine <= sliceLastLine
        && selStart(block.openLine) === 0
        && selEnd(block.closeLine) >= commentEndOffset(fullLines[block.closeLine] ?? "");

    if (fullyContained) {
      if (isDrawable(block)) {
        const slotIndex = includedBlocks.length;
        includedBlocks.push(block);
        blockByOpenLine.set(block.openLine, slotIndex);
      }
      continue;
    }

    // Half-block selection: never expand to pull in unselected lines; strip only the opener/closer
    // comment spans proven to belong to this parsed V2/V3 block that intersect the selected slice.
    if (block.openLine >= sliceFirstLine && block.openLine <= sliceLastLine) {
      strippedCommentLines.add(block.openLine);
    }
    if (block.closeLine >= sliceFirstLine && block.closeLine <= sliceLastLine) {
      strippedCommentLines.add(block.closeLine);
    }
  }

  const slicedLines = new Map<number, string>();
  for (let line = sliceFirstLine; line <= sliceLastLine; line += 1) {
    const raw = fullLines[line] ?? "";
    if (normalizedRange === null) {
      slicedLines.set(line, raw);
    } else if (strippedCommentLines.has(line)) {
      slicedLines.set(line, "");
    } else {
      const text = stripCarriageReturn(raw);
      const start = selStart(line);
      const end = selEnd(line);
      slicedLines.set(line, text.slice(start, end));
    }
  }

  let leadingContext = computeLeadingContext(
    sliceFirstLine,
    contexts,
    opens,
    normalizedRange,
    slicedLines.get(sliceFirstLine) ?? "",
  );

  let markdownFirstLine = sliceFirstLine;
  let codeOpener: string | undefined;
  if (normalizedRange && contexts[sliceFirstLine] === "code"
    && (!opens[sliceFirstLine] || normalizedRange.from.ch > 0)) {
    let opening = sliceFirstLine;
    while (opening > 0 && contexts[opening] === "code" && !opens[opening]) opening--;
    const firstBodyLine = opening === sliceFirstLine ? opening + 1 : sliceFirstLine;
    const selectedCode = [];
    for (let line = firstBodyLine; line <= sliceLastLine && contexts[line] === "code" && !opens[line]; line++) {
      selectedCode.push({ line: stripCarriageReturn(fullLines[line]), from: selStart(line), to: selEnd(line) });
    }
    const resumed = resumeCodeFence(stripCarriageReturn(fullLines[opening]), selectedCode);
    if (resumed) {
      leadingContext = "text";
      markdownFirstLine = firstBodyLine;
      codeOpener = resumed.opener;
      resumed.lines.forEach((line, index) => slicedLines.set(firstBodyLine + index, line));
    }
  }

  const preAnchorLines: string[] = [];
  for (let line = markdownFirstLine; line <= sliceLastLine; line += 1) {
    const slotIndex = blockByOpenLine.get(line);
    if (slotIndex !== undefined) {
      preAnchorLines.push("", `<div data-vml-print="${token}-${slotIndex}"></div>`, "");
      line = includedBlocks[slotIndex].closeLine;
      continue;
    }
    preAnchorLines.push(slicedLines.get(line) ?? "");
  }

  // Prevent a non-frontmatter slice starting on a `---` thematic break from being misread as YAML frontmatter.
  if (
    !codeOpener && contexts[sliceFirstLine] !== "frontmatter"
    && preAnchorLines.length > 0
    && stripCarriageReturn(preAnchorLines[0] ?? "").trimEnd() === "---"
  ) {
    preAnchorLines.unshift("");
  }

  const isEmpty = includedBlocks.length === 0 && preAnchorLines.every((line) => line.trim() === "");
  if (codeOpener) preAnchorLines.unshift(codeOpener);
  const callouts = isEmpty ? [] : calloutImages(preAnchorLines);

  const slotAnchors: string[][] = includedBlocks.map(() => []);
  const outsideAnchors: ExportBlockAnchor[] = [];
  const seenIds = new Set<string>();

  for (const anchor of anchors) {
    if (!SAFE_BLOCK_ID.test(anchor.id)) {
      continue;
    }
    const startLine = Math.min(anchor.startLine, anchor.endLine);
    const endLine = Math.max(anchor.startLine, anchor.endLine);
    if (endLine < sliceFirstLine || startLine > sliceLastLine) {
      continue;
    }
    const key = anchor.id.toLowerCase();
    if (seenIds.has(key)) {
      continue;
    }
    seenIds.add(key);

    const overlapIndex = includedBlocks.findIndex(
      (block) => startLine <= block.closeLine && endLine >= block.openLine,
    );
    if (overlapIndex >= 0) {
      slotAnchors[overlapIndex].push(anchor.id);
    } else {
      outsideAnchors.push({
        id: anchor.id,
        startLine: Math.max(startLine, sliceFirstLine),
        endLine: Math.min(endLine, sliceLastLine),
      });
    }
  }

  const prefixByLine = new Map<number, string[]>();
  let topLevel: boolean[] = [];

  if (outsideAnchors.length > 0) {
    topLevel = scanMarkdownContainers(fullLines).topLevel;

    for (const anchor of outsideAnchors) {
      const span = `<span id="^${anchor.id}" class="blockid"></span>`;
      const trailingMarker = new RegExp(`(^|[ \\t])(\\^${escapeRegExp(anchor.id)})([ \\t]*\\r?)$`, "i");
      let placed = false;
      const from = Math.max(sliceFirstLine, anchor.startLine);
      const to = Math.min(sliceLastLine, anchor.endLine);
      for (let line = to; line >= from; line -= 1) {
        if (contexts[line] !== "text" || strippedCommentLines.has(line)) {
          continue;
        }
        const current = slicedLines.get(line);
        if (current !== undefined && trailingMarker.test(current)) {
          slicedLines.set(
            line,
            current.replace(
              trailingMarker,
              (_match, lead: string, rawMarker: string, trail: string) => `${lead}${span} ${rawMarker}${trail}`,
            ),
          );
          placed = true;
          break;
        }
      }
      if (!placed && from <= sliceLastLine) {
        const list = prefixByLine.get(from) ?? [];
        list.push(span);
        prefixByLine.set(from, list);
      }
    }
  }

  const outputLines: string[] = codeOpener ? [codeOpener] : [];
  for (let line = markdownFirstLine; line <= sliceLastLine; line += 1) {
    const slotIndex = blockByOpenLine.get(line);
    if (slotIndex !== undefined) {
      outputLines.push("", `<div data-vml-print="${token}-${slotIndex}"></div>`, "");
      line = includedBlocks[slotIndex].closeLine;
      continue;
    }
    let out = slicedLines.get(line) ?? "";
    const prefixSpans = prefixByLine.get(line);
    if (prefixSpans && prefixSpans.length > 0) {
      out = insertPrefixAnchors(
        out,
        prefixSpans,
        contexts[line] ?? "text",
        topLevel[line] ?? true,
        line > sliceFirstLine ? fullLines[line - 1] : undefined,
      );
    }
    outputLines.push(out);
  }

  if (
    contexts[sliceFirstLine] !== "frontmatter"
    && outputLines.length > 0
    && stripCarriageReturn(outputLines[0] ?? "").trimEnd() === "---"
  ) {
    outputLines.unshift("");
  }

  return {
    markdown: outputLines.join("\n"),
    blocks: includedBlocks,
    fullLines,
    slotAnchors,
    callouts,
    isEmpty,
    leadingContext,
  };
}

/** Whether exporting `source` (or its `range` slice) produces any non-whitespace content or layout block. */
export function hasExportableContent(source: string, range?: ExportRange): boolean {
  return !planStaticExport(source, "check", range ? { range } : undefined).isEmpty;
}

function emptyPlan(fullLines: string[]): StaticExportPlan {
  return {
    markdown: "",
    blocks: [],
    fullLines,
    slotAnchors: [],
    callouts: [],
    isEmpty: true,
    leadingContext: "text",
  };
}

function clampPoint(point: ExportPoint, fullLines: readonly string[]): ExportPoint {
  const maxLine = Math.max(0, fullLines.length - 1);
  const rawLine = Number.isFinite(point.line) ? Math.trunc(point.line) : 0;
  if (rawLine < 0) {
    return { line: 0, ch: 0 };
  }
  if (rawLine > maxLine) {
    return { line: maxLine, ch: stripCarriageReturn(fullLines[maxLine] ?? "").length };
  }
  const lineLen = stripCarriageReturn(fullLines[rawLine] ?? "").length;
  const rawCh = Number.isFinite(point.ch) ? Math.trunc(point.ch) : 0;
  return { line: rawLine, ch: Math.max(0, Math.min(lineLen, rawCh)) };
}

function comparePoints(a: ExportPoint, b: ExportPoint): number {
  return a.line !== b.line ? a.line - b.line : a.ch - b.ch;
}

function commentEndOffset(rawLine: string): number {
  const line = stripCarriageReturn(rawLine);
  const close = line.lastIndexOf("-->");
  return close >= 0 ? close + 3 : line.length;
}

function stripCarriageReturn(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

function computeLeadingContext(
  firstLine: number,
  contexts: readonly LineContext[],
  opens: readonly boolean[],
  normalizedRange: { from: ExportPoint; to: ExportPoint; lastIncludedLine: number } | null,
  slicedFirstLine: string,
): LineContext {
  const context = contexts[firstLine];
  if (!context || context === "text") {
    return "text";
  }
  if (!opens[firstLine]) {
    return context;
  }
  if (!normalizedRange || firstLine !== normalizedRange.from.line || normalizedRange.from.ch === 0) {
    return "text";
  }
  if (context === "frontmatter") {
    return "frontmatter";
  }
  const rescanned = scanMarkdownLines(["", slicedFirstLine])[1];
  return rescanned === context ? "text" : context;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function insertPrefixAnchors(
  line: string,
  spans: readonly string[],
  context: LineContext,
  isTopLevel: boolean,
  prevLine: string | undefined,
): string {
  const joined = spans.join("");
  const cr = line.endsWith("\r") ? "\r" : "";
  const stripped = cr ? line.slice(0, -1) : line;

  if (context === "text") {
    const listMatch = /^((?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)(.*)$/.exec(stripped);
    if (listMatch) {
      return `${listMatch[1]}${joined}${listMatch[2]}${cr}`;
    }
  }

  const quoteMatch = /^((?:[ \t]*>[ \t]?)+)(.*)$/.exec(stripped);
  if (quoteMatch) {
    const quotePrefix = quoteMatch[1];
    const rest = quoteMatch[2];
    const prevQuotePrefix = prevLine !== undefined ? /^((?:[ \t]*>[ \t]?)+)/.exec(prevLine)?.[1] : undefined;
    if (context === "text") {
      const specialBlock = rest.trim() === ""
        || /^\[![^\]]+\]/.test(rest)
        || /^\|/.test(rest)
        || /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(rest);
      if (specialBlock) {
        if (prevQuotePrefix) {
          return `${prevQuotePrefix}${joined}\n${prevQuotePrefix}\n${line}`;
        }
        return `${joined}\n\n${line}`;
      }
      const headingMatch = /^(#{1,6}[ \t]+)(.*)$/.exec(rest);
      if (headingMatch) {
        return `${quotePrefix}${headingMatch[1]}${joined}${headingMatch[2]}${cr}`;
      }
      return `${quotePrefix}${joined}${rest}${cr}`;
    }
    if (prevQuotePrefix) {
      return `${prevQuotePrefix}${joined}\n${prevQuotePrefix}\n${line}`;
    }
    return `${joined}\n\n${line}`;
  }

  if (!isTopLevel) {
    const indentMatch = /^([ \t]*)(.*)$/.exec(stripped);
    const indent = indentMatch?.[1] ?? "";
    const rest = indentMatch?.[2] ?? stripped;
    if (
      context === "text"
      && rest.trim() !== ""
      && !/^(?:\||#{1,6}(?:[ \t]|$))/.test(rest)
      && !/^([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(rest)
    ) {
      return `${indent}${joined}${rest}${cr}`;
    }
    return `${indent}${joined}\n${indent}\n${line}`;
  }

  return `${joined}\n\n${line}`;
}
