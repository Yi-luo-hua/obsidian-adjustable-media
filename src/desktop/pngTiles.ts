/**
 * Pure native-pixel tiling, fractional-DPI coordinate mapping, color sentinel helpers,
 * and multi-part splitting for desktop PNG capture.
 *
 * No value imports from `obsidian`, Node, or Electron so `node --test` executes directly.
 */

export const MAX_PNG_PART_EDGE = 16384;
export const MAX_PNG_PART_PIXELS = 16_000_000;
export const DEFAULT_TILE_OVERLAP_CSS_PX = 8;
export const DEFAULT_SENTINEL_TOLERANCE = 16;

export type RgbColor = readonly [number, number, number];

export interface CaptureScale {
  readonly scaleX: number;
  readonly scaleY: number;
}

export interface HorizontalCrop {
  readonly srcX: number;
  readonly widthPx: number;
}

export interface TileSliceInput {
  /** Total sheet height in CSS pixels. */
  readonly sheetHeightCss: number;
  /** Visible scroll viewport height in CSS pixels (`viewport.clientHeight`). */
  readonly viewportHeightCss: number;
  /** Viewport top edge in window CSS pixels (`viewport.getBoundingClientRect().top`). */
  readonly viewportTopCss: number;
  /** Captured full-window bitmap height in native pixels. */
  readonly bitmapHeightPx: number;
  /** Actual clamped `scrollTop` read back from `.vml-png-viewport` (sheet-relative CSS px). */
  readonly actualScrollTopCss: number;
  /** Vertical scale (native pixels per CSS pixel). */
  readonly scaleY: number;
  /** Native pixel rows of the sheet already emitted by earlier tiles. */
  readonly emittedHeightPx: number;
  /** True for the last planned tile or once scrollTop can no longer advance. */
  readonly isLastTile: boolean;
  /** Overlap between adjacent tiles in CSS pixels (default `DEFAULT_TILE_OVERLAP_CSS_PX`). */
  readonly overlapCss?: number;
}

export interface TileCopySlice {
  /** Source Y row inside the captured full-window bitmap (native px). */
  readonly srcY: number;
  /** Destination Y row inside the virtual full-height sheet image (native px). */
  readonly dstY: number;
  /** Number of native pixel rows to copy (0 when nothing new is covered). */
  readonly heightPx: number;
  /** Updated cumulative emitted height (`dstY + heightPx`, monotonic). */
  readonly nextEmittedHeightPx: number;
  /** Total sheet height in native pixels (`cssToPx(sheetHeightCss, scaleY)`). */
  readonly totalHeightPx: number;
}

export interface PngPartSpec {
  /** Zero-based part index. */
  readonly index: number;
  /** Inclusive start row in the virtual full-height sheet (native px). */
  readonly startY: number;
  /** Exclusive end row in the virtual full-height sheet (native px). */
  readonly endY: number;
  /** Height of this part (`endY - startY`). */
  readonly heightPx: number;
}

export interface PartTileCopy {
  /** Source Y row inside the captured full-window bitmap (native px). */
  readonly srcY: number;
  /** Destination Y row inside this part's canvas (native px). */
  readonly dstY: number;
  /** Number of native pixel rows to copy into this part. */
  readonly heightPx: number;
}

/**
 * High-chroma sentinel palette with >= 96 L-infinity channel distance from any grayscale
 * theme surface and >= 96 distance between every pair of entries.
 */
const SENTINEL_PALETTE: readonly RgbColor[] = [
  [255, 0, 128],
  [0, 224, 96],
  [32, 112, 255],
  [255, 176, 0],
  [176, 0, 255],
  [0, 208, 240],
  [240, 32, 0],
  [128, 240, 0],
];

/** Monotonic cumulative mapping `P(y) = Math.round(y * scale)` from CSS px to native pixels. */
export function cssToPx(css: number, scale: number): number {
  return Math.round(css * scale);
}

/**
 * Calibrate horizontal/vertical capture scales from the actual captured bitmap dimensions vs
 * window inner dimensions. When `devicePixelRatio` matches the bitmap within 1.5px on both
 * axes, use the exact DPR to avoid cumulative drift on tall documents.
 */
export function calibrateCaptureScale(
  bitmapWidthPx: number,
  bitmapHeightPx: number,
  winWidthCss: number,
  winHeightCss: number,
  devicePixelRatio?: number,
): CaptureScale {
  if (winWidthCss <= 0 || winHeightCss <= 0 || bitmapWidthPx <= 0 || bitmapHeightPx <= 0) {
    return { scaleX: 1, scaleY: 1 };
  }
  if (
    typeof devicePixelRatio === "number"
    && Number.isFinite(devicePixelRatio)
    && devicePixelRatio > 0
    && Math.abs(winWidthCss * devicePixelRatio - bitmapWidthPx) <= 1.5
    && Math.abs(winHeightCss * devicePixelRatio - bitmapHeightPx) <= 1.5
  ) {
    return { scaleX: devicePixelRatio, scaleY: devicePixelRatio };
  }
  return {
    scaleX: bitmapWidthPx / winWidthCss,
    scaleY: bitmapHeightPx / winHeightCss,
  };
}

