import { findV2Blocks, isDrawable, type V2Block } from "../format/v2.ts";
import { scanMarkdownContainers, scanMarkdownLines, type LineContext } from "./lineContext.ts";

/** What a top-level element of the export is, as far as page breaks go. */
export type PrintElementKind = "heading" | "float" | "layout-block" | "other";

/** A block-reference anchor (e.g. Better Export PDF's `^blockid`) located by source line range. */
export interface PrintBlockAnchor {
  id: string;
  startLine: number;
  endLine: number;
}

export interface PrintPlanResult {
  markdown: string;
  blocks: V2Block[];
  /** Block anchors whose source range overlaps a layout block and need to stay reachable. */
  slotAnchors: string[][];
}

export interface PrintBlockMetrics {
  hasWrap: boolean;
  isTextOnly: boolean;
  hasColumns: boolean;
  rowCount: number;
  heightPx: number;
  mediaHeightPx: number;
  textHeightPx: number;
  lineHeightPx: number;
  maxPreLines: number;
  textBlockCount: number;
  textOverflows: boolean;
  hasCompanionBody: boolean;
}

export type PrintBlockDisposition =
  | "keep-float"
  | "unfloat-flow"
  | "keep-columns"
  | "stack-columns"
  | "keep-block"
  | "break-rows"
  | "flow-text";

const SAFE_BLOCK_ID = /^[A-Za-z0-9-]+$/;

/** Whether a block-reference identifier is safe to emit inside an HTML `id` attribute. */
export function isSafeBlockId(id: string): boolean {
  return SAFE_BLOCK_ID.test(id);
}

const DISPOSITION_SAFETY: Record<PrintBlockDisposition, number> = {
  "keep-float": 0,
  "keep-columns": 0,
  "keep-block": 0,
  "break-rows": 1,
  "flow-text": 2,
  "stack-columns": 2,
  "unfloat-flow": 2,
};

/**
 * Which elements of the export a page break must not part from the next one:
 * - a heading right before a float or any non-floating layout block (keeping the heading with
 *   the first unit of kept, breakable, stacked, or flowed layout blocks);
 * - a float right before another float.
 */
export function keepWithNext(kinds: readonly PrintElementKind[]): boolean[] {
  return kinds.map((kind, index) => {
    const next = kinds[index + 1];
    if (kind === "heading") {
      return next === "float" || next === "layout-block";
    }
    return kind === "float" && next === "float";
  });
}

/**
 * Classifies a rendered layout block for paged print output.
 * Decides what should break or flow naturally before locking short compositions together.
 */
export function classifyPrintBlock(metrics: PrintBlockMetrics): PrintBlockDisposition {
  const lineHeight = Number.isFinite(metrics.lineHeightPx) && metrics.lineHeightPx > 0 ? metrics.lineHeightPx : 24;
  const shortTextBudget = Math.max(240, lineHeight * 12);

  if (metrics.hasWrap) {
    if (metrics.isTextOnly) {
      if (metrics.maxPreLines >= 14 || metrics.heightPx > shortTextBudget * 1.4 || metrics.textBlockCount >= 8) {
        return "unfloat-flow";
      }
      if (!metrics.hasCompanionBody && metrics.heightPx > shortTextBudget) {
        return "unfloat-flow";
      }
      return "keep-float";
    }
    if ((metrics.rowCount >= 2 && metrics.heightPx > 560) || metrics.heightPx > 780) {
      return "unfloat-flow";
    }
    return "keep-float";
  }

  if (metrics.hasColumns) {
    if (metrics.textOverflows || metrics.maxPreLines >= 14) {
      return "stack-columns";
    }
    const textDominates = metrics.mediaHeightPx > 0
      && metrics.textHeightPx > metrics.mediaHeightPx * 1.8
      && metrics.textHeightPx > 320;
    if (metrics.heightPx > 560 && (metrics.textHeightPx > shortTextBudget * 1.35 || metrics.textBlockCount >= 6 || textDominates)) {
      return "stack-columns";
    }
    return "keep-columns";
  }

  if (metrics.isTextOnly) {
    return metrics.heightPx <= shortTextBudget && metrics.maxPreLines < 12 ? "keep-block" : "flow-text";
  }

  return metrics.rowCount >= 2 ? "break-rows" : "keep-block";
}

/**
 * Classifies a block independently at wide and optional narrow reference widths,
 * selecting the safer (more breakable/flowed) disposition without mixing incompatible metrics.
 */
