import { MarkdownRenderChild, MarkdownRenderer, TFile, type App, type MarkdownPostProcessorContext } from "obsidian";

import {
  classifyPrintBlockAcrossWidths,
  isSafeBlockId,
  keepWithNext,
  listIndicesBesideFloats,
  printPlan,
  type PrintBlockAnchor,
  type PrintBlockMetrics,
  type PrintElementKind,
} from "../markdown/print.ts";
import { hasTextColumns, isTextOnly, modelFromBlock, type LayoutModel } from "../layout/model.ts";
import { effectiveWrapSkips } from "../layout/floatOrder.ts";
import { markCaptions, numbered, refContextOf } from "./crossrefView.ts";
import { applySizing, renderLayout } from "./layoutView.ts";
import { blockWarning } from "./messages.ts";
import { calloutImages } from "../layout/calloutImages.ts";
import { applyCalloutImageWidths } from "./calloutImages.ts";
import { wrapPrintLists } from "./readingLists.ts";

const rendering = new WeakSet<HTMLElement>();
const NARROW_REFERENCE_THRESHOLD_PX = 680;

interface RenderedPrintEntry {
  blockIndex: number;
  slot: HTMLElement;
  root: HTMLElement;
  model: LayoutModel;
  unfloated: boolean;
}

/** PDF's postprocessor has no section offsets. Render its whole note once, with layout slots. */
export async function renderPrintLayouts(app: App, el: HTMLElement, ctx: MarkdownPostProcessorContext): Promise<void> {
  if (!el.matches(".markdown-preview-view") || !el.closest(".print")) {
    return;
  }
  for (let parent: HTMLElement | null = el; parent; parent = parent.parentElement) {
    if (rendering.has(parent)) {
      return;
    }
  }
  rendering.add(el);
  let content: HTMLElement | null = null;
  let child: MarkdownRenderChild | null = null;
  try {
    const file = app.vault.getAbstractFileByPath(ctx.sourcePath);
    if (!(file instanceof TFile)) {
      rendering.delete(el);
      return;
    }
    const text = await app.vault.cachedRead(file);
    const lines = text.split("\n");
    const callouts = calloutImages(lines);
    const hasCalloutWidths = callouts.some((source) => source.images.some((image) => image.width !== null));
    const token = crypto.randomUUID();
    const anchors = collectExistingAnchors(app, file, el);
    const plan = printPlan(text, token, anchors);

    if (plan.blocks.length === 0) {
      if (hasCalloutWidths) {
        applyCalloutImageWidths(app, el, ctx.sourcePath, callouts);
      }
      rendering.delete(el);
      return;
    }

    child = new MarkdownRenderChild(el);
    ctx.addChild(child);
    // Keep Obsidian's optional filename title (never a body heading) and any visible host metadata container.
    const preserved: HTMLElement[] = [];
    const title = el.querySelector<HTMLElement>(":scope > h1:not([data-heading])");
    if (title) preserved.push(title);
    const metadata = el.querySelector<HTMLElement>(":scope > .metadata-container");
    if (metadata && el.win.getComputedStyle(metadata).display !== "none") {
      preserved.push(metadata);
    }

    content = el.createDiv({ cls: "vml-print-content" });
    const refs = refContextOf(text);
    // Export has no section offsets, so crossref's normal postprocessor cannot number the body.
    // Number before rendering, including TeX labels: leaving them to MathJax causes duplicate labels.
    await MarkdownRenderer.render(app, numbered(plan.markdown, refs), content, ctx.sourcePath, child);
    markCaptions(content, plan.markdown);

    const tasks: Promise<void>[] = [];
    const skips = effectiveWrapSkips(lines, plan.blocks);
    const entries: RenderedPrintEntry[] = [];
    plan.blocks.forEach((block, index) => {
      const slot = content!.querySelector<HTMLElement>(`[data-vml-print="${token}-${index}"]`);
      if (!slot) {
        return;
      }
      for (const id of plan.slotAnchors[index] ?? []) {
        slot.createSpan({ cls: "blockid", attr: { id: `^${id}` } });
      }
      const model = modelFromBlock(block);
      const root = renderLayout(slot, {
        app,
        sourcePath: ctx.sourcePath,
        model,
        effectiveSkip: skips[index] ?? null,
        editable: false,
        warning: blockWarning(block),
        component: child!,
        refs,
        renderTasks: tasks,
        print: true,
      });
      entries.push({ blockIndex: index, slot, root, model, unfloated: false });
    });

    // Finalize all asynchronous Markdown, diagrams, images, videos and target-document fonts
    // before measuring geometry or assigning pagination classes.
    const settled = await Promise.allSettled(tasks);
    for (const outcome of settled) {
      if (outcome.status === "rejected") {
        console.error("Adjustable Media: print layout task failed", outcome.reason);
      }
    }
    await waitForPrintMedia(content);
    await waitForFonts(el.doc);

    for (const entry of entries) {
      applySizing(entry.root, entry.model);
    }

    finalizePrintPagination(content, entries, lines, plan.blocks);
    wrapAdjacentPrintLists(content);
    applyPrintKeepWithNext(content);
    applyCalloutImageWidths(app, content, ctx.sourcePath, callouts);
    el.replaceChildren(...preserved, content);
  } catch (error) {
    content?.remove();
    child?.unload();
    rendering.delete(el);
    throw error;
  }
}

