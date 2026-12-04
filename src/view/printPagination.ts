import type { V2Block } from "../format/v2.ts";
import { effectiveWrapSkips } from "../layout/floatOrder.ts";
import { hasTextColumns, isTextOnly, type LayoutModel } from "../layout/model.ts";
import {
  classifyPrintBlockAcrossWidths,
  keepWithNext,
  type PrintBlockDisposition,
  type PrintBlockMetrics,
  type PrintElementKind,
} from "../markdown/print.ts";
import { applySizing } from "./layoutView.ts";

const NARROW_REFERENCE_THRESHOLD_PX = 680;

export interface RenderedPrintEntry {
  blockIndex: number;
  slot: HTMLElement;
  root: HTMLElement;
  model: LayoutModel;
  unfloated: boolean;
}

/** Structured per-block pagination outcome distinguishing genuine downgrades from ordinary flow. */
export interface PrintPaginationReport {
  readonly totalLayouts: number;
  readonly unfloated: HTMLElement[];
  readonly stacked: HTMLElement[];
  readonly breakable: HTMLElement[];
  readonly kept: HTMLElement[];
}

/**
 * Classifies rendered paged-export blocks after media and fonts settle, downgrading heavy floats and
 * oversized side-by-side columns to normal document flow so Chromium does not produce blank pages
 * or clipped multi-page flex columns.
 */
export function finalizePrintPagination(
  content: HTMLElement,
  entries: readonly RenderedPrintEntry[],
  lines: readonly string[],
  blocks: readonly V2Block[],
): PrintPaginationReport {
  const win = content.win;
  const contentStyle = win.getComputedStyle(content);
  const fontSize = parseFloat(contentStyle.fontSize) || 16;
  const parsedLine = parseFloat(contentStyle.lineHeight);
  const lineHeightPx = Number.isFinite(parsedLine) && parsedLine > 0 ? parsedLine : fontSize * 1.5;

  const wideMetricsMap = new Map<RenderedPrintEntry, PrintBlockMetrics>();
  const narrowMetricsMap = new Map<RenderedPrintEntry, PrintBlockMetrics>();
  for (const entry of entries) {
    wideMetricsMap.set(entry, measurePrintEntry(entry, content, lineHeightPx));
  }

  // Hidden native print windows can be wider than A4 text measure (~600px). Re-measure candidate
  // text-bearing layouts at a conservative narrow width and classify each width independently.
  const candidates = entries.filter((entry) => hasTextColumns(entry.model) || isTextOnly(entry.model));
  if (candidates.length > 0 && content.getBoundingClientRect().width > NARROW_REFERENCE_THRESHOLD_PX) {
    content.addClass("vml-print-measure-narrow");
    try {
      for (const entry of candidates) {
        narrowMetricsMap.set(entry, measurePrintEntry(entry, content, lineHeightPx));
      }
    } finally {
      content.removeClass("vml-print-measure-narrow");
    }
  }

  const applyUnfloat = (entry: RenderedPrintEntry): void => {
    entry.unfloated = true;
    entry.slot.querySelector(":scope > .vml-wrap-skip")?.remove();
    entry.slot.removeClass("vml-print-float");
    entry.root.removeClass(
      "vml-layout--wrap",
      "vml-layout--wrap-left",
      "vml-layout--wrap-right",
      "vml-layout--sized",
      "vml-layout--positioned",
    );
    entry.root.setCssProps({ "--vml-block-width": "", "--vml-frame-offset": "" });
    entry.root.addClass("vml-print-flow");
    applySizing(entry.root, { ...entry.model, wrap: null, skip: null, width: null, frameWidth: null, align: null, frameOffset: null });
  };

  let anyUnfloated = false;
  const finalDispositions = new Map<RenderedPrintEntry, PrintBlockDisposition>();
  for (const entry of entries) {
    const disposition = classifyPrintBlockAcrossWidths(wideMetricsMap.get(entry)!, narrowMetricsMap.get(entry));
    finalDispositions.set(entry, disposition);
    if (disposition === "unfloat-flow") {
      anyUnfloated = true;
      applyUnfloat(entry);
    } else if (disposition === "stack-columns") {
      entry.root.removeClass("vml-layout--columns", "vml-layout--valign-center", "vml-layout--valign-bottom");
      entry.root.addClass("vml-print-stacked");
      const media = entry.root.querySelector<HTMLElement>(":scope > .vml-layout__media");
      const caption = entry.root.querySelector<HTMLElement>(":scope > .vml-layout__caption");
      if (media && caption) {
        media.after(caption);
      }
      applySizing(entry.root, { ...entry.model, frameWidth: null, align: null, frameOffset: null });
    } else if (disposition === "keep-float") {
      entry.slot.addClass("vml-print-float");
    } else if (disposition === "keep-columns" || disposition === "keep-block") {
      entry.root.addClass("vml-print-keep-together");
    } else if (disposition === "break-rows") {
      entry.root.addClass("vml-print-breakable");
    } else {
      entry.root.addClass("vml-print-flow");
    }
  }

  if (anyUnfloated) {
    // Re-evaluate surviving floats whose companion body may have been cleared by a newly unfloated neighbor.
    let recheck = true;
    while (recheck) {
      recheck = false;
      for (const entry of entries) {
        if (entry.unfloated || entry.model.wrap === null) {
          continue;
        }
        const companion = hasCompanionBodyAfter(entry.slot, content);
        const wide = wideMetricsMap.get(entry)!;
        if (companion === wide.hasCompanionBody) {
          continue;
        }
        const nextWide = { ...wide, hasCompanionBody: companion };
        wideMetricsMap.set(entry, nextWide);
        const narrow = narrowMetricsMap.get(entry);
        const nextNarrow = narrow ? { ...narrow, hasCompanionBody: companion } : undefined;
        if (nextNarrow) {
          narrowMetricsMap.set(entry, nextNarrow);
        }
        if (classifyPrintBlockAcrossWidths(nextWide, nextNarrow) === "unfloat-flow") {
          applyUnfloat(entry);
          finalDispositions.set(entry, "unfloat-flow");
          recheck = true;
        }
      }
    }

    const surviving = entries.filter((entry) => !entry.unfloated);
    const survivingBlocks = surviving.map((entry) => blocks[entry.blockIndex]);
    const recalculated = effectiveWrapSkips(lines, survivingBlocks);
    surviving.forEach((entry, idx) => {
      if (entry.model.wrap === null) {
        return;
      }
      const nextSkip = recalculated[idx] ?? null;
      const existing = entry.slot.querySelector<HTMLElement>(":scope > .vml-wrap-skip");
      if (nextSkip !== null && nextSkip > 0) {
        const spacer = existing ?? entry.slot.createDiv({ cls: `vml-wrap-skip vml-wrap-skip--${entry.model.wrap}` });
        if (!existing) {
          entry.slot.insertBefore(spacer, entry.root);
        }
        spacer.setCssProps({ "--vml-skip": String(nextSkip) });
      } else {
        existing?.remove();
      }
    });
  }

  const unfloated: HTMLElement[] = [];
  const stacked: HTMLElement[] = [];
  const breakable: HTMLElement[] = [];
  const kept: HTMLElement[] = [];
  for (const entry of entries) {
    const disposition = finalDispositions.get(entry);
    if (disposition === "unfloat-flow") {
      unfloated.push(entry.root);
    } else if (disposition === "stack-columns") {
      stacked.push(entry.root);
    } else if (disposition === "break-rows" || disposition === "flow-text") {
      breakable.push(entry.root);
    } else {
      kept.push(entry.root);
    }
  }
  return {
    totalLayouts: entries.length,
    unfloated,
    stacked,
    breakable,
    kept,
  };
}

