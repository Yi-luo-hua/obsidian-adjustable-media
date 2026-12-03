import { MarkdownView, Modal, type App, type Plugin } from "obsidian";

import { editorOfInfo } from "../editor/editorInfo.ts";
import type { StaticExportHandle, StaticExportRequest } from "../export/contract.ts";
import {
  DEFAULT_PAPER_PREVIEW_CONFIG,
  DOWNSCALE_PRESETS,
  MAX_CUSTOM_WIDTH_PX,
  MIN_CUSTOM_WIDTH_PX,
  clampCustomWidthPx,
  computeFitScale,
  computePageGuideOffsets,
  computePaperGeometry,
  type PaperPreviewConfig,
} from "../export/paperPresets.ts";
import { hasExportableContent } from "../export/sourcePlan.ts";
import { t } from "./messages.ts";
import {
  renderPrintPreviewStaticExport,
  type PrintPaginationReport,
} from "./staticExport.ts";

const HIGHLIGHT_DURATION_MS = 2000;
const VIEWPORT_HORIZONTAL_GUTTER_PX = 32;
const FALLBACK_SHEET_PAD_X_PX = 28;

const EMPTY_PAGINATION_REPORT: PrintPaginationReport = {
  totalLayouts: 0,
  unfloated: [],
  stacked: [],
  breakable: [],
  kept: [],
};

/** Immutable read-only snapshot frozen synchronously from the active MarkdownView. */
export interface PrintPreviewSnapshot {
  readonly source: string;
  readonly sourcePath: string;
  readonly cssClasses: readonly string[];
  readonly isRtl: boolean;
  readonly title: string;
}

export type PrintPreviewRenderer = (
  app: App,
  request: StaticExportRequest,
  onPagination?: (report: PrintPaginationReport) => void,
) => StaticExportHandle;

export interface PrintPreviewModalOptions {
  readonly initialConfig?: Partial<PaperPreviewConfig>;
  readonly renderPreview?: PrintPreviewRenderer;
  readonly onClose?: () => void;
}

/** Extract normalized frontmatter `cssclasses` / legacy `cssclass` tokens in order without duplicates. */
function extractPreviewCssClasses(frontmatter: Record<string, unknown> | undefined): string[] {
  if (!frontmatter) {
    return [];
  }
  const rawValues = [frontmatter.cssclasses, frontmatter.cssclass];
  const seen = new Set<string>();
  const result: string[] = [];
  const pushText = (text: string): void => {
    for (const token of text.split(/[\s,]+/)) {
      if (token && !seen.has(token)) {
        seen.add(token);
        result.push(token);
      }
    }
  };
  for (const raw of rawValues) {
    if (typeof raw === "string") {
      pushText(raw);
    } else if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === "string") {
          pushText(item);
        }
      }
    }
  }
  return result;
}

function isAbortError(error: unknown): boolean {
  if (error instanceof Error && error.name === "AbortError") {
    return true;
  }
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError";
}

/**
 * Freeze the active note's Markdown text, metadata classes, RTL direction, and title synchronously.
 * Reading View reads `view.getViewData()` directly and never touches the hidden editor.
 */
export function capturePrintPreviewSnapshot(app: App, view: MarkdownView): PrintPreviewSnapshot | null {
  const file = view.file;
  if (!file) {
    return null;
  }

  let source: string;
  if (view.getMode() === "source") {
    const editor = editorOfInfo(view);
    source = editor ? editor.getValue() : view.getViewData();
  } else {
    source = view.getViewData();
  }

  const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter;
  const cssClasses = extractPreviewCssClasses(frontmatter);

  const doc = view.containerEl.ownerDocument;
  const fallbackWin = typeof activeWindow !== "undefined" ? activeWindow : undefined;
  const win = doc?.defaultView ?? fallbackWin;
  const dirAttr = view.containerEl.getAttribute("dir")
    ?? view.contentEl?.getAttribute("dir")
    ?? doc?.documentElement?.getAttribute("dir");
  let computedDir: string | undefined;
  if (win && typeof win.getComputedStyle === "function") {
    try {
      computedDir = win.getComputedStyle(view.contentEl ?? view.containerEl)?.direction;
    } catch {
      computedDir = undefined;
    }
  }
  const isRtl = dirAttr === "rtl"
    || computedDir === "rtl"
    || doc?.body?.classList?.contains("mod-rtl") === true;

  return {
    source,
    sourcePath: file.path,
    cssClasses,
    isRtl,
    title: file.basename,
  };
}

