import { MarkdownRenderer, type App, type Component } from "obsidian";

import { DEFAULT_COLUMN_GAP, DEFAULT_ROW_HEIGHT, pdfRegion, pdfRegionSize, type Align, type CaptionSettings, type TextSide } from "../format/v2.ts";
import { effectiveFrameWidth, effectiveWidth, frameOffset, hasTextColumns, initialImageFrame, isTextOnly, rowOffset, shownCaption, webHeight, type LayoutItem, type LayoutModel, type LayoutRow } from "../layout/model.ts";
import { multiRowGeometry, normalizeFlexGrows } from "../layout/rowGeometry.ts";
import { markCaptions, numbered, numberTextNodes, type RefContext } from "./crossrefView.ts";
import { canonicalMediaKey } from "../layout/mediaUrl.ts";
import { setBounded } from "../layout/viewProjection.ts";
import { resolveMedia } from "./media.ts";
import { isolateMediaControls } from "./mediaControls.ts";
import { liveMediaUrl, trackLiveMedia } from "./mediaRefresh.ts";
import { videoPreviewUrl } from "./videoSource.ts";
import { t } from "./messages.ts";
import { splitTextColumns } from "../markdown/textColumns.ts";
import { renderExcalidraw, renderExcalidrawMarkdown } from "./excalidraw.ts";
import { renderPdfRegion } from "./pdfRegion.ts";
import { renderWebFrame, renderWebLink } from "./webEmbed.ts";

export interface LayoutViewOptions {
  app: App;
  sourcePath: string;
  model: LayoutModel;
  /** Spacer height after an adjacent opposite-side float; the stored skip remains absolute. */
  effectiveSkip?: number | null;
  /** Rows to show; a reading-view section may hold only some of the block's rows. Defaults to all. */
  rowIndices?: number[];
  editable: boolean;
  warning: string | null;
  /** Owns what Obsidian draws for the text beside the media; without it that text is left out, and captions are plain text. */
  component?: Component;
  /** The note's numbered figures, tables and equations, for the layout's text and captions. */
  refs?: RefContext;
  /** Export waits for the Markdown inside the layout before printing. */
  renderTasks?: Promise<void>[];
  /** Static export renders web embeds as offline link cards unless `renderWebEmbeds` is enabled. */
  staticExport?: boolean;
  /** When true together with `staticExport`, render live web iframes / native web embeds (used by PNG export & preview). */
  renderWebEmbeds?: boolean;
  /** When true, video elements request `preload="auto"` at creation time so first frames decode promptly. */
  waitForVideoFrames?: boolean;
  /** Optional abort signal to cancel pending async diagram/Markdown render waits cleanly. */
  signal?: AbortSignal;
  /** Live Preview draws visible crops and uses the source rectangle for offscreen measurements. */
  pdfRegions?: "visible" | "measure";
}

interface MediaSize {
  width: number;
  height: number;
}

/**
 * Sizes of the media drawn so far, by URL. Drawn again (after an edit, or when a layout scrolls back
 * into view), an image gets its size up front, so the layout, and the text wrapping around it, do
 * not change shape once it has loaded.
 */
const mediaSizes = new Map<string, MediaSize>();
/** Enough for every image of a long session's notes; the oldest go first. */
const MAX_MEDIA_SIZES = 500;
const diagramSizes = new Map<string, MediaSize>();
const diagramMeasurements = new WeakMap<HTMLElement, MediaSize>();
/** Maps each media element to its canonical cache key (avoiding `#t=0.001` video fragment mismatches). */
const mediaKeys = new WeakMap<HTMLElement, string>();
/** Latest model row rendered or previewed on each `.vml-row` element, for async media updates. */
const rowModels = new WeakMap<HTMLElement, LayoutRow>();
const pendingLayouts = new WeakSet<HTMLElement>();
const failedLayouts = new WeakSet<HTMLElement>();

let altCaptionSetting: () => boolean = () => false;
let layoutAlign: Align = "left";