export function classifyPrintBlockAcrossWidths(
  wide: PrintBlockMetrics,
  narrow?: PrintBlockMetrics | null,
): PrintBlockDisposition {
  const wideDisposition = classifyPrintBlock(wide);
  if (!narrow) {
    return wideDisposition;
  }
  const narrowDisposition = classifyPrintBlock(narrow);
  return DISPOSITION_SAFETY[narrowDisposition] > DISPOSITION_SAFETY[wideDisposition]
    ? narrowDisposition
    : wideDisposition;
}

/**
 * Only the export copy gets placeholders (and preserved block anchors when present);
 * the vault's Markdown is never rewritten.
 */
export function printPlan(text: string, token: string, anchors: readonly PrintBlockAnchor[] = []): PrintPlanResult {
  const lines = text.split("\n");
  const blocks = findV2Blocks(lines).filter(isDrawable);
  const slotAnchors: string[][] = blocks.map(() => []);
  const outsideAnchors: PrintBlockAnchor[] = [];
  const seenIds = new Set<string>();

  for (const anchor of anchors) {
    if (!SAFE_BLOCK_ID.test(anchor.id)) {
      continue;
    }
    const key = anchor.id.toLowerCase();
    if (seenIds.has(key)) {
      continue;
    }
    seenIds.add(key);
    const startLine = Math.min(anchor.startLine, anchor.endLine);
    const endLine = Math.max(anchor.startLine, anchor.endLine);
    const overlapIndex = blocks.findIndex((block) => startLine <= block.closeLine && endLine >= block.openLine);
    if (overlapIndex >= 0) {
      slotAnchors[overlapIndex].push(anchor.id);
    } else {
      outsideAnchors.push({ id: anchor.id, startLine, endLine });
    }
  }

  const prefixByLine = new Map<number, string[]>();
  let contexts: LineContext[] = [];
  let topLevel: boolean[] = [];
  let originalLines: string[] = [];

  if (outsideAnchors.length > 0) {
    contexts = scanMarkdownLines(lines);
    topLevel = scanMarkdownContainers(lines).topLevel;
    originalLines = [...lines];

    for (const anchor of outsideAnchors) {
      const span = `<span id="^${anchor.id}" class="blockid"></span>`;
      const trailingMarker = new RegExp(`(^|[ \\t])(\\^${escapeRegExp(anchor.id)})([ \\t]*\\r?)$`, "i");
      let placed = false;
      const from = Math.max(0, anchor.startLine);
      const to = Math.min(lines.length - 1, anchor.endLine);
      for (let line = to; line >= from; line -= 1) {
        if (contexts[line] !== "text") {
          continue;
        }
        if (trailingMarker.test(lines[line])) {
          lines[line] = lines[line].replace(
            trailingMarker,
            (_match, lead: string, rawMarker: string, trail: string) => `${lead}${span} ${rawMarker}${trail}`,
          );
          placed = true;
          break;
        }
      }
      if (!placed && from < lines.length) {
        const list = prefixByLine.get(from) ?? [];
        list.push(span);
        prefixByLine.set(from, list);
      }
    }
  }

  // Splice layout placeholders and outside prefix anchors together from bottom to top.
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    lines.splice(block.openLine, block.closeLine - block.openLine + 1,
      "", `<div data-vml-print="${token}-${index}"></div>`, "");
  }

  const shiftedPrefixes = [...prefixByLine.entries()].sort((a, b) => b[0] - a[0]);
  for (const [originalLine, spans] of shiftedPrefixes) {
    const delta = blocks.reduce((offset, block) => (
      block.closeLine < originalLine ? offset + (3 - (block.closeLine - block.openLine + 1)) : offset
    ), 0);
    const targetLine = originalLine + delta;
    if (targetLine >= 0 && targetLine < lines.length) {
      lines[targetLine] = insertPrefixAnchors(
        lines[targetLine],
        spans,
        contexts[originalLine] ?? "text",
        topLevel[originalLine] ?? true,
        originalLine > 0 ? originalLines[originalLine - 1] : undefined,
      );
    }
  }

  return { markdown: lines.join("\n"), blocks, slotAnchors };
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

/**
 * Finds which indices in a top-level element list are lists influenced by an active preceding float,
 * stopping at clearing boundaries (`hr`, `pre`, or non-floating layouts).
 */
export function listIndicesBesideFloats(
  kinds: readonly ("float" | "list" | "clear" | "other")[],
): number[] {
  const result: number[] = [];
  let inFloatZone = false;
  for (let index = 0; index < kinds.length; index += 1) {
    const kind = kinds[index];
    if (kind === "float") {
      inFloatZone = true;
    } else if (kind === "clear") {
      inFloatZone = false;
    } else if (kind === "list" && inFloatZone) {
      result.push(index);
    }
  }
  return result;
}
