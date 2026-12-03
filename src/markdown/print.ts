import { isSafeBlockId, planStaticExport } from "../export/sourcePlan.ts";
import type { V2Block } from "../format/v2.ts";

export { isSafeBlockId };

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
  const plan = planStaticExport(text, token, { anchors, stripFrontmatter: false });
  return {
    markdown: plan.markdown,
    blocks: plan.blocks,
    slotAnchors: plan.slotAnchors,
  };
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
