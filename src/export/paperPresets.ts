export type PaperSizeId = "a4" | "letter" | "custom";
export type PaperOrientation = "portrait" | "landscape";
export type PaperMarginId = "default" | "none" | "narrow" | "wide";

export interface PaperPresetSpec {
  readonly id: Exclude<PaperSizeId, "custom">;
  readonly widthMm: number;
  readonly heightMm: number;
}

export interface PaperPreviewConfig {
  readonly paper: PaperSizeId;
  readonly orientation: PaperOrientation;
  readonly margin: PaperMarginId;
  readonly downscalePercent: number;
  readonly customWidthPx: number;
}

export interface PaperGeometry {
  readonly paperWidthMm: number | null;
  readonly paperHeightMm: number | null;
  readonly marginMm: number;
  readonly downscalePercent: number;
  readonly printableWidthPx: number;
  readonly printableHeightPx: number;
}

export const CSS_PX_PER_MM = 96 / 25.4;

export const MIN_CUSTOM_WIDTH_PX = 320;
export const MAX_CUSTOM_WIDTH_PX = 1400;
export const DEFAULT_CUSTOM_WIDTH_PX = 700;

export const MIN_DOWNSCALE_PERCENT = 50;
export const MAX_DOWNSCALE_PERCENT = 100;
export const DEFAULT_DOWNSCALE_PERCENT = 100;
export const DOWNSCALE_PRESETS = [100, 90, 80, 75] as const;

export const PAPER_PRESETS: Record<Exclude<PaperSizeId, "custom">, PaperPresetSpec> = {
  a4: { id: "a4", widthMm: 210, heightMm: 297 },
  letter: { id: "letter", widthMm: 215.9, heightMm: 279.4 },
};

/**
 * Margin presets modeled after Obsidian / Electron PDF export:
 * - default: 10 mm (~0.4 in, Electron printToPDF default)
 * - none: 0 mm
 * - narrow: 6 mm (~0.24 in, Obsidian minimum margin)
 * - wide: 25 mm (~1 in, standard wide print margin)
 */
export const MARGIN_PRESETS_MM: Record<PaperMarginId, number> = {
  default: 10,
  none: 0,
  narrow: 6,
  wide: 25,
};

export const DEFAULT_PAPER_PREVIEW_CONFIG: PaperPreviewConfig = {
  paper: "a4",
  orientation: "portrait",
  margin: "default",
  downscalePercent: DEFAULT_DOWNSCALE_PERCENT,
  customWidthPx: DEFAULT_CUSTOM_WIDTH_PX,
};

export function clampCustomWidthPx(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_CUSTOM_WIDTH_PX;
  }
  return Math.min(MAX_CUSTOM_WIDTH_PX, Math.max(MIN_CUSTOM_WIDTH_PX, value));
}

export function clampDownscalePercent(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_DOWNSCALE_PERCENT;
  }
  return Math.min(MAX_DOWNSCALE_PERCENT, Math.max(MIN_DOWNSCALE_PERCENT, value));
}

/**
 * Computes exact printable CSS pixel dimensions for the selected paper preset, orientation,
 * margin, and PDF downscale percentage. For `custom`, `customWidthPx` is used directly as the
 * printable width (clamped to 320..1400 px) with standard A4 aspect height.
 */
export function computePaperGeometry(config: PaperPreviewConfig): PaperGeometry {
  if (config.paper === "custom") {
    const printableWidthPx = clampCustomWidthPx(config.customWidthPx);
    const aspect = config.orientation === "landscape"
      ? PAPER_PRESETS.a4.widthMm / PAPER_PRESETS.a4.heightMm
      : PAPER_PRESETS.a4.heightMm / PAPER_PRESETS.a4.widthMm;
    return {
      paperWidthMm: null,
      paperHeightMm: null,
      marginMm: 0,
      downscalePercent: DEFAULT_DOWNSCALE_PERCENT,
      printableWidthPx,
      printableHeightPx: printableWidthPx * aspect,
    };
  }

  const preset = PAPER_PRESETS[config.paper];
  const paperWidthMm = config.orientation === "landscape" ? preset.heightMm : preset.widthMm;
  const paperHeightMm = config.orientation === "landscape" ? preset.widthMm : preset.heightMm;
  const marginMm = MARGIN_PRESETS_MM[config.margin];
  const downscalePercent = clampDownscalePercent(config.downscalePercent);
  const scaleFactor = downscalePercent / 100;

  return {
    paperWidthMm,
    paperHeightMm,
    marginMm,
    downscalePercent,
    printableWidthPx: (Math.max(0, paperWidthMm - 2 * marginMm) * CSS_PX_PER_MM) / scaleFactor,
    printableHeightPx: (Math.max(0, paperHeightMm - 2 * marginMm) * CSS_PX_PER_MM) / scaleFactor,
  };
}

/**
 * Presentation-only zoom factor to fit a wide paper sheet inside a narrower modal viewport.
 * Never alters the sheet's measured printable width.
 */
export function computeFitScale(availableStageWidthPx: number, printableWidthPx: number): number {
  if (
    !Number.isFinite(availableStageWidthPx)
    || availableStageWidthPx <= 0
    || !Number.isFinite(printableWidthPx)
    || printableWidthPx <= 0
  ) {
    return 1;
  }
  return Math.min(1, availableStageWidthPx / printableWidthPx);
}

/**
 * Computes approximate page-break guide Y-offsets (`printableHeightPx`, `2 * printableHeightPx`, ...)
 * strictly above the bottom edge of the rendered content.
 */
export function computePageGuideOffsets(
  contentHeightPx: number,
  printableHeightPx: number,
  maxGuides = 200,
): number[] {
  if (
    !Number.isFinite(contentHeightPx)
    || contentHeightPx <= 0
    || !Number.isFinite(printableHeightPx)
    || printableHeightPx <= 0
  ) {
    return [];
  }
  const limit = Number.isFinite(maxGuides) ? Math.max(0, Math.floor(maxGuides)) : 200;
  const offsets: number[] = [];
  for (let page = 1; offsets.length < limit; page += 1) {
    const y = page * printableHeightPx;
    if (y >= contentHeightPx - 1) {
      break;
    }
    offsets.push(y);
  }
  return offsets;
}