/** Map the horizontal sheet bounds into native bitmap pixels, clamped to `[0, bitmapWidthPx]`. */
export function computeHorizontalCrop(
  sheetLeftCss: number,
  sheetWidthCss: number,
  bitmapWidthPx: number,
  scaleX: number,
): HorizontalCrop {
  if (bitmapWidthPx <= 0 || sheetWidthCss <= 0 || scaleX <= 0) {
    return { srcX: 0, widthPx: 0 };
  }
  const leftPx = Math.max(0, Math.min(bitmapWidthPx, cssToPx(sheetLeftCss, scaleX)));
  const rightPx = Math.max(leftPx, Math.min(bitmapWidthPx, cssToPx(sheetLeftCss + sheetWidthCss, scaleX)));
  return { srcX: leftPx, widthPx: rightPx - leftPx };
}

/**
 * Plan `.vml-png-viewport` `scrollTop` targets (CSS px) to cover `[0, sheetHeightCss]`
 * with `overlapCss` between consecutive tiles so rounding never opens a seam.
 */
export function planTileScrollPositions(
  sheetHeightCss: number,
  viewportHeightCss: number,
  overlapCss: number = DEFAULT_TILE_OVERLAP_CSS_PX,
): number[] {
  if (sheetHeightCss <= 0 || viewportHeightCss <= 0) {
    return [];
  }
  if (sheetHeightCss <= viewportHeightCss) {
    return [0];
  }
  const effectiveOverlap = Math.max(0, Math.min(overlapCss, Math.floor(viewportHeightCss / 4)));
  const stepCss = Math.max(1, viewportHeightCss - effectiveOverlap);
  const maxScrollCss = Math.max(0, sheetHeightCss - viewportHeightCss);
  const positions: number[] = [0];
  let current = 0;
  while (current + viewportHeightCss < sheetHeightCss) {
    const next = Math.min(current + stepCss, maxScrollCss);
    if (next <= current) break;
    positions.push(next);
    current = next;
  }
  return positions;
}

/**
 * Compute the exact half-open native pixel row slice `[dstY, dstY + heightPx)` to copy from
 * the current tile bitmap using actual clamped `scrollTop`. Adjacent tiles share an exact
 * integer pixel boundary (`nextEmittedHeightPx`), emitting every native row exactly once.
 */
export function computeTileCopySlice(input: TileSliceInput): TileCopySlice {
  const {
    sheetHeightCss,
    viewportHeightCss,
    viewportTopCss,
    bitmapHeightPx,
    actualScrollTopCss,
    scaleY,
    emittedHeightPx,
    isLastTile,
    overlapCss = DEFAULT_TILE_OVERLAP_CSS_PX,
  } = input;

  const totalHeightPx = Math.max(0, cssToPx(sheetHeightCss, scaleY));
  if (totalHeightPx === 0 || viewportHeightCss <= 0 || bitmapHeightPx <= 0 || scaleY <= 0) {
    return {
      srcY: 0,
      dstY: emittedHeightPx,
      heightPx: 0,
      nextEmittedHeightPx: emittedHeightPx,
      totalHeightPx,
    };
  }

  const viewportTopPx = Math.max(0, cssToPx(viewportTopCss, scaleY));
  const viewportBottomPx = Math.min(bitmapHeightPx, cssToPx(viewportTopCss + viewportHeightCss, scaleY));
  const viewportHeightPx = Math.max(0, viewportBottomPx - viewportTopPx);
  const scrollPx = Math.max(0, cssToPx(actualScrollTopCss, scaleY));

  const visibleStartPx = Math.min(totalHeightPx, scrollPx);
  const visibleEndPx = Math.min(totalHeightPx, scrollPx + viewportHeightPx);
  const startPx = Math.max(emittedHeightPx, visibleStartPx);

  const effectiveOverlapCss = Math.max(0, Math.min(overlapCss, Math.floor(viewportHeightCss / 4)));
  const trimBottomPx = isLastTile || visibleEndPx >= totalHeightPx
    ? 0
    : Math.floor(cssToPx(effectiveOverlapCss, scaleY) / 2);

  let endPx = visibleEndPx - trimBottomPx;
  if (endPx <= startPx) {
    endPx = visibleEndPx;
  }
  endPx = Math.min(totalHeightPx, Math.max(startPx, endPx));

  const heightPx = Math.max(0, endPx - startPx);
  const srcY = viewportTopPx + (startPx - scrollPx);

  return {
    srcY,
    dstY: startPx,
    heightPx,
    nextEmittedHeightPx: Math.max(emittedHeightPx, endPx),
    totalHeightPx,
  };
}

/**
 * Split a virtual sheet of `widthPx x totalHeightPx` into contiguous PNG parts that each
 * satisfy both `height <= maxEdge` and `widthPx * height <= maxPixels`.
 */