/** Collect block-id anchors injected by exporters such as Better Export PDF before rebuilding content. */
function collectExistingAnchors(app: App, file: TFile, el: HTMLElement): PrintBlockAnchor[] {
  const existingByLower = new Map<string, string>();
  for (const node of Array.from(el.querySelectorAll<HTMLElement>("span.blockid[id]"))) {
    const domId = node.id.replace(/^\^/, "");
    if (!domId || !isSafeBlockId(domId)) {
      continue;
    }
    const lower = domId.toLowerCase();
    if (!existingByLower.has(lower)) {
      existingByLower.set(lower, domId);
    }
  }
  if (existingByLower.size === 0) {
    return [];
  }
  const blocks = app.metadataCache.getFileCache(file)?.blocks;
  if (!blocks) {
    return [];
  }
  const result: PrintBlockAnchor[] = [];
  for (const block of Object.values(blocks)) {
    const domId = existingByLower.get(block.id.toLowerCase());
    if (domId) {
      result.push({
        id: domId,
        startLine: block.position.start.line,
        endLine: block.position.end.line,
      });
    }
  }
  return result;
}

async function waitForPrintMedia(content: HTMLElement): Promise<void> {
  const win = content.win;
  const imgTasks = Array.from(content.querySelectorAll<HTMLImageElement>("img"), (img) => new Promise<void>((resolve) => {
    const needsDecode = (): boolean => img.naturalWidth > 0 && typeof img.decode === "function";
    if (img.complete && !needsDecode()) {
      resolve();
      return;
    }
    let finished = false;
    let timer = 0;
    const onLoadOrError = (): void => {
      img.removeEventListener("load", onLoadOrError);
      img.removeEventListener("error", onLoadOrError);
      decodeThenDone();
    };
    const done = (): void => {
      if (finished) return;
      finished = true;
      if (timer) {
        win.clearTimeout(timer);
        timer = 0;
      }
      img.removeEventListener("load", onLoadOrError);
      img.removeEventListener("error", onLoadOrError);
      resolve();
    };
    const decodeThenDone = (): void => {
      if (finished) return;
      if (needsDecode()) {
        try {
          void img.decode().catch(() => {}).finally(done);
        } catch {
          done();
        }
      } else {
        done();
      }
    };
    // One shared deadline covers both network load and image decode.
    timer = win.setTimeout(done, 5000);
    if (img.complete) {
      decodeThenDone();
      return;
    }
    img.addEventListener("load", onLoadOrError);
    img.addEventListener("error", onLoadOrError);
  }));

  const videoTasks = Array.from(content.querySelectorAll<HTMLVideoElement>("video"), (video) => new Promise<void>((resolve) => {
    if (video.readyState >= 1 || video.error != null || video.networkState === 3) {
      resolve();
      return;
    }
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      win.clearTimeout(timer);
      video.removeEventListener("loadedmetadata", finish);
      video.removeEventListener("error", finish);
      resolve();
    };
    const timer = win.setTimeout(finish, 3000);
    video.addEventListener("loadedmetadata", finish);
    video.addEventListener("error", finish);
  }));

  await Promise.all([...imgTasks, ...videoTasks]);
}

async function waitForFonts(doc: Document): Promise<void> {
  const win = doc.defaultView;
  if (!win || !doc.fonts) {
    return;
  }
  let timer = 0;
  try {
    await Promise.race([
      doc.fonts.ready.catch(() => {}),
      new Promise<void>((resolve) => {
        timer = win.setTimeout(resolve, 2000);
      }),
    ]);
  } finally {
    if (timer) {
      win.clearTimeout(timer);
    }
  }
}

/**
 * Classifies rendered print blocks after media and fonts settle, downgrading heavy floats and
 * oversized side-by-side columns to normal document flow so Chromium does not produce blank pages
 * or clipped multi-page flex columns.
 */
function finalizePrintPagination(
  content: HTMLElement,
  entries: readonly RenderedPrintEntry[],
  lines: readonly string[],
  blocks: ReturnType<typeof printPlan>["blocks"],
): void {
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
  for (const entry of entries) {
    const disposition = classifyPrintBlockAcrossWidths(wideMetricsMap.get(entry)!, narrowMetricsMap.get(entry));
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

/** Splits only top-level lists adjacent to surviving print floats so items past the float bottom regain full width. */
function wrapAdjacentPrintLists(content: HTMLElement): void {
  if (!content.querySelector(".vml-layout--wrap")) {
    return;
  }
  const children = Array.from(content.children).filter((el): el is HTMLElement => el.nodeType === 1);
  const kinds = children.map((el): "float" | "list" | "clear" | "other" => {
    if (el.hasAttribute("data-vml-print")) {
      return el.querySelector(":scope > .vml-layout--wrap") ? "float" : "clear";
    }
    if (el.tagName === "HR" || el.tagName === "PRE") {
      return "clear";
    }
    if (el.tagName === "UL" || el.tagName === "OL" || (el.tagName === "BLOCKQUOTE" && el.querySelector(":scope > ul, :scope > ol"))) {
      return "list";
    }
    return "other";
  });
  const targets: HTMLElement[] = [];
  for (const index of listIndicesBesideFloats(kinds)) {
    const el = children[index];
    if (el.tagName === "UL" || el.tagName === "OL") {
      targets.push(el);
    } else {
      targets.push(...Array.from(el.querySelectorAll<HTMLElement>(":scope > ul, :scope > ol")));
    }
  }
  if (targets.length > 0) {
    wrapPrintLists(targets);
  }
}

/**
 * Binds preceding headings to floats and non-floating layout blocks (keeping a heading with the
 * first unit of kept, breakable, stacked, or flowed blocks), and binds adjacent floats together,
 * only after pagination classification has settled.
 */
function applyPrintKeepWithNext(content: HTMLElement): void {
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