/**
 * Binds preceding headings to floats and non-floating layout blocks (keeping a heading with the
 * first unit of kept, breakable, stacked, or flowed blocks), and binds adjacent floats together,
 * only after pagination classification has settled.
 */
export function applyPrintKeepWithNext(content: HTMLElement): void {
  const children = Array.from(content.children);
  const kinds = children.map((child): PrintElementKind => {
    if (child.hasAttribute("data-vml-print")) {
      if (child.querySelector(":scope > .vml-layout--wrap")) return "float";
      return "layout-block";
    }
    return /^H[1-6]$/.test(child.tagName) ? "heading" : "other";
  });
  keepWithNext(kinds).forEach((keep, index) => {
    children[index]?.toggleClass("vml-print-keep-with-next", keep);
  });
}

function measurePrintEntry(entry: RenderedPrintEntry, content: HTMLElement, lineHeightPx: number): PrintBlockMetrics {
  const { root, slot, model } = entry;
  const heightPx = root.getBoundingClientRect().height;
  const mediaEl = root.querySelector<HTMLElement>(":scope > .vml-layout__media");
  const mediaHeightPx = mediaEl ? mediaEl.getBoundingClientRect().height : 0;
  const textEls = Array.from(root.querySelectorAll<HTMLElement>(":scope > .vml-layout__text"));
  const textHeightPx = textEls.reduce((max, el) => Math.max(max, el.getBoundingClientRect().height), 0);
  const hasHorizontalOverflow = (el: HTMLElement): boolean =>
    el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 4;
  const textOverflows = textEls.some((el) => (
    hasHorizontalOverflow(el)
    || Array.from(el.querySelectorAll<HTMLElement>("pre, table")).some(
      (child) => hasHorizontalOverflow(child) || (el.clientWidth > 0 && child.scrollWidth > el.clientWidth + 4),
    )
  ));
  const preBlocks = Array.from(root.querySelectorAll<HTMLElement>("pre"));
  const maxPreLines = preBlocks.reduce((max, pre) => {
    const raw = (pre.textContent ?? "").replace(/\n$/, "");
    const count = raw ? raw.split("\n").length : 0;
    return Math.max(max, count);
  }, 0);
  const textBlockCount = textEls.reduce((sum, el) => (
    sum + el.querySelectorAll("p, li, pre, table, blockquote, .callout, h1, h2, h3, h4, h5, h6").length
  ), 0);

  return {
    hasWrap: model.wrap !== null,
    isTextOnly: isTextOnly(model),
    hasColumns: hasTextColumns(model),
    rowCount: model.rows.length,
    heightPx,
    mediaHeightPx,
    textHeightPx,
    lineHeightPx,
    maxPreLines,
    textBlockCount,
    textOverflows,
    hasCompanionBody: hasCompanionBodyAfter(slot, content),
  };
}

function hasCompanionBodyAfter(slot: HTMLElement, content: HTMLElement): boolean {
  const children = Array.from(content.children);
  const start = children.indexOf(slot);
  if (start < 0) {
    return false;
  }
  for (let index = start + 1; index < children.length; index += 1) {
    const el = children[index];
    if (el.tagName === "HR" || el.tagName === "PRE" || /^H[1-6]$/.test(el.tagName)) {
      return false;
    }
    if (el.hasAttribute("data-vml-print")) {
      if (el.querySelector(":scope > .vml-layout--wrap")) {
        continue;
      }
      return false;
    }
    if ((el.textContent ?? "").trim().length > 0) {
      return true;
    }
  }
  return false;
}