export function setDefaultLayoutAlign(align: Align): boolean {
  const changed = layoutAlign !== align;
  layoutAlign = align;
  return changed;
}

export function defaultLayoutAlign(): Align {
  return layoutAlign;
}

export function setAltCaptions(setting: () => boolean): void {
  altCaptionSetting = setting;
}

/** Whether items without a caption of their own show their embed's description. */
export function altCaptions(): boolean {
  return altCaptionSetting();
}

/** What layouts are drawn with beyond their source: numbers and display settings. */
export function drawnSignature(refs: RefContext | undefined): string {
  const numbers = refs ? `${refs.language} ${refs.index.signature}` : "";
  return numbers + (altCaptionSetting() ? " alt" : "") + ` align:${layoutAlign}`;
}

/** Creating the root does not mean its asynchronous Markdown has finished. */
export function layoutRenderState(root: HTMLElement): "pending" | "failed" | "rendered" {
  return pendingLayouts.has(root) ? "pending" : failedLayouts.has(root) ? "failed" : "rendered";
}

export function layoutIsRendered(root: HTMLElement): boolean { return layoutRenderState(root) === "rendered"; }

/** Drops cached dimensions for a vault attachment so subsequent renders measure fresh pixels. */
export function invalidateMediaSize(filePath: string): void {
  mediaSizes.delete(canonicalMediaKey("", filePath));
}

/**
 * Draws a layout model. Shared by reading view and live preview; it never writes to the note.
 *
 * Multi-item rows share one height. Without explicit column weights each item's share follows its
 * media's aspect ratio, so every image fills its cell without cropping; with weights the media is
 * fitted inside its cell. Single-item rows use the row's width share, else the size written in the
 * embed, else the media's natural size capped at the container width.
 *
 * A wrapped layout floats to its side of `container`, and the text after it wraps around it
 * (docs/DESIGN.md, section 4). One that starts some lines further down floats below an empty,
 * zero-width float that high, which leaves those lines their full width.
 *
 * Text written in the block goes in columns beside the media, drawn by Obsidian like the rest of
 * the note; the media keep the block's width in a column between them. A layout without media is its
 * text alone, at the block's width, and floats like media.
 */
export function renderLayout(container: HTMLElement, options: LayoutViewOptions): HTMLElement {
  const renderTasks = options.renderTasks;
  const tasks: Promise<void>[] = [];
  options = { ...options, renderTasks: tasks };
  const { model } = options;
  const rowIndices = options.rowIndices ?? model.rows.map((_row, index) => index);
  const skipLines = options.effectiveSkip === undefined ? model.skip : options.effectiveSkip;
  if (model.wrap !== null && skipLines !== null && skipLines > 0 && (isTextOnly(model) || rowIndices.includes(0))) {
    const skip = container.createDiv({ cls: `vml-wrap-skip vml-wrap-skip--${model.wrap}` });
    skip.setCssProps({ "--vml-skip": String(skipLines) });
  }

  const root = container.createDiv({ cls: "vml-layout" });
  root.toggleClass("vml-layout--readonly", !options.editable);
  if (model.wrap !== null) {
    root.addClass("vml-layout--wrap", `vml-layout--wrap-${model.wrap}`);
  }
  const columns = hasTextColumns(model);
  const sideOutline = !options.staticExport && !columns && model.rows.length > 0;
  root.toggleClass("vml-layout--columns", columns);
  root.toggleClass("vml-layout--text-only", isTextOnly(model));
  if (sideOutline) root.addClass("vml-layout--side-outline");
  if (columns && model.valign !== null) {
    root.addClass(`vml-layout--valign-${model.valign}`);
  }
  if (model.textAlign !== null) {
    root.addClass(`vml-layout--text-${model.textAlign}`);
  }
  if (model.size !== null) {
    root.addClass("vml-layout--text-sized");
    root.setCssProps({ "--vml-text-size": String(model.size) });
  }
  if (isTextOnly(model) && model.cols !== null) {
    root.addClass("vml-layout--multicol");
    root.setCssProps({ "--vml-cols": String(model.cols), "--vml-gap": `${model.gap ?? DEFAULT_COLUMN_GAP}em` });
  }
  if (model.text.left !== null) {
    renderText(root, "left", model.text.left, options);
  }
  const media = columns ? root.createDiv({ cls: "vml-layout__media" }) : root;
  if (options.warning) {
    media.createDiv({ cls: "vml-layout__warning", text: options.warning });
  }

  for (const rowIndex of rowIndices) {
    const row = model.rows[rowIndex];
    if (row) {
      renderRow(media, row, rowIndex, options);
    }
  }
  if (model.text.right !== null) {
    renderText(root, "right", model.text.right, options);
  }
  if (model.caption && model.rows.length > 0) {
    root.addClass("vml-layout--captioned");
    renderCaption(root, "vml-layout__caption", model.caption, options);
  }
  if (sideOutline) {
    const outline = root.createSvg("svg", { cls: "vml-layout__outline", attr: { "aria-hidden": "true" } });
    outline.createSvg("rect");
  }
  applySizing(root, model);
  renderTasks?.push(...tasks);
  if (tasks.length > 0) {
    pendingLayouts.add(root);
    const finished = (): void => {
      pendingLayouts.delete(root);
      root.dispatchEvent(new (root.win as Window & typeof window).Event("vml-layout-rendered", { bubbles: true }));
    };
    void Promise.all(tasks).then(finished, (error: unknown) => {
      failedLayouts.add(root);
      console.error("Adjustable Media: layout Markdown could not be rendered", error);
      finished();
    });
  }
  return root;
}