/**
 * Read-only print-width reference preview modal. Reuses the paged static export core and
 * pagination classifier at exact paper CSS widths without modifying any vault note.
 */
export class PrintPreviewModal extends Modal {
  private readonly snapshot: PrintPreviewSnapshot;
  private readonly renderPreviewFn: PrintPreviewRenderer;
  private readonly onCloseCallback?: () => void;

  private config: PaperPreviewConfig;
  private showGuides = true;

  private closed = false;
  private isMeasuring = false;
  private renderGeneration = 0;
  private activeHandle: StaticExportHandle | null = null;
  private activeAbort: AbortController | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private highlightTarget: HTMLElement | null = null;
  private highlightTimer: number | null = null;

  private lastUnscaledContentHeight = 0;
  private lastUnscaledSheetWidth = 0;
  private lastUnscaledSheetHeight = 0;

  private paperSelectEl: HTMLSelectElement | null = null;
  private customWidthWrapEl: HTMLElement | null = null;
  private customWidthInputEl: HTMLInputElement | null = null;
  private portraitBtnEl: HTMLButtonElement | null = null;
  private landscapeBtnEl: HTMLButtonElement | null = null;
  private marginSelectEl: HTMLSelectElement | null = null;
  private scaleSelectEl: HTMLSelectElement | null = null;
  private guidesCheckboxEl: HTMLInputElement | null = null;
  private widthBadgeEl: HTMLElement | null = null;
  private zoomBadgeEl: HTMLElement | null = null;

  private summaryEl: HTMLElement | null = null;
  private viewportEl: HTMLElement | null = null;
  private stageEl: HTMLElement | null = null;
  private zoomWrapEl: HTMLElement | null = null;
  private sheetEl: HTMLElement | null = null;
  private contentHostEl: HTMLElement | null = null;
  private guidesEl: HTMLElement | null = null;

  constructor(app: App, snapshot: PrintPreviewSnapshot, options: PrintPreviewModalOptions = {}) {
    super(app);
    this.snapshot = snapshot;
    this.renderPreviewFn = options.renderPreview ?? renderPrintPreviewStaticExport;
    this.onCloseCallback = options.onClose;
    this.config = {
      ...DEFAULT_PAPER_PREVIEW_CONFIG,
      ...options.initialConfig,
    };
  }

  override onOpen(): void {
    this.closed = false;
    this.modalEl.addClass("vml-print-preview-modal");
    this.titleEl.setText(t("printPreviewTitle", { title: this.snapshot.title }));
    this.contentEl.empty();
    this.contentEl.addClass("vml-print-preview__body");

    this.buildToolbar();
    this.summaryEl = this.contentEl.createDiv({ cls: "vml-print-preview__summary" });
    this.buildViewport();
    this.syncControls();
    this.attachResizeObserver();
    this.renderPreview();
  }

  override onClose(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.renderGeneration += 1;
    this.clearHighlight();
    this.disposeActiveRender();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.contentEl.empty();
    this.onCloseCallback?.();
  }

  private hostWindow(): (Window & typeof window) | null {
    const win = this.contentEl.win ?? this.contentEl.ownerDocument?.defaultView;
    if (win) {
      return win as Window & typeof window;
    }
    return typeof activeWindow !== "undefined" ? (activeWindow as Window & typeof window) : null;
  }

