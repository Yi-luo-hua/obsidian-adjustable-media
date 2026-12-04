export type PaperSizeId = "a3" | "a4" | "a5" | "legal" | "letter" | "tabloid";
export type PaperOrientation = "portrait" | "landscape";
export type PaperMarginId = "default" | "small" | "none";

export interface PaperPresetSpec {
  readonly id: PaperSizeId;
  readonly widthMm: number;
  readonly heightMm: number;
}

export interface PaperPreviewConfig {
  readonly paper: PaperSizeId;
  readonly orientation: PaperOrientation;
  readonly margin: PaperMarginId;
  readonly downscalePercent: number;
}

export interface PaperGeometry {
  readonly paperWidthMm: number;
  readonly paperHeightMm: number;
  readonly paperWidthPx: number;
  readonly paperHeightPx: number;
  readonly marginMm: number;
  readonly marginPx: number;
  readonly contentBoxWidthPx: number;
  readonly contentBoxHeightPx: number;
  readonly downscalePercent: number;
  readonly scaleFactor: number;
  readonly printableWidthPx: number;
  readonly printableHeightPx: number;
}

export const CSS_PX_PER_MM = 96 / 25.4;

export const MIN_DOWNSCALE_PERCENT = 10;
export const MAX_DOWNSCALE_PERCENT = 100;
export const DEFAULT_DOWNSCALE_PERCENT = 100;

export const PAPER_SIZE_ORDER: readonly PaperSizeId[] = [
  "a4",
  "letter",
  "a5",
  "a3",
  "legal",
  "tabloid",
] as const;

export const PAPER_PRESETS: Record<PaperSizeId, PaperPresetSpec> = {
  a3: { id: "a3", widthMm: 297, heightMm: 420 },
  a4: { id: "a4", widthMm: 210, heightMm: 297 },
  a5: { id: "a5", widthMm: 148, heightMm: 210 },
  legal: { id: "legal", widthMm: 215.9, heightMm: 355.6 },
  letter: { id: "letter", widthMm: 215.9, heightMm: 279.4 },
  tabloid: { id: "tabloid", widthMm: 279.4, heightMm: 431.8 },
};

/**
 * Margin presets matching Obsidian desktop's native Export to PDF dropdown:
 * - default (`0`): Electron `printToPDF` default margin (0.4 in = 10.16 mm)
 * - small (`2`): Obsidian desktop passes zero margins on this export path (0 mm)
 * - none (`1`): 0 mm
 */
export const MARGIN_PRESETS_MM: Record<PaperMarginId, number> = {
  default: 10.16,
  small: 0,
  none: 0,
};

export const DEFAULT_PAPER_PREVIEW_CONFIG: PaperPreviewConfig = {
  paper: "a4",
  orientation: "portrait",
  margin: "default",
  downscalePercent: DEFAULT_DOWNSCALE_PERCENT,
};

export function clampDownscalePercent(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_DOWNSCALE_PERCENT;
  }
  return Math.round(Math.min(MAX_DOWNSCALE_PERCENT, Math.max(MIN_DOWNSCALE_PERCENT, value)));
}

/**
 * Computes fixed physical sheet dimensions, actual paper margins, inner content box,
 * and scale-expanded layout dimensions (`printableWidthPx = contentBoxWidthPx / scaleFactor`)
 * matching Electron's PDF layout + scaling behavior.
 */
export function computePaperGeometry(config: PaperPreviewConfig): PaperGeometry {
  const preset = PAPER_PRESETS[config.paper] ?? PAPER_PRESETS.a4;
  const paperWidthMm = config.orientation === "landscape" ? preset.heightMm : preset.widthMm;
  const paperHeightMm = config.orientation === "landscape" ? preset.widthMm : preset.heightMm;
  const paperWidthPx = paperWidthMm * CSS_PX_PER_MM;
  const paperHeightPx = paperHeightMm * CSS_PX_PER_MM;
  const marginMm = MARGIN_PRESETS_MM[config.margin] ?? MARGIN_PRESETS_MM.default;
  const marginPx = marginMm * CSS_PX_PER_MM;
  const contentBoxWidthPx = Math.max(0, paperWidthPx - 2 * marginPx);
  const contentBoxHeightPx = Math.max(0, paperHeightPx - 2 * marginPx);
  const downscalePercent = clampDownscalePercent(config.downscalePercent);
  const scaleFactor = downscalePercent / 100;

  return {
    paperWidthMm,
    paperHeightMm,
    paperWidthPx,
    paperHeightPx,
    marginMm,
    marginPx,
    contentBoxWidthPx,
    contentBoxHeightPx,
    downscalePercent,
    scaleFactor,
    printableWidthPx: contentBoxWidthPx / scaleFactor,
    printableHeightPx: contentBoxHeightPx / scaleFactor,
  };
}

/**
 * Presentation-only zoom factor to fit a wide paper sheet inside a narrower modal viewport.
 * Never alters the sheet's measured printable width.
 */
export function computeFitScale(availableStageWidthPx: number, sheetOuterWidthPx: number): number {
  if (
    !Number.isFinite(availableStageWidthPx)
    || availableStageWidthPx <= 0
    || !Number.isFinite(sheetOuterWidthPx)
    || sheetOuterWidthPx <= 0
  ) {
    return 1;
  }
  return Math.min(1, availableStageWidthPx / sheetOuterWidthPx);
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
