import { MarkdownRenderChild, TFile, type App, type MarkdownPostProcessorContext } from "obsidian";

import type { ExportBlockAnchor, StaticExportHandle } from "../export/contract.ts";
import { isSafeBlockId } from "../export/sourcePlan.ts";
import { findV2Blocks, isDrawable } from "../format/v2.ts";
import { calloutImages } from "../layout/calloutImages.ts";
import { applyCalloutImageWidths } from "./calloutImages.ts";
import { isInsideStaticExport, renderPrintStaticExport } from "./staticExport.ts";

const rendering = new WeakSet<HTMLElement>();

/** PDF's postprocessor has no section offsets. Delegate whole-note print rendering to static export. */
export async function renderPrintLayouts(app: App, el: HTMLElement, ctx: MarkdownPostProcessorContext): Promise<void> {
  if (!el.matches(".markdown-preview-view") || !el.closest(".print")) {
    return;
  }
  if (isInsideStaticExport(el) || el.querySelector(":scope > .vml-static-content") !== null) {
    return;
  }
  for (let parent: HTMLElement | null = el; parent; parent = parent.parentElement) {
    if (rendering.has(parent)) {
      return;
    }
  }
  rendering.add(el);
  let lifecycle: MarkdownRenderChild | null = null;
  let handle: StaticExportHandle | null = null;
  try {
    const file = app.vault.getAbstractFileByPath(ctx.sourcePath);
    if (!(file instanceof TFile)) {
      rendering.delete(el);
      return;
    }
    const text = await app.vault.cachedRead(file);
    const lines = text.split("\n");
    if (!findV2Blocks(lines).some(isDrawable)) {
      const callouts = calloutImages(lines);
      if (callouts.some((source) => source.images.some((image) => image.width !== null))) {
        applyCalloutImageWidths(app, el, ctx.sourcePath, callouts);
      }
      rendering.delete(el);
      return;
    }

    // Keep Obsidian's optional filename title (never a body heading) and any visible host metadata container.
    const preserved: HTMLElement[] = [];
    const title = el.querySelector<HTMLElement>(":scope > h1:not([data-heading])");
    if (title) preserved.push(title);
    const metadata = el.querySelector<HTMLElement>(":scope > .metadata-container");
    if (metadata && el.win.getComputedStyle(metadata).display !== "none") {
      preserved.push(metadata);
    }
    const anchors = collectExistingAnchors(app, file, el);

    lifecycle = new MarkdownRenderChild(el);
    ctx.addChild(lifecycle);
    handle = renderPrintStaticExport(app, {
      source: text,
      sourcePath: ctx.sourcePath,
      container: el,
      mode: "paged",
      anchors,
    }, { allowDetachedContainer: true });
    const activeHandle = handle;
    if (typeof lifecycle.register === "function") {
      lifecycle.register(() => {
        activeHandle.dispose();
        rendering.delete(el);
      });
    }

    await activeHandle.ready;

    const content = Array.from(el.children)
      .reverse()
      .find((node): node is HTMLElement => node.hasClass("vml-static-content"));
    if (content) {
      el.replaceChildren(...preserved, content);
    }
  } catch (error) {
    handle?.dispose();
    lifecycle?.unload();
    rendering.delete(el);
    throw error;
  }
}

/** Collect block-id anchors injected by exporters such as Better Export PDF before rebuilding content. */
function collectExistingAnchors(app: App, file: TFile, el: HTMLElement): ExportBlockAnchor[] {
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
  const result: ExportBlockAnchor[] = [];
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
