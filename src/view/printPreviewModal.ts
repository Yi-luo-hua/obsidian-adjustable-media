import { MarkdownView, Modal, Notice, type App, type Plugin } from "obsidian";

import { cssToPx, planPngParts } from "../desktop/pngTiles.ts";
import { editorOfInfo } from "../editor/editorInfo.ts";
import type { ExportRange, StaticExportHandle, StaticExportRequest } from "../export/contract.ts";
import {
  DEFAULT_PAPER_PREVIEW_CONFIG,
  MAX_DOWNSCALE_PERCENT,
  MIN_DOWNSCALE_PERCENT,
  PAPER_SIZE_ORDER,
  clampDownscalePercent,
  computeFitScale,
  computePageGuideOffsets,
  computePaperGeometry,
  type PaperMarginId,
  type PaperPreviewConfig,
  type PaperSizeId,
} from "../export/paperPresets.ts";
import {
  MAX_PNG_EXPORT_WIDTH_CSS,
  MIN_PNG_EXPORT_WIDTH_CSS,
  PNG_PADDING_PRESETS,
  PNG_WIDTH_QUICK_PRESETS,
  clampExportPngWidth,
  clampPngSheetWidthToWindow,
  normalizeExportPngState,
  type ExportPngModalState,
  type ExportPngSettings,
} from "../export/pngSettings.ts";
import { hasExportableContent } from "../export/sourcePlan.ts";
import { t, type MessageKey } from "./messages.ts";
import { executeCommand, hasCommand } from "./obsidianInternals.ts";
import {
  renderPrintPreviewStaticExport,
  type PrintPaginationReport,
} from "./staticExport.ts";

const HIGHLIGHT_DURATION_MS = 2000;
const NATIVE_EXPORT_PDF_COMMAND_ID = "workspace:export-pdf";

const EMPTY_PAGINATION_REPORT: PrintPaginationReport = {
  totalLayouts: 0,
  unfloated: [],
  stacked: [],
  breakable: [],
  kept: [],
};

export type ExportPreviewTab = "pdf" | "png";

/** Immutable read-only snapshot frozen synchronously from the active MarkdownView. */
export interface PrintPreviewSnapshot {
  readonly source: string;
  readonly range?: ExportRange;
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
  readonly initialTab?: ExportPreviewTab;
  readonly initialConfig?: Partial<PaperPreviewConfig>;
  readonly initialPngState?: Partial<ExportPngModalState>;
  readonly renderPreview?: PrintPreviewRenderer;
  readonly onExportPng?: (settings: ExportPngSettings, state: ExportPngModalState) => void;
  readonly onExportPdf?: () => void;
  readonly onConfigChange?: (config: PaperPreviewConfig) => void;
  readonly onPngStateChange?: (state: ExportPngModalState) => void;
  readonly onClose?: () => void;
}

export interface RegisterPrintPreviewOptions {
  readonly renderPreview?: PrintPreviewRenderer;
  readonly createPngExportHandler?: (
    view: MarkdownView,
  ) => ((settings: ExportPngSettings, state: ExportPngModalState) => void) | undefined;
  readonly getInitialPngState?: () => Partial<ExportPngModalState> | undefined;
  readonly onPngStateChange?: (state: ExportPngModalState) => void;
}

let activeSharedModal: PrintPreviewModal | null = null;
let lastSessionPaperConfig: PaperPreviewConfig = { ...DEFAULT_PAPER_PREVIEW_CONFIG };

/** Closes any currently open shared export/print preview modal. */
export function closeActiveExportPreviewModal(): void {
  const modal = activeSharedModal;
  activeSharedModal = null;
  modal?.close();
}

/**
 * Ensures the previewed note's leaf is active and invokes Obsidian's native Export to PDF dialog,
 * notifying the user if the command cannot run.
 */
export function openNativePdfExportForView(app: App, view: MarkdownView): boolean {
  const activeView = app.workspace.getActiveViewOfType?.(MarkdownView);
  if (activeView !== view && typeof app.workspace.getLeavesOfType === "function") {
    const targetLeaf = app.workspace.getLeavesOfType("markdown").find((leaf) => leaf.view === view);
    if (targetLeaf) {
      app.workspace.setActiveLeaf(targetLeaf, { focus: true });
    }
  }
  const ok = executeCommand(app, NATIVE_EXPORT_PDF_COMMAND_ID);
  if (!ok) {
    new Notice(t("exportPreviewPdfHandoffFailed"));
  }
  return ok;
}

/**
 * Opens a shared export/print preview modal, closing any previous preview modal first and
 * preserving the session's paper settings across openings.
 */