export function planPngParts(
  totalHeightPx: number,
  widthPx: number,
  maxEdge: number = MAX_PNG_PART_EDGE,
  maxPixels: number = MAX_PNG_PART_PIXELS,
): PngPartSpec[] {
  if (totalHeightPx <= 0 || widthPx <= 0 || maxEdge <= 0 || maxPixels <= 0) {
    return [];
  }
  const maxHeightByPixels = Math.max(1, Math.floor(maxPixels / widthPx));
  const maxPartHeight = Math.max(1, Math.min(maxEdge, maxHeightByPixels));
  const parts: PngPartSpec[] = [];
  let startY = 0;
  let index = 0;
  while (startY < totalHeightPx) {
    const endY = Math.min(totalHeightPx, startY + maxPartHeight);
    parts.push({
      index,
      startY,
      endY,
      heightPx: endY - startY,
    });
    startY = endY;
    index += 1;
  }
  return parts;
}

/** Intersect a tile copy slice with a single output part canvas; returns null if disjoint. */
export function intersectSliceWithPart(slice: TileCopySlice, part: PngPartSpec): PartTileCopy | null {
  if (slice.heightPx <= 0) return null;
  const overlapStart = Math.max(slice.dstY, part.startY);
  const overlapEnd = Math.min(slice.dstY + slice.heightPx, part.endY);
  if (overlapEnd <= overlapStart) return null;
  return {
    srcY: slice.srcY + (overlapStart - slice.dstY),
    dstY: overlapStart - part.startY,
    heightPx: overlapEnd - overlapStart,
  };
}

/** Ensure a chosen filesystem path ends with `.png` (preserving existing `.PNG` casing). */
export function ensurePngExtension(filePath: string): string {
  const trimmed = filePath.trim();
  if (!trimmed) return "";
  return /\.png$/i.test(trimmed) ? trimmed : `${trimmed}.png`;
}

/** Extract the directory portion of a Windows or POSIX filesystem path (without trailing slash unless root). */
export function dirnameOfFsPath(filePath: string): string | undefined {
  const trimmed = filePath.trim();
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (slash < 0) return undefined;
  if (slash === 0) return "/";
  return trimmed.slice(0, slash);
}

/** Join a directory and filename using the directory's native separator. */
export function joinFsPath(dir: string, fileName: string): string {
  const trimmed = dir.trim();
  if (!trimmed) return fileName;
  if (trimmed === "/") return `/${fileName}`;
  const cleanDir = trimmed.replace(/[\\/]+$/, "");
  if (!cleanDir) return fileName;
  const sep = cleanDir.includes("\\") || /^[a-zA-Z]:$/.test(cleanDir) ? "\\" : "/";
  return `${cleanDir}${sep}${fileName}`;
}

/**
 * Derive one or more external filesystem PNG paths from a user-chosen save path.
 * Single-part exports write directly to the chosen path; multi-part exports append `-001`, `-002`, ...
 * When `attempt >= 2`, appends a collision-avoidance suffix (` 2`, ` 3`, ...) to the stem before numbering.
 */
export function deriveExternalPartPaths(chosenFilePath: string, partCount: number, attempt = 1): string[] {
  const ensured = ensurePngExtension(chosenFilePath);
  if (!ensured || !Number.isFinite(partCount) || partCount <= 0) {
    return [];
  }
  const count = Math.floor(partCount);
  const safeAttempt = Number.isFinite(attempt) && attempt > 1 ? Math.floor(attempt) : 1;
  if (count === 1 && safeAttempt === 1) {
    return [ensured];
  }
  const dot = ensured.lastIndexOf(".");
  const baseStem = dot > 0 ? ensured.slice(0, dot) : ensured;
  const ext = dot > 0 ? ensured.slice(dot) : ".png";
  const stem = safeAttempt > 1 ? `${baseStem} ${safeAttempt}` : baseStem;
  if (count === 1) {
    return [`${stem}${ext}`];
  }
  const width = Math.max(3, String(count).length);
  const paths: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    paths.push(`${stem}-${String(i).padStart(width, "0")}${ext}`);
  }
  return paths;
}

/** Choose a distinct solid RGB sentinel color for step `stepIndex` (adjacent steps always differ). */
export function sentinelColorForTile(stepIndex: number): RgbColor {
  const normalized = ((Math.trunc(stepIndex) % SENTINEL_PALETTE.length) + SENTINEL_PALETTE.length) % SENTINEL_PALETTE.length;
  return SENTINEL_PALETTE[normalized];
}

export function rgbToCss(rgb: RgbColor): string {
  return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
}

export function colorsMatchWithinTolerance(
  actual: RgbColor,
  expected: RgbColor,
  tolerance: number = DEFAULT_SENTINEL_TOLERANCE,
): boolean {
  return (
    Math.abs(actual[0] - expected[0]) <= tolerance
    && Math.abs(actual[1] - expected[1]) <= tolerance
    && Math.abs(actual[2] - expected[2]) <= tolerance
  );
}