function renderText(root: HTMLElement, side: TextSide, markdown: string, options: LayoutViewOptions): void {
  const el = root.createDiv({ cls: `vml-layout__text vml-layout__text--${side} markdown-rendered`, attr: { "data-side": side } });
  if (isTextOnly(options.model)) {
    const { columns, overflow } = splitTextColumns(markdown);
    if (overflow) root.createDiv({ cls: "vml-layout__warning", text: t("textColumnsOverflow") });
    if (columns.length > 1) {
      el.addClass("vml-layout__text--manual");
      root.setCssProps({ "--vml-cols": String(columns.length), "--vml-gap": `${options.model.gap ?? DEFAULT_COLUMN_GAP}em` });
      for (const column of columns) {
        const part = el.createDiv({ cls: "vml-text-column markdown-rendered", attr: { "data-source-from": String(column.from), "data-source-to": String(column.to) } });
        renderMarkdown(part, column.markdown, options);
      }
      return;
    }
  }
  renderMarkdown(el, markdown, options);
}

/** Draws Markdown with its numbers into `el`, captions and figures marked; without a component, nothing. */
function renderMarkdown(el: HTMLElement, markdown: string, options: LayoutViewOptions, rendered?: () => void | Promise<void>): boolean {
  const { component, signal } = options;
  if (!component || signal?.aborted) {
    return false;
  }
  let active = true;
  const stop = (): void => { active = false; };
  component.register(stop);
  signal?.addEventListener("abort", stop, { once: true });
  const render = /\.excalidraw(?:\.md)?(?:[#|\] )>]|$)/i.test(markdown) ? renderExcalidrawMarkdown : MarkdownRenderer.render.bind(MarkdownRenderer);
  const task = render(options.app, numbered(markdown, options.refs), el, options.sourcePath, component)
    .then(() => {
      if (!active || signal?.aborted) return;
      markCaptions(el, markdown);
      return rendered?.();
    })
    .finally(() => {
      signal?.removeEventListener("abort", stop);
    });
  options.renderTasks?.push(task);
  return true;
}

/**
 * Applies the sizes a model sets: the block's width, row heights, and the width and position of
 * single items. Rendering uses it, and so do resize gestures, to preview a model and to restore it.
 */
export function applySizing(root: HTMLElement, model: LayoutModel): void {
  const width = effectiveFrameWidth(model);
  const frame = initialImageFrame(model) ? initialImageWidth(model.rows[0]) : width === null ? "" : `${width * 100}%`;
  root.toggleClass("vml-layout--sized", !!frame);
  root.setCssProps({ "--vml-block-width": frame });
  root.setCssProps({ "--vml-media-width": hasTextColumns(model) ? `${(effectiveWidth(model) ?? 0.4) * 100}%` : "" });
  const positioned = !!frame && model.wrap === null;
  root.toggleClass("vml-layout--positioned", positioned);
  root.setCssProps({ "--vml-frame-offset": positioned ? String(frameOffset(model, layoutAlign)) : "" });

  for (const rowEl of Array.from(root.querySelectorAll<HTMLElement>(".vml-row"))) {
    const row = model.rows[Number(rowEl.dataset.row)];
    if (!row) {
      continue;
    }
    rowModels.set(rowEl, row);
    rowEl.setCssProps({ "--vml-row-height": `${row.height ?? DEFAULT_ROW_HEIGHT}px` });
    for (const itemEl of Array.from(rowEl.querySelectorAll<HTMLElement>(".vml-item--web"))) {
      const item = row.items[Number(itemEl.dataset.index)];
      if (item) itemEl.setCssProps({ "--vml-web-height": `${webHeight(row, item)}px` });
    }

    const item = row.items[0];
    const itemEl = rowEl.querySelector<HTMLElement>(".vml-item");
    if (row.items.length > 1) {
      applyMultiRowSizing(rowEl, row);
      continue;
    }
    if (row.items.length !== 1 || !item || !itemEl) {
      continue;
    }
    rowEl.setCssProps({ "--vml-offset": String(rowOffset(row)) });
    const width = singleWidth(row, item);
    const maxWidth = width === null && row.maxWidthPx !== null ? `${row.maxWidthPx}px` : null;
    itemEl.toggleClass("vml-item--max-sized", maxWidth !== null);
    itemEl.toggleClass("vml-item--sized", width !== null);
    itemEl.setCssProps({ "--vml-item-width": width ?? "", "--vml-item-max-width": maxWidth ?? "" });
  }
}

/** Applies unified proportional frame sizing when every item in a multi-item row has a known ratio. */
function applyMultiRowSizing(rowEl: HTMLElement, row: LayoutRow): void {
  const itemEls = Array.from(rowEl.querySelectorAll<HTMLElement>(".vml-item"));
  if (itemEls.length !== row.items.length) {
    return;
  }
  const ratios = itemEls.map((el, index) => readItemRatio(el, row.items[index]));
  const allKnown = ratios.every((ratio): ratio is number => ratio !== null);
  const geometry = allKnown ? multiRowGeometry(ratios, row.items.map((item) => item.weight), row.height) : null;
  if (geometry) {
    rowEl.toggleClass("vml-row--proportioned", true);
    rowEl.setCssProps({
      "--vml-group-max": geometry.groupMaxWidth !== null ? `${geometry.groupMaxWidth}px` : "",
      "--vml-frame-max-height": geometry.frameMaxHeight !== null ? `${geometry.frameMaxHeight}px` : "",
    });
    itemEls.forEach((el, index) => {
      const item = row.items[index];
      el.toggleClass("vml-item--weighted", item.weight !== null);
      el.setCssProps({ "--vml-grow": String(geometry.grows[index]) });
      el.querySelector<HTMLElement>(".vml-media-frame")?.setCssProps({
        "--vml-frame-ratio": String(geometry.frameRatios[index]),
      });
    });
    return;
  }

  rowEl.toggleClass("vml-row--proportioned", false);
  rowEl.setCssProps({ "--vml-group-max": "", "--vml-frame-max-height": "" });
  const rawGrows = itemEls.map((_el, index) => {
    const item = row.items[index];
    return item.weight !== null ? item.weight : (ratios[index] ?? 1);
  });
  const grows = normalizeFlexGrows(rawGrows);
  itemEls.forEach((el, index) => {
    const item = row.items[index];
    el.toggleClass("vml-item--weighted", item.weight !== null);
    el.setCssProps({ "--vml-grow": String(grows[index]) });
    el.querySelector<HTMLElement>(".vml-media-frame")?.setCssProps({ "--vml-frame-ratio": "" });
  });
}

function syncMultiRow(itemEl: HTMLElement): void {
  const rowEl = typeof itemEl.closest === "function" ? itemEl.closest<HTMLElement>(".vml-row") : null;
  const row = rowEl ? rowModels.get(rowEl) : undefined;
  if (rowEl && row && row.items.length > 1) {
    applyMultiRowSizing(rowEl, row);
  }
}

function readItemRatio(itemEl: HTMLElement, item: LayoutItem): number | null {
  if (item.embed.kind === "web") {
    return null;
  }
  const media = itemEl.querySelector<HTMLElement>(".vml-item__media");
  if (!media) {
    return null;
  }
  const measured = diagramMeasurements.get(media);
  if (measured && measured.width > 0 && measured.height > 0) {
    return measured.width / measured.height;
  }
  const key = mediaKeys.get(media) ?? canonicalMediaKey(media.getAttribute("src") ?? "");
  if (media.tagName === "IMG") {
    const img = media as HTMLImageElement;
    if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      if (key) setBounded(mediaSizes, key, { width: img.naturalWidth, height: img.naturalHeight }, MAX_MEDIA_SIZES);
      return img.naturalWidth / img.naturalHeight;
    }
  } else if (media.tagName === "VIDEO") {
    const video = media as HTMLVideoElement;
    if (video.readyState > 0 && video.videoWidth > 0 && video.videoHeight > 0) {
      if (key) setBounded(mediaSizes, key, { width: video.videoWidth, height: video.videoHeight }, MAX_MEDIA_SIZES);
      return video.videoWidth / video.videoHeight;
    }
  }
  const known = key ? mediaSizes.get(key) : undefined;
  return known && known.width > 0 && known.height > 0 ? known.width / known.height : null;
}

function renderRow(root: HTMLElement, row: LayoutRow, rowIndex: number, options: LayoutViewOptions): void {
  const rowEl = root.createDiv({ cls: "vml-row", attr: { "data-row": String(rowIndex) } });
  const single = row.items.length === 1;
  rowEl.toggleClass("vml-row--single", single);

  // A single item sits between two spacers that share the row's free space in the ratio of its
  // position, so any position works whatever the item's width.
  if (single) {
    rowEl.createDiv({ cls: "vml-row__spacer" });
  }
  row.items.forEach((item, index) => {
    renderItem(rowEl, row, item, index, options);
  });
  if (single) {
    rowEl.createDiv({ cls: "vml-row__spacer vml-row__spacer--after" });
  }
}

function renderItem(rowEl: HTMLElement, row: LayoutRow, item: LayoutItem, index: number, options: LayoutViewOptions): void {
  const itemEl = rowEl.createDiv({ cls: "vml-item", attr: { "data-index": String(index) } });
  const single = row.items.length === 1;
  const mediaHost = single ? itemEl : itemEl.createDiv({ cls: "vml-media-frame" });
  const shareByRatio = !single && item.weight === null;

  if (!single && item.weight !== null) {
    itemEl.addClass("vml-item--weighted");
    itemEl.setCssProps({ "--vml-grow": String(item.weight) });
  }

  const media = item.embed.kind === "mermaid" ? null : resolveMedia(options.app, item.embed, options.sourcePath);
  if (item.embed.kind === "web") {
    itemEl.addClass("vml-item--web");
    const web = mediaHost.createDiv({ cls: "vml-item__media vml-item__web markdown-rendered" });
    if (options.staticExport && !options.renderWebEmbeds) {
      web.addClass("vml-item__web--card");
      renderWebLink(web, item.embed, { card: true });
    } else if (options.staticExport && options.renderWebEmbeds) {
      if (item.embed.syntax === "iframe") {
        renderWebFrame(web, item.embed, { eager: true, interactive: false });
      } else {
        renderMarkdown(web, item.embed.raw, options, () => {
          for (const frame of Array.from(web.querySelectorAll<HTMLIFrameElement>("iframe"))) {
            if (frame.getAttribute("loading") === "lazy") {
              frame.setAttribute("loading", "eager");
            }
          }
        });
      }
    } else {
      if (item.embed.syntax === "iframe") renderWebFrame(web, item.embed);
      else renderMarkdown(web, item.embed.raw, options);
      const toolbar = itemEl.createDiv({ cls: "vml-web-toolbar" });
      renderWebLink(toolbar, item.embed);
    }
  } else if (item.embed.kind === "excalidraw") {
    itemEl.addClass("vml-item--excalidraw");
    const drawing = mediaHost.createDiv({ cls: "vml-item__media vml-item__excalidraw" });
    const sizeKey = `excalidraw:${options.sourcePath}\n${item.embed.raw}`;
    const applySize = (size: MediaSize): void => {
      diagramMeasurements.set(drawing, size);
      drawing.setCssProps({ "--vml-diagram-ratio": String(size.width / size.height) });
      useSize(itemEl, drawing, size, !single && !itemEl.hasClass("vml-item--weighted"));
      if (!single) syncMultiRow(itemEl);
    };
    const known = diagramSizes.get(sizeKey);
    if (known) applySize(known);
    if (options.component) {
      const task = renderExcalidraw(options.app, item.embed, drawing, options.sourcePath, options.component, size => {
        setBounded(diagramSizes, sizeKey, size, MAX_MEDIA_SIZES);
        applySize(size);
      });
      options.renderTasks?.push(task);
    }
  } else if (item.embed.kind === "mermaid") {
    itemEl.addClass("vml-item--mermaid");
    const diagram = mediaHost.createDiv({ cls: "vml-item__media vml-item__diagram vml-item__diagram--pending markdown-rendered" });
    const sizeKey = `${options.sourcePath}\n${item.embed.raw}`;
    const size = diagramSizes.get(sizeKey);
    const applySize = (size: MediaSize): void => {
      diagramMeasurements.set(diagram, size);
      diagram.setCssProps({ "--vml-diagram-ratio": String(size.width / size.height) });
      useSize(itemEl, diagram, size, !single && !itemEl.hasClass("vml-item--weighted"));
      if (!single) syncMultiRow(itemEl);
    };
    if (size) applySize(size);
    // Obsidian's diagram processor requires lowercase; normalize only the rendering copy.
    const markdown = item.embed.raw.replace(/^([ \t]*(?:`{3,}|~{3,}))[ \t]*mermaid[ \t]*/i, "$1mermaid");
    renderMarkdown(diagram, markdown, options, () => waitForDiagram(diagram, options.component!, (size) => {
      setBounded(diagramSizes, sizeKey, size, MAX_MEDIA_SIZES);
      applySize(size);
    }, options.signal));
  } else if (!media) {
    mediaHost.createDiv({ cls: "vml-item__missing", text: t("missingMedia", { target: item.embed.target }) });
  } else if (item.embed.kind === "pdf") {
    itemEl.addClass("vml-item--pdf");
    const region = mediaHost.createDiv({ cls: "vml-item__media vml-item__pdf markdown-rendered" });
    const applySize = (size: MediaSize): void => {
      diagramMeasurements.set(region, size);
      region.setCssProps({ "--vml-diagram-ratio": String(size.width / size.height) });
      useSize(itemEl, region, size, !single && !itemEl.hasClass("vml-item--weighted"));
      if (!single) syncMultiRow(itemEl);
    };
    // The rectangle gives the size up front, so the layout keeps its shape while PDF++ draws.
    const rect = pdfRegion(item.embed.fragment ?? "");
    const size = rect ? pdfRegionSize(rect) : { width: 300, height: 200 };
    applySize(size);
    if (options.component && options.pdfRegions !== "measure") {
      const task = renderPdfRegion(options.app, item.embed, region, options.sourcePath, options.component, (drawn) => {
        const ratio = drawn.width / drawn.height;
        if (Math.abs(ratio / (size.width / size.height) - 1) < 0.01) return;
        const area = size.width * size.height;
        applySize({ width: Math.sqrt(area * ratio), height: Math.sqrt(area / ratio) });
      }, options.pdfRegions === "visible");
      options.renderTasks?.push(task);
    }
  } else {
    const filePath = media.file?.path ?? null;
    const sizeKey = canonicalMediaKey(media.url, filePath);
    const displayUrl = liveMediaUrl(media.url, filePath);
    const known = mediaSizes.get(sizeKey);
    const size: Record<string, string> = known ? { width: String(known.width), height: String(known.height) } : {};
    let el: HTMLImageElement | HTMLVideoElement;
    if (item.embed.kind === "image") {
      itemEl.addClass("vml-item--image");
      const img = mediaHost.createEl("img", {
        cls: "vml-item__media",
        attr: { alt: item.embed.alt || item.embed.target, draggable: "false", src: displayUrl, ...size },
      });
      mediaKeys.set(img, sizeKey);
      // Keep the intrinsic width available when undo restores the initial frame on a reused widget.
      const frame = single && !item.embed.nativeWidth ? rowEl.parentElement : null;
      const rememberInitialWidth = (width: number) => frame?.setCssProps({ "--vml-initial-image-width": `${width}px` });
      if (known) rememberInitialWidth(known.width);
      let firstLoad = true;
      const onLoad = (): void => {
        if (firstLoad) rememberInitialWidth(img.naturalWidth);
        firstLoad = false;
        remember(itemEl, img, sizeKey, img.naturalWidth, img.naturalHeight, !single, !options.staticExport);
      };
      if (options.staticExport) {
        img.addEventListener("load", onLoad, { once: true });
        options.component?.register(() => img.removeEventListener("load", onLoad));
      } else {
        img.addEventListener("load", onLoad);
        options.component?.register(() => img.removeEventListener("load", onLoad));
        if (filePath) {
          const untrack = trackLiveMedia(filePath, img, "image");
          options.component?.register(untrack);
        }
      }
      el = img;
    } else {
      itemEl.addClass("vml-item--video");
      const video = mediaHost.createEl("video", {
        cls: "vml-item__media", attr: { playsinline: "", src: videoPreviewUrl(displayUrl), ...size },
      });
      mediaKeys.set(video, sizeKey);
      video.controls = !options.staticExport;
      if (!options.staticExport) {
        isolateMediaControls(video);
      }
      video.preload = options.waitForVideoFrames ? "auto" : "metadata";
      const onMetadata = (): void => {
        remember(itemEl, video, sizeKey, video.videoWidth, video.videoHeight, !single, !options.staticExport);
      };
      if (options.staticExport) {
        video.addEventListener("loadedmetadata", onMetadata, { once: true });
        options.component?.register(() => video.removeEventListener("loadedmetadata", onMetadata));
      } else {
        video.addEventListener("loadedmetadata", onMetadata);
        options.component?.register(() => video.removeEventListener("loadedmetadata", onMetadata));
        if (filePath) {
          const untrack = trackLiveMedia(filePath, video, "video");
          options.component?.register(untrack);
        }
      }
      el = video;
    }
    if (known) {
      useSize(itemEl, el, known, shareByRatio);
    }
  }

  const caption = shownCaption(item, altCaptionSetting());
  if (caption) {
    renderCaption(itemEl, "vml-item__caption", { text: caption, align: row.captionAlign ?? "left", scale: item.captionScale ?? null },
      options, !item.caption?.trim());
  }
}

function renderCaption(parent: HTMLElement, cls: string, { text, align, scale }: CaptionSettings, options: LayoutViewOptions,
  fromEmbed = false): void {
  const el = parent.createDiv({ cls, attr: { "data-align": align } });
  if (scale !== null) el.setCssProps({ "--vml-caption-scale": String(scale) });
  if (!fromEmbed && renderMarkdown(el, text, options)) {
    el.addClass(`${cls}--markdown`);
  } else {
    el.setText(text);
    if (fromEmbed && options.refs) {
      numberTextNodes(el, options.refs);
    }
  }
}

/** Hidden widgets defer native Mermaid processing until insertion, beyond MarkdownRenderer.render. */
function waitForDiagram(
  diagram: HTMLElement,
  component: Component,
  sized: (size: MediaSize) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) {
    return Promise.resolve();
  }
  const isReady = (): boolean => {
    const box = diagram.querySelector<SVGSVGElement>(".mermaid > svg")?.viewBox.baseVal;
    const failed = diagram.querySelector("code.language-mermaid")?.textContent?.startsWith("Error parsing Mermaid diagram!");
    if (box && box.width > 0 && box.height > 0) {
      sized({ width: box.width, height: box.height });
      diagram.removeClass("vml-item__diagram--pending");
      return true;
    }
    if (failed) {
      diagram.removeClass("vml-item__diagram--pending");
      return true;
    }
    return false;
  };
  if (isReady()) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const win = diagram.win as (Window & typeof window) | undefined;
    const ObserverCtor = win?.MutationObserver;
    if (!ObserverCtor) {
      resolve();
      return;
    }
    let finished = false;
    let observer: MutationObserver | null = null;
    function finish(): void {
      if (finished) return;
      finished = true;
      observer?.disconnect();
      observer = null;
      signal?.removeEventListener("abort", finish);
      resolve();
    }
    function check(): void {
      if (finished) return;
      if (signal?.aborted || isReady()) {
        finish();
      }
    }
    observer = new ObserverCtor(check);
    observer.observe(diagram, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "viewBox"] });
    component.register(finish);
    signal?.addEventListener("abort", finish, { once: true });
    check();
  });
}

function remember(
  itemEl: HTMLElement,
  media: HTMLElement,
  key: string,
  width: number,
  height: number,
  multi: boolean,
  notify: boolean,
): void {
  if (width > 0 && height > 0) {
    setBounded(mediaSizes, key, { width, height }, MAX_MEDIA_SIZES);
    media.setCssProps({ "--vml-natural-width": `${width}px` });
    if (typeof media.setAttribute === "function") {
      media.setAttribute("width", String(width));
      media.setAttribute("height", String(height));
    }
    if (multi) {
      syncMultiRow(itemEl);
    }
    if (notify) {
      notifyLayoutRendered(itemEl);
    }
  }
}

function notifyLayoutRendered(el: HTMLElement): void {
  const root = typeof el.closest === "function" ? el.closest<HTMLElement>(".vml-layout") : null;
  const target = root ?? el;
  const EventCtor = (target.win as (Window & typeof window) | undefined)?.Event;
  if (EventCtor && typeof target.dispatchEvent === "function") {
    target.dispatchEvent(new EventCtor("vml-layout-rendered", { bubbles: true }));
  }
}

/** Lays an item out at its media's size before the media has loaded. */
function useSize(itemEl: HTMLElement, media: HTMLElement, size: MediaSize, shareByRatio: boolean): void {
  if (shareByRatio) {
    itemEl.setCssProps({ "--vml-grow": String(size.width / size.height) });
  }
  // A single item at its natural size takes the media's width, capped at the row's.
  media.setCssProps({ "--vml-natural-width": `${size.width}px` });
}

function initialImageWidth(row: LayoutRow): string {
  const explicit = row.items[0].embed.nativeWidth;
  if (explicit) return `min(100%, ${explicit}px)`;
  const limit = row.maxWidthPx === null ? "" : `${row.maxWidthPx}px, `;
  return `min(100%, ${limit}var(--vml-initial-image-width, 100%))`;
}

function singleWidth(row: LayoutRow, item: LayoutItem): string | null {
  if (row.width !== null) {
    return `${row.width * 100}%`;
  }
  return item.embed.nativeWidth ? `${item.embed.nativeWidth}px` : null;
}