export function openSharedExportPreviewModal(
  app: App,
  snapshot: PrintPreviewSnapshot,
  options: PrintPreviewModalOptions = {},
): PrintPreviewModal {
  closeActiveExportPreviewModal();
  const modal = new PrintPreviewModal(app, snapshot, {
    ...options,
    initialConfig: options.initialConfig ?? lastSessionPaperConfig,
    onConfigChange: (config) => {
      lastSessionPaperConfig = { ...config };
      options.onConfigChange?.(config);
    },
    onClose: () => {
      if (activeSharedModal === modal) {
        activeSharedModal = null;
      }
      options.onClose?.();
    },
  });
  activeSharedModal = modal;
  modal.open();
  return modal;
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

function paperLabelKey(paper: PaperSizeId): MessageKey {
  if (paper === "a3") return "printPreviewPaperA3";
  if (paper === "a5") return "printPreviewPaperA5";
  if (paper === "legal") return "printPreviewPaperLegal";
  if (paper === "letter") return "printPreviewPaperLetter";
  if (paper === "tabloid") return "printPreviewPaperTabloid";
  return "printPreviewPaperA4";
}

function marginLabelKey(margin: PaperMarginId): MessageKey {
  if (margin === "small") return "printPreviewMarginSmall";
  if (margin === "none") return "printPreviewMarginNone";
  return "printPreviewMarginDefault";
}

function paddingLabelKey(padCss: number): MessageKey {
  if (padCss === 0) return "exportPngPadding0";
  if (padCss === 16) return "exportPngPadding16";
  if (padCss === 48) return "exportPngPadding48";
  return "exportPngPadding32";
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
 * Unified read-only export preview modal. Renders realistic fixed-paper PDF pagination previews
 * (aligned with Obsidian's native Export to PDF options) and desktop continuous PNG live previews
 * with direct PNG export.
 */
export class PrintPreviewModal extends Modal {
  private readonly snapshot: PrintPreviewSnapshot;
  private readonly renderPreviewFn: PrintPreviewRenderer;
  private readonly onExportPngCallback?: (settings: ExportPngSettings, state: ExportPngModalState) => void;
  private readonly onExportPdfCallback?: () => void;
  private readonly onConfigChangeCallback?: (config: PaperPreviewConfig) => void;
  private readonly onPngStateChangeCallback?: (state: ExportPngModalState) => void;
  private readonly onCloseCallback?: () => void;
  private readonly hasPngTab: boolean;
  private readonly hasPdfExport: boolean;

  private activeTab: ExportPreviewTab;
  private config: PaperPreviewConfig;
  private pngState: ExportPngModalState;

  private closed = false;
  private actionTriggered = false;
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

  private pdfTabBtnEl: HTMLButtonElement | null = null;
  private pngTabBtnEl: HTMLButtonElement | null = null;
  private primaryActionBtnEl: HTMLButtonElement | null = null;

  private pdfToolbarEl: HTMLElement | null = null;
  private paperSelectEl: HTMLSelectElement | null = null;
  private portraitBtnEl: HTMLButtonElement | null = null;
  private landscapeBtnEl: HTMLButtonElement | null = null;
  private marginSelectEl: HTMLSelectElement | null = null;
  private scaleInputEl: HTMLInputElement | null = null;
  private scaleValueEl: HTMLElement | null = null;

  private pngToolbarEl: HTMLElement | null = null;
  private pngPresetBtns: Array<{ width: number; el: HTMLButtonElement }> = [];
  private pngWidthInputEl: HTMLInputElement | null = null;
  private pngPadSelectEl: HTMLSelectElement | null = null;
  private pngDestSelectEl: HTMLSelectElement | null = null;

  private summaryEl: HTMLElement | null = null;
  private viewportEl: HTMLElement | null = null;
  private stageEl: HTMLElement | null = null;
  private zoomWrapEl: HTMLElement | null = null;
  private sheetEl: HTMLElement | null = null;
  private scaleBoxEl: HTMLElement | null = null;
  private contentHostEl: HTMLElement | null = null;
  private guidesEl: HTMLElement | null = null;

  constructor(app: App, snapshot: PrintPreviewSnapshot, options: PrintPreviewModalOptions = {}) {
    super(app);
    this.snapshot = snapshot;
    this.renderPreviewFn = options.renderPreview ?? renderPrintPreviewStaticExport;
    this.onExportPngCallback = options.onExportPng;
    this.onExportPdfCallback = options.onExportPdf;
    this.onConfigChangeCallback = options.onConfigChange;
    this.onPngStateChangeCallback = options.onPngStateChange;
    this.onCloseCallback = options.onClose;
    this.hasPngTab = typeof options.onExportPng === "function";
    this.hasPdfExport = typeof options.onExportPdf === "function";
    this.activeTab = options.initialTab === "png" && this.hasPngTab ? "png" : "pdf";
    this.config = {
      ...DEFAULT_PAPER_PREVIEW_CONFIG,
      ...options.initialConfig,
      downscalePercent: clampDownscalePercent(
        options.initialConfig?.downscalePercent ?? DEFAULT_PAPER_PREVIEW_CONFIG.downscalePercent,
      ),
    };
    this.pngState = normalizeExportPngState(options.initialPngState);
  }

  override onOpen(): void {
    this.closed = false;
    this.actionTriggered = false;
    this.modalEl.addClass("vml-print-preview-modal");
    this.updateTitle();
    this.contentEl.empty();
    this.contentEl.addClass("vml-print-preview__body");

    if (this.hasPngTab || this.hasPdfExport) {
      this.buildTopBar();
    }
    this.buildPdfToolbar();
    if (this.hasPngTab) {
      this.buildPngToolbar();
    }
    this.summaryEl = this.contentEl.createDiv({ cls: "vml-print-preview__summary vml-print-preview--hidden" });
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

  private previewScaleFactor(): number {
    const raw = this.hostWindow()?.devicePixelRatio;
    return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 1;
  }

  private effectivePngWidthCss(): number {
    const winWidth = this.hostWindow()?.innerWidth ?? 0;
    return clampPngSheetWidthToWindow(this.pngState.widthPx, winWidth);
  }

  private updateTitle(): void {
    if (this.hasPngTab) {
      const key: MessageKey = this.activeTab === "png" && this.snapshot.range
        ? "exportPreviewTitleSelection"
        : "exportPreviewTitle";
      this.titleEl.setText(t(key, { title: this.snapshot.title }));
      return;
    }
    this.titleEl.setText(t("printPreviewTitle", { title: this.snapshot.title }));
  }

  private buildTopBar(): void {
    const topBar = this.contentEl.createDiv({ cls: "vml-print-preview__topbar" });

    if (this.hasPngTab) {
      const switcher = topBar.createDiv({
        cls: "vml-print-preview__mode-switch",
        attr: { role: "tablist" },
      });
      const pdfBtn = switcher.createEl("button", {
        cls: "vml-print-preview__mode-btn",
        text: t("exportPreviewTabPdf"),
        attr: { type: "button", role: "tab", "aria-selected": "true" },
      });
      const pngBtn = switcher.createEl("button", {
        cls: "vml-print-preview__mode-btn",
        text: t("exportPreviewTabPng"),
        attr: { type: "button", role: "tab", "aria-selected": "false" },
      });
      pdfBtn.addEventListener("click", () => this.switchTab("pdf"));
      pngBtn.addEventListener("click", () => this.switchTab("png"));
      this.pdfTabBtnEl = pdfBtn;
      this.pngTabBtnEl = pngBtn;
    }

    const actionWrap = topBar.createDiv({ cls: "vml-print-preview__actions" });
    const actionBtn = actionWrap.createEl("button", {
      cls: "mod-cta vml-print-preview__action-btn",
      attr: { type: "button" },
    });
    actionBtn.addEventListener("click", () => {
      if (this.activeTab === "png") {
        this.triggerPngExport();
      } else {
        this.triggerPdfExport();
      }
    });
    this.primaryActionBtnEl = actionBtn;
  }

  private buildPdfToolbar(): void {
    const toolbar = this.contentEl.createDiv({ cls: "vml-print-preview__toolbar vml-print-preview__toolbar--pdf" });
    this.pdfToolbarEl = toolbar;

    // Paper preset (matches Obsidian native Export to PDF sizes)
    const paperControl = toolbar.createDiv({ cls: "vml-print-preview__control" });
    paperControl.createSpan({ cls: "vml-print-preview__label", text: t("printPreviewPaper") });
    const paperSelect = paperControl.createEl("select", {
      cls: "dropdown vml-print-preview__select",
      attr: { "aria-label": t("printPreviewPaper") },
    });
    for (const id of PAPER_SIZE_ORDER) {
      paperSelect.createEl("option", { value: id, text: t(paperLabelKey(id)) });
    }
    paperSelect.addEventListener("change", () => {
      const value = paperSelect.value;
      if (PAPER_SIZE_ORDER.includes(value as PaperSizeId)) {
        this.updateConfig({ paper: value as PaperSizeId });
      }
    });
    this.paperSelectEl = paperSelect;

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

    // Margin preset (exact 3 Obsidian native options: default / small / none)
    const marginControl = toolbar.createDiv({ cls: "vml-print-preview__control" });
    marginControl.createSpan({ cls: "vml-print-preview__label", text: t("printPreviewMargin") });
    const marginSelect = marginControl.createEl("select", {
      cls: "dropdown vml-print-preview__select",
      attr: { "aria-label": t("printPreviewMargin") },
    });
    marginSelect.createEl("option", { value: "default", text: t("printPreviewMarginDefault") });
    marginSelect.createEl("option", { value: "small", text: t("printPreviewMarginSmall") });
    marginSelect.createEl("option", { value: "none", text: t("printPreviewMarginNone") });
    marginSelect.addEventListener("change", () => {
      const value = marginSelect.value;
      if (value === "default" || value === "small" || value === "none") {
        this.updateConfig({ margin: value });
      }
    });
    this.marginSelectEl = marginSelect;

    // Scale slider (matches Obsidian native 10-100%, step 1; commits on release to avoid thrashing)
    const scaleControl = toolbar.createDiv({ cls: "vml-print-preview__control vml-print-preview__scale-control" });
    scaleControl.createSpan({ cls: "vml-print-preview__label", text: t("printPreviewScale") });
    const scaleValue = scaleControl.createSpan({
      cls: "vml-print-preview__scale-value",
      text: `${this.config.downscalePercent}%`,
    });
    const scaleInput = scaleControl.createEl("input", {
      cls: "slider vml-print-preview__scale-slider",
      attr: {
        type: "range",
        min: String(MIN_DOWNSCALE_PERCENT),
        max: String(MAX_DOWNSCALE_PERCENT),
        step: "1",
        "aria-label": t("printPreviewScale"),
      },
    });
    scaleInput.addEventListener("input", () => {
      const pct = clampDownscalePercent(Number(scaleInput.value));
      this.syncScaleSliderFill(pct);
      scaleValue.setText(`${pct}%`);
    });
    scaleInput.addEventListener("change", () => {
      const pct = clampDownscalePercent(Number(scaleInput.value));
      this.syncScaleSliderFill(pct);
      scaleValue.setText(`${pct}%`);
      this.updateConfig({ downscalePercent: pct });
    });
    this.scaleInputEl = scaleInput;
    this.scaleValueEl = scaleValue;
  }

  private buildPngToolbar(): void {
    const toolbar = this.contentEl.createDiv({ cls: "vml-print-preview__toolbar vml-print-preview__toolbar--png" });
    this.pngToolbarEl = toolbar;
    this.pngPresetBtns = [];

    // Combined width control: quick preset chips (640 / 800 / 1080) + editable numeric width (320-1600)
    const widthControl = toolbar.createDiv({ cls: "vml-print-preview__control" });
    widthControl.createSpan({ cls: "vml-print-preview__label", text: t("exportPngWidth") });
    const presetGroup = widthControl.createDiv({
      cls: "vml-print-preview__width-presets",
      attr: { role: "group", "aria-label": t("exportPngWidth") },
    });
    for (const preset of PNG_WIDTH_QUICK_PRESETS) {
      const btn = presetGroup.createEl("button", {
        cls: "vml-print-preview__preset-btn",
        text: String(preset),
        attr: { type: "button", "aria-pressed": "false" },
      });
      btn.addEventListener("click", () => {
        this.updatePngState({ widthPx: preset }, true);
      });
      this.pngPresetBtns.push({ width: preset, el: btn });
    }
    const widthInput = widthControl.createEl("input", {
      cls: "vml-print-preview__number-input vml-print-preview__png-width-input",
      attr: {
        type: "number",
        min: String(MIN_PNG_EXPORT_WIDTH_CSS),
        max: String(MAX_PNG_EXPORT_WIDTH_CSS),
        step: "20",
        "aria-label": t("exportPngWidth"),
      },
    });
    const commitWidth = (): void => {
      const trimmed = widthInput.value.trim();
      if (!trimmed) {
        widthInput.value = String(this.pngState.widthPx);
        return;
      }
      const clamped = clampExportPngWidth(Number(trimmed));
      widthInput.value = String(clamped);
      if (clamped !== this.pngState.widthPx) {
        this.updatePngState({ widthPx: clamped }, true);
      }
    };
    widthInput.addEventListener("change", commitWidth);
    widthInput.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commitWidth();
      }
    });
    widthControl.createSpan({ cls: "vml-print-preview__unit", text: "px" });
    this.pngWidthInputEl = widthInput;

    // Padding preset (ascending: 0 / 16 / 32 / 48)
    const padControl = toolbar.createDiv({ cls: "vml-print-preview__control" });
    padControl.createSpan({ cls: "vml-print-preview__label", text: t("exportPngPadding") });
    const padSelect = padControl.createEl("select", {
      cls: "dropdown vml-print-preview__select",
      attr: { "aria-label": t("exportPngPadding") },
    });
    for (const pad of PNG_PADDING_PRESETS) {
      padSelect.createEl("option", { value: String(pad), text: t(paddingLabelKey(pad)) });
    }
    padSelect.addEventListener("change", () => {
      const parsed = Number(padSelect.value);
      if (Number.isFinite(parsed) && parsed >= 0) {
        this.updatePngState({ padCss: parsed }, true);
      }
    });
    this.pngPadSelectEl = padSelect;

    // Save destination (changing destination does not re-render preview)
    const destControl = toolbar.createDiv({ cls: "vml-print-preview__control" });
    destControl.createSpan({ cls: "vml-print-preview__label", text: t("exportPngDestination") });
    const destSelect = destControl.createEl("select", {
      cls: "dropdown vml-print-preview__select",
      attr: { "aria-label": t("exportPngDestination") },
    });
    destSelect.createEl("option", { value: "dialog", text: t("exportPreviewDestShortDialog") });
    destSelect.createEl("option", { value: "vault", text: t("exportPreviewDestShortVault") });
    destSelect.addEventListener("change", () => {
      const value = destSelect.value;
      if (value === "dialog" || value === "vault") {
        this.updatePngState({ destination: value }, false);
      }
    });
    this.pngDestSelectEl = destSelect;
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

    this.scaleBoxEl = this.sheetEl.createDiv({ cls: "vml-print-preview__scale-box" });
    this.contentHostEl = this.scaleBoxEl.createDiv({ cls: "vml-print-preview__content-host" });
    this.guidesEl = this.scaleBoxEl.createDiv({
      cls: "vml-print-preview__guides vml-print-preview--hidden",
      attr: { "aria-hidden": "true" },
    });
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

  private switchTab(tab: ExportPreviewTab): void {
    if (tab === "png" && !this.hasPngTab) {
      return;
    }
    if (tab === this.activeTab) {
      return;
    }
    this.activeTab = tab;
    this.updateTitle();
    this.syncControls();
    this.renderPreview();
  }

  private updateConfig(patch: Partial<PaperPreviewConfig>): void {
    const next: PaperPreviewConfig = {
      paper: patch.paper ?? this.config.paper,
      orientation: patch.orientation ?? this.config.orientation,
      margin: patch.margin ?? this.config.margin,
      downscalePercent: clampDownscalePercent(patch.downscalePercent ?? this.config.downscalePercent),
    };
    if (
      next.paper === this.config.paper
      && next.orientation === this.config.orientation
      && next.margin === this.config.margin
      && next.downscalePercent === this.config.downscalePercent
    ) {
      return;
    }
    this.config = next;
    this.onConfigChangeCallback?.({ ...this.config });
    this.syncControls();
    if (this.activeTab === "pdf") {
      this.renderPreview();
    }
  }

  private updatePngState(patch: Partial<ExportPngModalState>, rerender: boolean): void {
    const next: ExportPngModalState = {
      widthPx: patch.widthPx !== undefined ? clampExportPngWidth(patch.widthPx) : this.pngState.widthPx,
      padCss: patch.padCss ?? this.pngState.padCss,
      destination: patch.destination ?? this.pngState.destination,
    };
    if (
      next.widthPx === this.pngState.widthPx
      && next.padCss === this.pngState.padCss
      && next.destination === this.pngState.destination
    ) {
      return;
    }
    this.pngState = next;
    this.onPngStateChangeCallback?.({ ...this.pngState });
    this.syncControls();
    if (rerender && this.activeTab === "png") {
      this.renderPreview();
    }
  }

  private syncControls(): void {
    const isPdf = this.activeTab === "pdf";

    if (this.pdfTabBtnEl && this.pngTabBtnEl) {
      this.pdfTabBtnEl.toggleClass("is-active", isPdf);
      this.pdfTabBtnEl.setAttribute("aria-selected", isPdf ? "true" : "false");
      this.pngTabBtnEl.toggleClass("is-active", !isPdf);
      this.pngTabBtnEl.setAttribute("aria-selected", !isPdf ? "true" : "false");
    }

    if (this.primaryActionBtnEl) {
      if (isPdf) {
        this.primaryActionBtnEl.toggleClass("vml-print-preview--hidden", !this.hasPdfExport);
        this.primaryActionBtnEl.setText(t("exportPreviewActionPdf"));
        this.primaryActionBtnEl.disabled = false;
      } else {
        this.primaryActionBtnEl.toggleClass("vml-print-preview--hidden", !this.hasPngTab);
        this.primaryActionBtnEl.setText(t("exportPreviewActionPng"));
        this.primaryActionBtnEl.disabled = !hasExportableContent(this.snapshot.source, this.snapshot.range);
      }
    }

    this.pdfToolbarEl?.toggleClass("vml-print-preview--hidden", !isPdf);
    this.pngToolbarEl?.toggleClass("vml-print-preview--hidden", isPdf);

    // PDF controls
    if (this.paperSelectEl) {
      this.paperSelectEl.value = this.config.paper;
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
    }
    if (this.scaleInputEl) {
      this.scaleInputEl.value = String(this.config.downscalePercent);
      this.syncScaleSliderFill(this.config.downscalePercent);
    }
    if (this.scaleValueEl) {
      this.scaleValueEl.setText(`${this.config.downscalePercent}%`);
    }

    // PNG controls
    for (const preset of this.pngPresetBtns) {
      const active = this.pngState.widthPx === preset.width;
      preset.el.toggleClass("is-active", active);
      preset.el.setAttribute("aria-pressed", active ? "true" : "false");
    }
    if (this.pngWidthInputEl) {
      this.pngWidthInputEl.value = String(this.pngState.widthPx);
    }
    if (this.pngPadSelectEl) {
      this.pngPadSelectEl.value = String(this.pngState.padCss);
    }
    if (this.pngDestSelectEl) {
      this.pngDestSelectEl.value = this.pngState.destination;
    }
  }

  private syncScaleSliderFill(percent: number): void {
    if (!this.scaleInputEl) {
      return;
    }
    const span = MAX_DOWNSCALE_PERCENT - MIN_DOWNSCALE_PERCENT;
    const ratio = span > 0 ? Math.max(0, Math.min(1, (percent - MIN_DOWNSCALE_PERCENT) / span)) : 1;
    this.scaleInputEl.setCssProps({ "--slider-fill-ratio": String(ratio) });
  }

  private triggerPngExport(): void {
    if (this.actionTriggered || !this.onExportPngCallback) {
      return;
    }
    if (!hasExportableContent(this.snapshot.source, this.snapshot.range)) {
      return;
    }
    this.actionTriggered = true;
    const stateSnapshot: ExportPngModalState = { ...this.pngState };
    const settings: ExportPngSettings = {
      sheetWidthCss: stateSnapshot.widthPx,
      padCss: stateSnapshot.padCss,
      destination: stateSnapshot.destination,
    };
    this.close();
    this.onExportPngCallback(settings, stateSnapshot);
  }

  private triggerPdfExport(): void {
    if (this.actionTriggered || !this.onExportPdfCallback) {
      return;
    }
    this.actionTriggered = true;
    this.close();
    this.onExportPdfCallback();
  }

  private disposeActiveRender(): void {
    const abort = this.activeAbort;
    this.activeAbort = null;
    abort?.abort();

    const handle = this.activeHandle;
    this.activeHandle = null;
    handle?.dispose();

    this.contentHostEl?.empty();
    this.guidesEl?.empty();
    this.guidesEl?.addClass("vml-print-preview--hidden");
  }

  private renderPreview(): void {
    if (this.closed || !this.sheetEl || !this.scaleBoxEl || !this.contentHostEl || !this.zoomWrapEl) {
      return;
    }

    const generation = ++this.renderGeneration;
    this.clearHighlight();
    this.disposeActiveRender();

    if (this.activeTab === "png") {
      this.renderPngPreview(generation);
      return;
    }
    this.renderPdfPreview(generation);
  }

  private renderPdfPreview(generation: number): void {
    if (!this.sheetEl || !this.scaleBoxEl || !this.contentHostEl || !this.zoomWrapEl) {
      return;
    }
    this.sheetEl.addClass("vml-print-preview__sheet--pdf");
    this.sheetEl.removeClass("vml-print-preview__sheet--png");

    const geometry = computePaperGeometry(this.config);
    const paperWidthCss = `${Number(geometry.paperWidthPx.toFixed(2))}px`;
    const marginCss = `${Number(geometry.marginPx.toFixed(2))}px`;
    const printableWidthCss = `${Number(geometry.printableWidthPx.toFixed(2))}px`;
    const pageHeightCss = `${Number(geometry.printableHeightPx.toFixed(2))}px`;

    // Fixed physical paper outer width + real margins; inner content lays out at printableWidthPx then scales by scaleFactor.
    this.sheetEl.setCssProps({
      "--vml-preview-paper-width": paperWidthCss,
      "--vml-preview-pad-x": marginCss,
      "--vml-preview-pad-y": marginCss,
      "--vml-preview-width": printableWidthCss,
      "--vml-preview-page-height": pageHeightCss,
      "--vml-preview-content-scale": String(geometry.scaleFactor),
    });
    this.scaleBoxEl.setCssProps({ "--vml-preview-scaled-height": "" });
    this.contentHostEl.setCssProps({
      "--vml-preview-width": printableWidthCss,
      "--vml-preview-page-height": pageHeightCss,
    });

    if (!hasExportableContent(this.snapshot.source)) {
      this.isMeasuring = false;
      this.zoomWrapEl.removeClass("vml-print-preview--measuring");
      this.lastUnscaledContentHeight = 0;
      this.lastUnscaledSheetWidth = geometry.paperWidthPx;
      this.lastUnscaledSheetHeight = Math.ceil(2 * geometry.marginPx);
      this.renderStatusSummary(t("printPreviewEmpty"));
      this.updatePresentationZoom();
      return;
    }

    this.renderStatusSummary(t("printPreviewRendering"));
    // Keep zoom & content-scale disabled during unscaled layout & pagination measurement.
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
        this.applyPdfMeasurements(geometry);
        this.isMeasuring = false;
        this.zoomWrapEl?.removeClass("vml-print-preview--measuring");
        this.renderPdfPageGuides(this.lastUnscaledContentHeight, geometry);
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

  private renderPngPreview(generation: number): void {
    if (!this.sheetEl || !this.scaleBoxEl || !this.contentHostEl || !this.zoomWrapEl) {
      return;
    }
    this.sheetEl.addClass("vml-print-preview__sheet--png");
    this.sheetEl.removeClass("vml-print-preview__sheet--pdf");

    const sheetWidthCss = this.effectivePngWidthCss();
    const padCss = this.pngState.padCss;
    const innerWidthCss = Math.max(0, sheetWidthCss - 2 * padCss);

    this.sheetEl.setCssProps({
      "--vml-preview-paper-width": `${sheetWidthCss}px`,
      "--vml-preview-width": `${sheetWidthCss}px`,
      "--vml-preview-pad-x": `${padCss}px`,
      "--vml-preview-pad-y": `${padCss}px`,
      "--vml-preview-page-height": "",
      "--vml-preview-content-scale": "1",
    });
    this.scaleBoxEl.setCssProps({ "--vml-preview-scaled-height": "" });
    this.contentHostEl.setCssProps({
      "--vml-preview-width": `${innerWidthCss}px`,
      "--vml-preview-page-height": "",
    });

    if (!hasExportableContent(this.snapshot.source, this.snapshot.range)) {
      this.isMeasuring = false;
      this.zoomWrapEl.removeClass("vml-print-preview--measuring");
      this.lastUnscaledContentHeight = 0;
      this.lastUnscaledSheetHeight = 0;
      this.lastUnscaledSheetWidth = sheetWidthCss;
      this.renderStatusSummary(t(this.snapshot.range ? "exportPngEmptySelection" : "exportPngEmpty"));
      this.updatePresentationZoom();
      return;
    }

    this.renderStatusSummary(t("exportPreviewPngRendering"));
    this.isMeasuring = true;
    this.zoomWrapEl.addClass("vml-print-preview--measuring");

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    this.activeAbort = controller;

    const handle = this.renderPreviewFn(
      this.app,
      {
        source: this.snapshot.source,
        range: this.snapshot.range,
        sourcePath: this.snapshot.sourcePath,
        container: this.contentHostEl,
        mode: "continuous",
        renderWebEmbeds: true,
        signal: controller?.signal,
      },
    );
    this.activeHandle = handle;

    void handle.ready.then(
      () => {
        if (this.closed || generation !== this.renderGeneration || this.activeHandle !== handle) {
          handle.dispose();
          return;
        }
        this.applyPngMeasurements(sheetWidthCss);
        this.isMeasuring = false;
        this.zoomWrapEl?.removeClass("vml-print-preview--measuring");
        this.updatePngMetricsAndGuides();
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
        console.error("Adjustable Media: PNG preview render failed", error);
        this.renderStatusSummary(t("exportPreviewPngFailed"));
        this.updatePresentationZoom();
      },
    );
  }

  private measureUnscaledContentHeight(): number {
    const contentEl = this.contentHostEl?.querySelector<HTMLElement>(":scope > .vml-static-content")
      ?? this.contentHostEl;
    if (!contentEl) {
      return 0;
    }
    // During --measuring transform is none, so both offsetHeight and getBoundingClientRect() are unscaled.
    // Afterwards, CSS transform: scale() changes getBoundingClientRect() but never offsetHeight.
    if (this.isMeasuring) {
      return Math.max(contentEl.offsetHeight || 0, contentEl.getBoundingClientRect().height || 0);
    }
    return contentEl.offsetHeight || 0;
  }

  private applyPdfMeasurements(geometry: ReturnType<typeof computePaperGeometry>): void {
    const contentHeight = this.measureUnscaledContentHeight();
    const scaledContentHeight = contentHeight > 0 ? Math.ceil(contentHeight * geometry.scaleFactor) : 0;
    this.scaleBoxEl?.setCssProps({
      "--vml-preview-scaled-height": scaledContentHeight > 0 ? `${scaledContentHeight}px` : "",
    });
    this.lastUnscaledContentHeight = contentHeight;
    this.lastUnscaledSheetWidth = geometry.paperWidthPx;
    this.lastUnscaledSheetHeight = Math.ceil(scaledContentHeight + 2 * geometry.marginPx);
  }

  private applyPngMeasurements(sheetWidthCss: number): void {
    const contentHeight = this.measureUnscaledContentHeight();
    const sheetRect = this.sheetEl?.getBoundingClientRect();
    const rectHeight = sheetRect?.height || 0;
    const scrollHeight = this.sheetEl?.scrollHeight || 0;
    const measuredSheetHeight = rectHeight > 0 && Math.abs(scrollHeight - rectHeight) <= 2
      ? rectHeight
      : Math.max(this.sheetEl?.offsetHeight || 0, rectHeight, scrollHeight);
    this.lastUnscaledContentHeight = contentHeight;
    this.lastUnscaledSheetWidth = sheetWidthCss;
    this.lastUnscaledSheetHeight = measuredSheetHeight > 0
      ? measuredSheetHeight
      : contentHeight + 2 * this.pngState.padCss;
  }

  private refreshUnscaledSheetMetrics(): void {
    if (!this.sheetEl || !this.contentHostEl) {
      return;
    }
    const nextContentHeight = this.measureUnscaledContentHeight();
    if (this.activeTab === "pdf") {
      if (nextContentHeight > 0 && Math.abs(nextContentHeight - this.lastUnscaledContentHeight) >= 1) {
        const geometry = computePaperGeometry(this.config);
        this.applyPdfMeasurements(geometry);
        this.renderPdfPageGuides(this.lastUnscaledContentHeight, geometry);
      }
      return;
    }

    const nextSheetHeight = Math.max(this.sheetEl.offsetHeight || 0, this.sheetEl.scrollHeight || 0);
    const sheetHeightChanged = nextSheetHeight > 0 && Math.abs(nextSheetHeight - this.lastUnscaledSheetHeight) >= 1;
    const contentHeightChanged = nextContentHeight > 0 && Math.abs(nextContentHeight - this.lastUnscaledContentHeight) >= 1;
    if (sheetHeightChanged || contentHeightChanged) {
      this.lastUnscaledContentHeight = nextContentHeight || this.lastUnscaledContentHeight;
      this.lastUnscaledSheetHeight = nextSheetHeight > 0
        ? nextSheetHeight
        : this.lastUnscaledContentHeight + 2 * this.pngState.padCss;
      this.updatePngMetricsAndGuides();
    }
  }

  private availableViewportWidth(): number {
    if (!this.viewportEl) {
      return 0;
    }
    const rawWidth = this.viewportEl.clientWidth || this.viewportEl.getBoundingClientRect().width || 0;
    if (rawWidth <= 0) {
      return 0;
    }
    const win = this.hostWindow();
    if (win && typeof win.getComputedStyle === "function") {
      try {
        const style = win.getComputedStyle(this.viewportEl);
        const padLeft = parseFloat(style?.paddingLeft ?? "0") || 0;
        const padRight = parseFloat(style?.paddingRight ?? "0") || 0;
        const contentBoxWidth = rawWidth - padLeft - padRight;
        if (contentBoxWidth > 0) {
          return contentBoxWidth;
        }
      } catch {
        // Fall back to rawWidth
      }
    }
    return rawWidth;
  }

  private updatePresentationZoom(): void {
    if (!this.viewportEl || !this.stageEl || !this.zoomWrapEl) {
      return;
    }
    const sheetOuterWidth = this.lastUnscaledSheetWidth > 0
      ? this.lastUnscaledSheetWidth
      : (this.activeTab === "png"
        ? this.effectivePngWidthCss()
        : computePaperGeometry(this.config).paperWidthPx);
    const availableWidth = this.availableViewportWidth();
    const zoom = computeFitScale(availableWidth, sheetOuterWidth);

    this.zoomWrapEl.setCssProps({ "--vml-preview-zoom": String(zoom) });
    if (zoom < 0.999) {
      this.stageEl.setCssProps({
        "--vml-preview-stage-width": `${Math.ceil(sheetOuterWidth * zoom)}px`,
        "--vml-preview-stage-height": this.lastUnscaledSheetHeight > 0
          ? `${Math.ceil(this.lastUnscaledSheetHeight * zoom)}px`
          : "auto",
      });
    } else {
      this.stageEl.setCssProps({
        "--vml-preview-stage-width": "",
        "--vml-preview-stage-height": "",
      });
    }
  }

  private updatePngMetricsAndGuides(): void {
    const sheetWidthCss = this.effectivePngWidthCss();
    const padCss = this.pngState.padCss;
    const dpr = this.previewScaleFactor();
    const measuredHeightCss = this.lastUnscaledSheetHeight > 0
      ? this.lastUnscaledSheetHeight
      : this.lastUnscaledContentHeight + 2 * padCss;
    const widthPx = cssToPx(sheetWidthCss, dpr);
    const heightPx = cssToPx(measuredHeightCss, dpr);
    const parts = planPngParts(heightPx, widthPx);

    if (this.guidesEl) {
      this.guidesEl.empty();
      const hasSplit = parts.length > 1;
      this.guidesEl.toggleClass("vml-print-preview--hidden", !hasSplit);
      if (hasSplit) {
        for (const part of parts) {
          if (part.index === 0) continue;
          const offsetCss = Math.max(0, part.startY / dpr - padCss);
          const line = this.guidesEl.createDiv({
            cls: "vml-print-preview__guide-line vml-print-preview__guide-line--png",
          });
          line.setCssProps({ "--vml-guide-top": `${Number(offsetCss.toFixed(2))}px` });
          line.createSpan({
            cls: "vml-print-preview__guide-label",
            text: t("exportPreviewPngGuideLabel", { part: String(part.index + 1) }),
          });
        }
      }
    }

    this.renderPngSummary(widthPx, heightPx, parts.length, sheetWidthCss);
  }

  private renderPngSummary(
    widthPx: number,
    heightPx: number,
    partCount: number,
    effectiveWidthCss: number,
  ): void {
    if (!this.summaryEl) {
      return;
    }
    this.summaryEl.empty();
    this.summaryEl.removeClass("vml-print-preview--hidden");

    const segments: string[] = [];
    if (this.snapshot.range) {
      segments.push(t("exportPreviewPngSelectionPrefix"));
    }
    segments.push(
      partCount > 1
        ? t("exportPreviewPngSummaryParts", {
          width: String(widthPx),
          height: String(heightPx),
          count: String(partCount),
        })
        : t("exportPreviewPngSummarySingle", {
          width: String(widthPx),
          height: String(heightPx),
        }),
    );

    this.summaryEl.createSpan({
      cls: "vml-print-preview__status",
      text: segments.join(" · "),
    });

    if (effectiveWidthCss < this.pngState.widthPx) {
      this.summaryEl.createSpan({
        cls: "vml-print-preview__hint",
        text: t("exportPreviewPngClampedHint", { width: String(effectiveWidthCss) }),
      });
    }
  }

  private renderPdfPageGuides(
    contentHeightPx: number,
    geometry: ReturnType<typeof computePaperGeometry>,
  ): void {
    if (!this.guidesEl) {
      return;
    }
    this.guidesEl.empty();
    const offsets = computePageGuideOffsets(contentHeightPx, geometry.printableHeightPx);
    this.guidesEl.toggleClass("vml-print-preview--hidden", offsets.length === 0);
    offsets.forEach((offset, index) => {
      const scaledTop = offset * geometry.scaleFactor;
      const line = this.guidesEl!.createDiv({ cls: "vml-print-preview__guide-line" });
      line.setCssProps({ "--vml-guide-top": `${Number(scaledTop.toFixed(2))}px` });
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
    this.summaryEl.removeClass("vml-print-preview--hidden");
    this.summaryEl.createSpan({ cls: "vml-print-preview__status", text });
  }

  private pdfMatchHintText(): string {
    return t("exportPreviewPdfMatchHint", {
      paper: t(paperLabelKey(this.config.paper)),
      orientation: t(this.config.orientation === "landscape" ? "printPreviewLandscape" : "printPreviewPortrait"),
      margin: t(marginLabelKey(this.config.margin)),
      scale: `${this.config.downscalePercent}%`,
    });
  }

  private renderDowngradeSummary(report: PrintPaginationReport): void {
    if (!this.summaryEl) {
      return;
    }
    this.summaryEl.empty();

    const unfloatedCount = report.unfloated.length;
    const stackedCount = report.stacked.length;

    if (unfloatedCount === 0 && stackedCount === 0) {
      if (!this.hasPdfExport) {
        this.summaryEl.addClass("vml-print-preview--hidden");
        return;
      }
      this.summaryEl.removeClass("vml-print-preview--hidden");
      this.summaryEl.createSpan({
        cls: "vml-print-preview__hint vml-print-preview__hint--solo",
        text: this.pdfMatchHintText(),
      });
      return;
    }

    this.summaryEl.removeClass("vml-print-preview--hidden");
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
    if (this.hasPdfExport) {
      this.summaryEl.createSpan({
        cls: "vml-print-preview__hint",
        text: this.pdfMatchHintText(),
      });
    }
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
 * Registers the cross-platform "Preview print layout" command (desktop & mobile, no default hotkey),
 * adds a single unified "Export preview…" note menu entry beside native PDF export (always full note),
 * and ensures plugin unload closes any open modal.
 */
export function registerPrintPreviewCommand(
  plugin: Plugin,
  options?: RegisterPrintPreviewOptions,
): void {
  let unloaded = false;

  plugin.register(() => {
    unloaded = true;
    closeActiveExportPreviewModal();
  });

  const openForView = (view: MarkdownView): boolean => {
    if (unloaded || !view.file) {
      return false;
    }
    const snapshot = capturePrintPreviewSnapshot(plugin.app, view);
    if (!snapshot) {
      return false;
    }
    const onExportPdf = hasCommand(plugin.app, NATIVE_EXPORT_PDF_COMMAND_ID)
      ? () => {
        openNativePdfExportForView(plugin.app, view);
      }
      : undefined;
    const onExportPng = options?.createPngExportHandler?.(view);
    openSharedExportPreviewModal(plugin.app, snapshot, {
      initialTab: "pdf",
      initialPngState: options?.getInitialPngState?.(),
      renderPreview: options?.renderPreview,
      onExportPdf,
      onExportPng,
      onPngStateChange: options?.onPngStateChange,
    });
    return true;
  };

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
      return openForView(view);
    },
  });

  plugin.registerEvent(plugin.app.workspace.on("file-menu", (menu, file, _source, leaf) => {
    if (unloaded) {
      return;
    }
    const view = leaf?.view instanceof MarkdownView && leaf.view.file && leaf.view.file.path === file.path
      ? leaf.view
      : null;
    if (!view) {
      return;
    }
    menu.addItem((item) => item
      .setTitle(t("menuExportPreview"))
      .setIcon("printer")
      .setSection("action")
      .onClick(() => {
        openForView(view);
      }));
  }));
}