  private buildToolbar(): void {
    const toolbar = this.contentEl.createDiv({ cls: "vml-print-preview__toolbar" });

    // Paper preset
    const paperControl = toolbar.createDiv({ cls: "vml-print-preview__control" });
    paperControl.createSpan({ cls: "vml-print-preview__label", text: t("printPreviewPaper") });
    const paperSelect = paperControl.createEl("select", {
      cls: "dropdown vml-print-preview__select",
      attr: { "aria-label": t("printPreviewPaper") },
    });
    paperSelect.createEl("option", { value: "a4", text: t("printPreviewPaperA4") });
    paperSelect.createEl("option", { value: "letter", text: t("printPreviewPaperLetter") });
    paperSelect.createEl("option", { value: "custom", text: t("printPreviewPaperCustom") });
    paperSelect.addEventListener("change", () => {
      const value = paperSelect.value;
      if (value === "a4" || value === "letter" || value === "custom") {
        this.updateConfig({ paper: value });
      }
    });
    this.paperSelectEl = paperSelect;

    // Custom printable width input (shown only when paper === "custom")
    const customWrap = toolbar.createDiv({ cls: "vml-print-preview__control vml-print-preview__custom-width" });
    customWrap.createSpan({ cls: "vml-print-preview__label", text: t("printPreviewCustomWidth") });
    const customInput = customWrap.createEl("input", {
      cls: "vml-print-preview__number-input",
      attr: {
        type: "number",
        min: String(MIN_CUSTOM_WIDTH_PX),
        max: String(MAX_CUSTOM_WIDTH_PX),
        step: "10",
        "aria-label": t("printPreviewCustomWidth"),
      },
    });
    const commitCustomWidth = (): void => {
      const parsed = Number(customInput.value);
      const clamped = Math.round(clampCustomWidthPx(parsed));
      customInput.value = String(clamped);
      if (clamped !== this.config.customWidthPx) {
        this.updateConfig({ customWidthPx: clamped });
      }
    };
    customInput.addEventListener("change", commitCustomWidth);
    customInput.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commitCustomWidth();
      }
    });
    this.customWidthWrapEl = customWrap;
    this.customWidthInputEl = customInput;

    // Orientation segmented toggle
    const orientControl = toolbar.createDiv({
      cls: "vml-print-preview__control vml-print-preview__segmented",
      attr: { role: "group", "aria-label": t("printPreviewOrientation") },
    });
    const portraitBtn = orientControl.createEl("button", {
      cls: "vml-print-preview__seg-btn",
      text: t("printPreviewPortrait"),
      attr: { type: "button", "aria-pressed": "true" },
    });
    const landscapeBtn = orientControl.createEl("button", {
      cls: "vml-print-preview__seg-btn",
      text: t("printPreviewLandscape"),
      attr: { type: "button", "aria-pressed": "false" },
    });
    portraitBtn.addEventListener("click", () => this.updateConfig({ orientation: "portrait" }));
    landscapeBtn.addEventListener("click", () => this.updateConfig({ orientation: "landscape" }));
    this.portraitBtnEl = portraitBtn;
    this.landscapeBtnEl = landscapeBtn;

    // Margin preset
    const marginControl = toolbar.createDiv({ cls: "vml-print-preview__control" });
    marginControl.createSpan({ cls: "vml-print-preview__label", text: t("printPreviewMargin") });
    const marginSelect = marginControl.createEl("select", {
      cls: "dropdown vml-print-preview__select",
      attr: { "aria-label": t("printPreviewMargin") },
    });
    marginSelect.createEl("option", { value: "default", text: t("printPreviewMarginDefault") });
    marginSelect.createEl("option", { value: "none", text: t("printPreviewMarginNone") });
    marginSelect.createEl("option", { value: "narrow", text: t("printPreviewMarginNarrow") });
    marginSelect.createEl("option", { value: "wide", text: t("printPreviewMarginWide") });
    marginSelect.addEventListener("change", () => {
      const value = marginSelect.value;
      if (value === "default" || value === "none" || value === "narrow" || value === "wide") {
        this.updateConfig({ margin: value });
      }
    });
    this.marginSelectEl = marginSelect;

    // Scale preset
    const scaleControl = toolbar.createDiv({ cls: "vml-print-preview__control" });
    scaleControl.createSpan({ cls: "vml-print-preview__label", text: t("printPreviewScale") });
    const scaleSelect = scaleControl.createEl("select", {
      cls: "dropdown vml-print-preview__select",
      attr: { "aria-label": t("printPreviewScale") },
    });
    for (const pct of DOWNSCALE_PRESETS) {
      scaleSelect.createEl("option", { value: String(pct), text: `${pct}%` });
    }
    scaleSelect.addEventListener("change", () => {
      const value = Number(scaleSelect.value);
      if (Number.isFinite(value)) {
        this.updateConfig({ downscalePercent: value });
      }
    });
    this.scaleSelectEl = scaleSelect;

    // Approximate page guides toggle
    const guidesLabel = toolbar.createEl("label", {
      cls: "vml-print-preview__control vml-print-preview__toggle",
      attr: { title: t("printPreviewGuidesHint") },
    });
    const guidesCheckbox = guidesLabel.createEl("input", {
      cls: "vml-print-preview__checkbox",
      attr: { type: "checkbox" },
    });
    guidesCheckbox.checked = this.showGuides;
    guidesLabel.createSpan({ cls: "vml-print-preview__label", text: t("printPreviewGuides") });
    guidesCheckbox.addEventListener("change", () => {
      this.showGuides = guidesCheckbox.checked;
      this.guidesEl?.toggleClass("vml-print-preview--hidden", !this.showGuides);
      if (this.showGuides) {
        const geometry = computePaperGeometry(this.config);
        this.renderPageGuides(this.lastUnscaledContentHeight, geometry.printableHeightPx);
      }
    });
    this.guidesCheckboxEl = guidesCheckbox;

    // Printable width readout + fit-zoom indicator
    const readout = toolbar.createDiv({ cls: "vml-print-preview__readout" });
    this.widthBadgeEl = readout.createSpan({
      cls: "vml-print-preview__width-badge",
      attr: { title: t("printPreviewWidthTooltip") },
    });
    this.zoomBadgeEl = readout.createSpan({
      cls: "vml-print-preview__zoom-badge vml-print-preview--hidden",
    });
  }

  private buildViewport(): void {
    this.viewportEl = this.contentEl.createDiv({ cls: "vml-print-preview__viewport" });
    this.stageEl = this.viewportEl.createDiv({ cls: "vml-print-preview__stage" });
    this.zoomWrapEl = this.stageEl.createDiv({ cls: "vml-print-preview__zoom-wrap" });

    const sheetClasses = [
      "vml-print-preview__sheet",
      "markdown-rendered",
      "markdown-preview-view",
      ...this.snapshot.cssClasses,
    ];
    this.sheetEl = this.zoomWrapEl.createDiv({ cls: sheetClasses });
    if (this.snapshot.isRtl) {
      this.sheetEl.setAttribute("dir", "rtl");
    }

    this.contentHostEl = this.sheetEl.createDiv({ cls: "vml-print-preview__content-host" });
    this.guidesEl = this.contentHostEl.createDiv({
      cls: "vml-print-preview__guides",
      attr: { "aria-hidden": "true" },
    });
    this.guidesEl.toggleClass("vml-print-preview--hidden", !this.showGuides);
  }

  private attachResizeObserver(): void {
    const win = this.hostWindow();
    const ResizeObserverCtor = win?.ResizeObserver;
    if (typeof ResizeObserverCtor !== "function") {
      return;
    }
    this.resizeObserver = new ResizeObserverCtor(() => {
      if (this.closed || this.isMeasuring) {
        return;
      }
      this.refreshUnscaledSheetMetrics();
      this.updatePresentationZoom();
    });
    if (this.viewportEl) {
      this.resizeObserver.observe(this.viewportEl);
    }
    if (this.sheetEl) {
      this.resizeObserver.observe(this.sheetEl);
    }
  }

  private updateConfig(patch: Partial<PaperPreviewConfig>): void {
    const next: PaperPreviewConfig = {
      paper: patch.paper ?? this.config.paper,
      orientation: patch.orientation ?? this.config.orientation,
      margin: patch.margin ?? this.config.margin,
      downscalePercent: patch.downscalePercent ?? this.config.downscalePercent,
      customWidthPx: patch.customWidthPx ?? this.config.customWidthPx,
    };
    if (
      next.paper === this.config.paper
      && next.orientation === this.config.orientation
      && next.margin === this.config.margin
      && next.downscalePercent === this.config.downscalePercent
      && next.customWidthPx === this.config.customWidthPx
    ) {
      return;
    }
    this.config = next;
    this.syncControls();
    this.renderPreview();
  }

  private syncControls(): void {
    const isCustom = this.config.paper === "custom";
    if (this.paperSelectEl) {
      this.paperSelectEl.value = this.config.paper;
    }
    if (this.customWidthWrapEl) {
      this.customWidthWrapEl.toggleClass("vml-print-preview--hidden", !isCustom);
    }
    if (this.customWidthInputEl) {
      this.customWidthInputEl.value = String(Math.round(clampCustomWidthPx(this.config.customWidthPx)));
    }
    if (this.portraitBtnEl && this.landscapeBtnEl) {
      const portrait = this.config.orientation === "portrait";
      this.portraitBtnEl.toggleClass("is-active", portrait);
      this.portraitBtnEl.setAttribute("aria-pressed", portrait ? "true" : "false");
      this.landscapeBtnEl.toggleClass("is-active", !portrait);
      this.landscapeBtnEl.setAttribute("aria-pressed", !portrait ? "true" : "false");
    }
    if (this.marginSelectEl) {
      this.marginSelectEl.value = this.config.margin;
      this.marginSelectEl.disabled = isCustom;
    }
    if (this.scaleSelectEl) {
      this.scaleSelectEl.value = String(this.config.downscalePercent);
      this.scaleSelectEl.disabled = isCustom;
    }
    if (this.guidesCheckboxEl) {
      this.guidesCheckboxEl.checked = this.showGuides;
    }
  }

  private disposeActiveRender(): void {
    const abort = this.activeAbort;
    this.activeAbort = null;
    abort?.abort();

    const handle = this.activeHandle;
    this.activeHandle = null;
    handle?.dispose();

    // Remove any remaining rendered static content while keeping the guide overlay intact.
    if (this.contentHostEl) {
      for (const child of Array.from(this.contentHostEl.children)) {
        if (child !== this.guidesEl) {
          child.remove();
        }
      }
    }
    this.guidesEl?.empty();
  }

  private renderPreview(): void {
    if (this.closed || !this.sheetEl || !this.contentHostEl || !this.zoomWrapEl) {
      return;
    }

    const generation = ++this.renderGeneration;
    this.clearHighlight();
    this.disposeActiveRender();

    const geometry = computePaperGeometry(this.config);
    const widthRounded = Math.round(geometry.printableWidthPx);
    this.widthBadgeEl?.setText(t("printPreviewWidthReadout", { width: String(widthRounded) }));

    // Apply exact target printable width & simulated page height before measurement/render.
    const widthCss = `${Number(geometry.printableWidthPx.toFixed(2))}px`;
    const pageHeightCss = `${Number(geometry.printableHeightPx.toFixed(2))}px`;
    this.sheetEl.setCssProps({
      "--vml-preview-width": widthCss,
      "--vml-preview-page-height": pageHeightCss,
    });
    this.contentHostEl.setCssProps({
      "--vml-preview-width": widthCss,
      "--vml-preview-page-height": pageHeightCss,
    });

    if (!hasExportableContent(this.snapshot.source)) {
      this.isMeasuring = false;
      this.zoomWrapEl.removeClass("vml-print-preview--measuring");
      this.lastUnscaledContentHeight = 0;
      this.lastUnscaledSheetHeight = 0;
      this.lastUnscaledSheetWidth = geometry.printableWidthPx + 2 * FALLBACK_SHEET_PAD_X_PX;
      this.renderStatusSummary(t("printPreviewEmpty"));
      this.updatePresentationZoom();
      return;
    }

    this.renderStatusSummary(t("printPreviewRendering"));
    // Keep zoom wrap unscaled (`transform: none`) during layout & pagination measurement.
    this.isMeasuring = true;
    this.zoomWrapEl.addClass("vml-print-preview--measuring");

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    this.activeAbort = controller;
    let capturedReport: PrintPaginationReport | null = null;

    const handle = this.renderPreviewFn(
      this.app,
      {
        source: this.snapshot.source,
        sourcePath: this.snapshot.sourcePath,
        container: this.contentHostEl,
        mode: "paged",
        signal: controller?.signal,
      },
      (report) => {
        if (this.closed || generation !== this.renderGeneration) {
          return;
        }
        capturedReport = report;
      },
    );
    this.activeHandle = handle;

    void handle.ready.then(
      () => {
        if (this.closed || generation !== this.renderGeneration || this.activeHandle !== handle) {
          handle.dispose();
          return;
        }
        this.captureUnscaledMeasurements(geometry.printableWidthPx);
        this.isMeasuring = false;
        this.zoomWrapEl?.removeClass("vml-print-preview--measuring");
        this.renderPageGuides(this.lastUnscaledContentHeight, geometry.printableHeightPx);
        this.renderDowngradeSummary(capturedReport ?? EMPTY_PAGINATION_REPORT);
        this.updatePresentationZoom();
      },
      (error: unknown) => {
        if (this.closed || generation !== this.renderGeneration || this.activeHandle !== handle) {
          return;
        }
        this.isMeasuring = false;
        this.zoomWrapEl?.removeClass("vml-print-preview--measuring");
        if (isAbortError(error)) {
          return;
        }
        console.error("Adjustable Media: print preview render failed", error);
        this.renderStatusSummary(t("printPreviewFailed"));
        this.updatePresentationZoom();
      },
    );
  }

  private captureUnscaledMeasurements(printableWidthPx: number): void {
    const contentEl = this.contentHostEl?.querySelector<HTMLElement>(":scope > .vml-static-content")
      ?? this.contentHostEl;
    const contentHeight = contentEl
      ? Math.max(contentEl.offsetHeight || 0, contentEl.getBoundingClientRect().height || 0)
      : 0;
    const sheetRect = this.sheetEl?.getBoundingClientRect();
    const sheetWidth = Math.max(
      this.sheetEl?.offsetWidth || 0,
      sheetRect?.width || 0,
      printableWidthPx + 2 * FALLBACK_SHEET_PAD_X_PX,
    );
    const sheetHeight = Math.max(
      this.sheetEl?.offsetHeight || 0,
      sheetRect?.height || 0,
    );
    this.lastUnscaledContentHeight = contentHeight;
    this.lastUnscaledSheetWidth = sheetWidth;
    this.lastUnscaledSheetHeight = sheetHeight;
  }

  private refreshUnscaledSheetMetrics(): void {
    if (!this.sheetEl || !this.contentHostEl) {
      return;
    }
    const contentEl = this.contentHostEl.querySelector<HTMLElement>(":scope > .vml-static-content")
      ?? this.contentHostEl;
    const nextContentHeight = contentEl.offsetHeight || 0;
    const nextSheetHeight = this.sheetEl.offsetHeight || 0;
    const nextSheetWidth = this.sheetEl.offsetWidth || 0;
    if (nextSheetWidth > 0) {
      this.lastUnscaledSheetWidth = nextSheetWidth;
    }
    if (nextSheetHeight > 0 && Math.abs(nextSheetHeight - this.lastUnscaledSheetHeight) >= 1) {
      this.lastUnscaledSheetHeight = nextSheetHeight;
    }
    if (nextContentHeight > 0 && Math.abs(nextContentHeight - this.lastUnscaledContentHeight) >= 1) {
      this.lastUnscaledContentHeight = nextContentHeight;
      if (this.showGuides) {
        const geometry = computePaperGeometry(this.config);
        this.renderPageGuides(this.lastUnscaledContentHeight, geometry.printableHeightPx);
      }
    }
  }

  private updatePresentationZoom(): void {
    if (!this.viewportEl || !this.stageEl || !this.zoomWrapEl) {
      return;
    }
    const geometry = computePaperGeometry(this.config);
    const sheetOuterWidth = this.lastUnscaledSheetWidth > 0
      ? this.lastUnscaledSheetWidth
      : geometry.printableWidthPx + 2 * FALLBACK_SHEET_PAD_X_PX;
    const rawViewportWidth = this.viewportEl.clientWidth || this.viewportEl.getBoundingClientRect().width || 0;
    const availableWidth = rawViewportWidth > VIEWPORT_HORIZONTAL_GUTTER_PX
      ? rawViewportWidth - VIEWPORT_HORIZONTAL_GUTTER_PX
      : rawViewportWidth;
    const zoom = computeFitScale(availableWidth, sheetOuterWidth);

    this.zoomWrapEl.setCssProps({ "--vml-preview-zoom": String(zoom) });
    if (zoom < 0.999) {
      this.stageEl.setCssProps({
        "--vml-preview-stage-width": `${Math.ceil(sheetOuterWidth * zoom)}px`,
        "--vml-preview-stage-height": this.lastUnscaledSheetHeight > 0
          ? `${Math.ceil(this.lastUnscaledSheetHeight * zoom)}px`
          : "auto",
      });
      this.zoomBadgeEl?.setText(t("printPreviewFitZoom", { percent: String(Math.round(zoom * 100)) }));
      this.zoomBadgeEl?.removeClass("vml-print-preview--hidden");
    } else {
      this.stageEl.setCssProps({
        "--vml-preview-stage-width": "",
        "--vml-preview-stage-height": "",
      });
      this.zoomBadgeEl?.addClass("vml-print-preview--hidden");
    }
  }

  private renderPageGuides(contentHeightPx: number, printableHeightPx: number): void {
    if (!this.guidesEl) {
      return;
    }
    this.guidesEl.empty();
    this.guidesEl.toggleClass("vml-print-preview--hidden", !this.showGuides);
    if (!this.showGuides) {
      return;
    }
    const offsets = computePageGuideOffsets(contentHeightPx, printableHeightPx);
    offsets.forEach((offset, index) => {
      const line = this.guidesEl!.createDiv({ cls: "vml-print-preview__guide-line" });
      line.setCssProps({ "--vml-guide-top": `${Number(offset.toFixed(2))}px` });
      line.createSpan({
        cls: "vml-print-preview__guide-label",
        text: t("printPreviewGuideLabel", { page: String(index + 2) }),
      });
    });
  }

  private renderStatusSummary(text: string): void {
    if (!this.summaryEl) {
      return;
    }
    this.summaryEl.empty();
    this.summaryEl.createSpan({ cls: "vml-print-preview__status", text });
  }

  private renderDowngradeSummary(report: PrintPaginationReport): void {
    if (!this.summaryEl) {
      return;
    }
    this.summaryEl.empty();

    const unfloatedCount = report.unfloated.length;
    const stackedCount = report.stacked.length;

    if (unfloatedCount === 0 && stackedCount === 0) {
      this.summaryEl.createSpan({
        cls: "vml-print-preview__badge vml-print-preview__badge--clean",
        text: t("printPreviewNoDowngrades"),
      });
      this.summaryEl.createSpan({
        cls: "vml-print-preview__hint",
        text: t("printPreviewGuidesHint"),
      });
      return;
    }

    const counts: string[] = [];
    if (unfloatedCount > 0) {
      counts.push(t("printPreviewUnfloatedCount", { count: String(unfloatedCount) }));
    }
    if (stackedCount > 0) {
      counts.push(t("printPreviewStackedCount", { count: String(stackedCount) }));
    }
    this.summaryEl.createSpan({
      cls: "vml-print-preview__summary-title",
      text: `${t("printPreviewDowngradesLabel")} ${counts.join(" · ")}`,
    });

    const pills = this.summaryEl.createDiv({ cls: "vml-print-preview__pills" });
    report.unfloated.forEach((target, index) => {
      const pill = pills.createEl("button", {
        cls: "vml-print-preview__pill vml-print-preview__pill--unfloated",
        text: t("printPreviewJumpUnfloated", { index: String(index + 1) }),
        attr: { type: "button", title: t("printPreviewJumpTitle") },
      });
      pill.addEventListener("click", () => this.focusDowngradedBlock(target));
    });
    report.stacked.forEach((target, index) => {
      const pill = pills.createEl("button", {
        cls: "vml-print-preview__pill vml-print-preview__pill--stacked",
        text: t("printPreviewJumpStacked", { index: String(index + 1) }),
        attr: { type: "button", title: t("printPreviewJumpTitle") },
      });
      pill.addEventListener("click", () => this.focusDowngradedBlock(target));
    });
  }

  private focusDowngradedBlock(target: HTMLElement): void {
    if (this.closed || target.isConnected === false) {
      return;
    }
    this.clearHighlight();
    this.highlightTarget = target;
    target.addClass("vml-print-preview__highlight");
    if (typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    const win = this.hostWindow();
    if (win && typeof win.setTimeout === "function") {
      this.highlightTimer = win.setTimeout(() => {
        this.clearHighlight();
      }, HIGHLIGHT_DURATION_MS);
    }
  }

  private clearHighlight(): void {
    if (this.highlightTimer !== null) {
      const win = this.hostWindow();
      win?.clearTimeout(this.highlightTimer);
      this.highlightTimer = null;
    }
    if (this.highlightTarget) {
      this.highlightTarget.removeClass("vml-print-preview__highlight");
      this.highlightTarget = null;
    }
  }
}

/**
 * Registers the cross-platform "Preview print layout" command (desktop & mobile, no default hotkey)
 * and ensures plugin unload closes any open preview modal cleanly.
 */
export function registerPrintPreviewCommand(
  plugin: Plugin,
  options?: Pick<PrintPreviewModalOptions, "renderPreview">,
): void {
  let activeModal: PrintPreviewModal | null = null;
  let unloaded = false;

  plugin.register(() => {
    unloaded = true;
    const modal = activeModal;
    activeModal = null;
    modal?.close();
  });

  plugin.addCommand({
    id: "preview-print-layout",
    name: t("cmdPreviewPrint"),
    checkCallback: (checking) => {
      if (unloaded) {
        return false;
      }
      const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
      if (!view?.file) {
        return false;
      }
      if (checking) {
        return true;
      }
      const snapshot = capturePrintPreviewSnapshot(plugin.app, view);
      if (!snapshot) {
        return false;
      }
      activeModal?.close();
      const modal = new PrintPreviewModal(plugin.app, snapshot, {
        renderPreview: options?.renderPreview,
        onClose: () => {
          if (activeModal === modal) {
            activeModal = null;
          }
        },
      });
      activeModal = modal;
      modal.open();
      return true;
    },
  });
}
