export type ExportPngDestination = "dialog" | "vault";

export interface ExportPngSettings {
  readonly sheetWidthCss: number;
  readonly padCss: number;
  readonly destination: ExportPngDestination;
}

export interface ExportPngModalState {
  widthPx: number;
  padCss: number;
  destination: ExportPngDestination;
}

export const MIN_PNG_EXPORT_WIDTH_CSS = 320;
export const MAX_PNG_EXPORT_WIDTH_CSS = 1600;
export const PNG_WIDTH_QUICK_PRESETS = [640, 800, 1080] as const;
export const PNG_PADDING_PRESETS = [0, 16, 32, 48] as const;

export const DEFAULT_PNG_EXPORT_STATE: ExportPngModalState = {
  widthPx: 800,
  padCss: 32,
  destination: "dialog",
};

export function clampExportPngWidth(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_PNG_EXPORT_STATE.widthPx;
  return Math.max(MIN_PNG_EXPORT_WIDTH_CSS, Math.min(MAX_PNG_EXPORT_WIDTH_CSS, Math.round(raw)));
}

export function clampPngSheetWidthToWindow(requestedWidthCss: number, windowInnerWidth: number): number {
  const clamped = clampExportPngWidth(requestedWidthCss);
  if (!Number.isFinite(windowInnerWidth) || windowInnerWidth <= 0) {
    return clamped;
  }
  return Math.min(clamped, windowInnerWidth);
}

export function normalizeExportPngState(
  initial?: Partial<ExportPngModalState>,
): ExportPngModalState {
  const rawPad = initial?.padCss;
  const padCss = typeof rawPad === "number" && Number.isFinite(rawPad) && rawPad >= 0
    ? rawPad
    : DEFAULT_PNG_EXPORT_STATE.padCss;
  const destination: ExportPngDestination =
    initial?.destination === "vault" || initial?.destination === "dialog"
      ? initial.destination
      : DEFAULT_PNG_EXPORT_STATE.destination;
  return {
    widthPx: clampExportPngWidth(initial?.widthPx ?? DEFAULT_PNG_EXPORT_STATE.widthPx),
    padCss,
    destination,
  };
}
