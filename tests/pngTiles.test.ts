import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_TILE_OVERLAP_CSS_PX,
  MAX_PNG_PART_EDGE,
  MAX_PNG_PART_PIXELS,
  calibrateCaptureScale,
  colorsMatchWithinTolerance,
  computeHorizontalCrop,
  computeTileCopySlice,
  cssToPx,
  deriveExternalPartPaths,
  dirnameOfFsPath,
  ensurePngExtension,
  intersectSliceWithPart,
  joinFsPath,
  planPngParts,
  planTileScrollPositions,
  rgbToCss,
  sentinelColorForTile,
} from "../src/desktop/pngTiles.ts";

/**
 * Encode a unique 24-bit row index into RGB channels so any dropped, duplicated,
 * shifted, or mis-cropped row is detected immediately on stitched output.
 */
function encodeRowColor(row: number): number {
  return (row + 1) & 0xffffff;
}

/**
 * Simulate Electron full-window viewport capture at `scale` for a synthetic sheet whose
 * native pixel row `r` carries `encodeRowColor(r)`. Window pixels outside the viewport
 * (e.g. top `.vml-png-bar`) carry a sentinel poison value `-1` so any out-of-bounds read fails.
 */
function renderSyntheticTile(
  sheetRows: Int32Array,
  bitmapHeightPx: number,
  viewportTopCss: number,
  viewportHeightCss: number,
  actualScrollTopCss: number,
  scaleY: number,
): Int32Array {
  const frame = new Int32Array(bitmapHeightPx).fill(-1);
  const viewportTopPx = cssToPx(viewportTopCss, scaleY);
  const viewportBottomPx = Math.min(bitmapHeightPx, cssToPx(viewportTopCss + viewportHeightCss, scaleY));
  const scrollPx = cssToPx(actualScrollTopCss, scaleY);
  for (let winRow = viewportTopPx; winRow < viewportBottomPx; winRow += 1) {
    const sheetRow = scrollPx + (winRow - viewportTopPx);
    if (sheetRow >= 0 && sheetRow < sheetRows.length) {
      frame[winRow] = sheetRows[sheetRow];
    }
  }
  return frame;
}

function runSyntheticStitch(params: {
  scale: number;
  winWidthCss: number;
  winHeightCss: number;
  viewportTopCss: number;
  sheetHeightCss: number;
  overlapCss?: number;
  clampScrollTop?: (requested: number, maxScroll: number) => number;
}): { stitched: Int32Array; expected: Int32Array; tileCount: number } {
  const {
    scale,
    winWidthCss,
    winHeightCss,
    viewportTopCss,
    sheetHeightCss,
    overlapCss = DEFAULT_TILE_OVERLAP_CSS_PX,
    clampScrollTop = (requested, maxScroll) => Math.max(0, Math.min(requested, maxScroll)),
  } = params;

  const viewportHeightCss = winHeightCss - viewportTopCss;
  const bitmapWidthPx = cssToPx(winWidthCss, scale);
  const bitmapHeightPx = cssToPx(winHeightCss, scale);
  const { scaleY } = calibrateCaptureScale(bitmapWidthPx, bitmapHeightPx, winWidthCss, winHeightCss, scale);

  const totalHeightPx = cssToPx(sheetHeightCss, scaleY);
  const expected = new Int32Array(totalHeightPx);
  for (let r = 0; r < totalHeightPx; r += 1) {
    expected[r] = encodeRowColor(r);
  }

  const stitched = new Int32Array(totalHeightPx).fill(-2);
  const writeCounts = new Uint8Array(totalHeightPx);
  const maxScrollCss = Math.max(0, sheetHeightCss - viewportHeightCss);
  const scrollPlan = planTileScrollPositions(sheetHeightCss, viewportHeightCss, overlapCss);
  assert.ok(scrollPlan.length >= 1);

  let emittedHeightPx = 0;
  for (let i = 0; i < scrollPlan.length; i += 1) {
    const actualScrollTopCss = clampScrollTop(scrollPlan[i], maxScrollCss);
    const frame = renderSyntheticTile(expected, bitmapHeightPx, viewportTopCss, viewportHeightCss, actualScrollTopCss, scaleY);
    const slice = computeTileCopySlice({
      sheetHeightCss,
      viewportHeightCss,
      viewportTopCss,
      bitmapHeightPx,
      actualScrollTopCss,
      scaleY,
      emittedHeightPx,
      isLastTile: i === scrollPlan.length - 1,
      overlapCss,
    });

    assert.ok(slice.srcY >= 0 && slice.srcY + slice.heightPx <= bitmapHeightPx, "source slice within bitmap bounds");
    for (let offset = 0; offset < slice.heightPx; offset += 1) {
      const dstRow = slice.dstY + offset;
      const srcRow = slice.srcY + offset;
      assert.equal(writeCounts[dstRow], 0, `row ${dstRow} written more than once at scale ${scale}`);
      writeCounts[dstRow] += 1;
      const pixel = frame[srcRow];
      assert.notEqual(pixel, -1, `read outside viewport at srcRow=${srcRow}, scale=${scale}`);
      stitched[dstRow] = pixel;
    }
    emittedHeightPx = slice.nextEmittedHeightPx;
  }

  assert.equal(emittedHeightPx, totalHeightPx, `emitted height mismatch at scale ${scale}`);
  for (let r = 0; r < totalHeightPx; r += 1) {
    assert.equal(writeCounts[r], 1, `row ${r} not written exactly once at scale ${scale}`);
  }
  return { stitched, expected, tileCount: scrollPlan.length };
}

for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
  test(`zero-seam synthetic row-encoded stitch at ${scale}x DPI (standard & odd dimensions)`, () => {
    const cases = [
      { winWidthCss: 1000, winHeightCss: 636, viewportTopCss: 36, sheetHeightCss: 2450 },
      { winWidthCss: 1001, winHeightCss: 537, viewportTopCss: 37, sheetHeightCss: 1733 },
      { winWidthCss: 800, winHeightCss: 400, viewportTopCss: 36, sheetHeightCss: 365 },
      { winWidthCss: 800, winHeightCss: 400, viewportTopCss: 36, sheetHeightCss: 180 },
    ];
    for (const c of cases) {
      const { stitched, expected } = runSyntheticStitch({ scale, ...c });
      assert.deepEqual(stitched, expected);
    }
  });
}

test("clamped last-tile scrollTop and integer-rounded browser scrollTop still emit every row once", () => {
  // Browser clamps last tile far below step, and floors intermediate scrollTop values by 1 CSS px.
  const { stitched, expected, tileCount } = runSyntheticStitch({
    scale: 1.25,
    winWidthCss: 1000,
    winHeightCss: 536,
    viewportTopCss: 36,
    sheetHeightCss: 1020,
    clampScrollTop: (requested, maxScroll) => Math.max(0, Math.min(Math.floor(requested), maxScroll)),
  });
  assert.equal(tileCount, 3);
  assert.deepEqual(stitched, expected);

  // Overshot requested scrollTop clamped to actual maxScroll (e.g., short tail 15px beyond viewport).
  const shortTail = runSyntheticStitch({
    scale: 1.5,
    winWidthCss: 900,
    winHeightCss: 536,
    viewportTopCss: 36,
    sheetHeightCss: 515,
    clampScrollTop: (requested, maxScroll) => Math.min(requested, maxScroll),
  });
  assert.equal(shortTail.tileCount, 2);
  assert.deepEqual(shortTail.stitched, shortTail.expected);
});

test("planPngParts respects both MAX_PNG_PART_EDGE (16384) and MAX_PNG_PART_PIXELS (16M)", () => {
  assert.equal(MAX_PNG_PART_EDGE, 16384);
  assert.equal(MAX_PNG_PART_PIXELS, 16_000_000);

  // Narrow width (800px): 16M / 800 = 20000 > 16384 -> edge limit governs.
  const edgeBound = planPngParts(35000, 800);
  assert.deepEqual(edgeBound, [
    { index: 0, startY: 0, endY: 16384, heightPx: 16384 },
    { index: 1, startY: 16384, endY: 32768, heightPx: 16384 },
    { index: 2, startY: 32768, endY: 35000, heightPx: 2232 },
  ]);
  for (const part of edgeBound) {
    assert.ok(part.heightPx <= MAX_PNG_PART_EDGE);
    assert.ok(part.heightPx * 800 <= MAX_PNG_PART_PIXELS);
  }

  // High-DPI width (1600px, i.e. 800 CSS px @ 2x): 16M / 1600 = 10000 < 16384 -> pixel budget governs.
  const pixelBound = planPngParts(25000, 1600);
  assert.deepEqual(pixelBound, [
    { index: 0, startY: 0, endY: 10000, heightPx: 10000 },
    { index: 1, startY: 10000, endY: 20000, heightPx: 10000 },
    { index: 2, startY: 20000, endY: 25000, heightPx: 5000 },
  ]);
  for (const part of pixelBound) {
    assert.ok(part.heightPx <= MAX_PNG_PART_EDGE);
    assert.ok(part.heightPx * 1600 <= MAX_PNG_PART_PIXELS);
  }

  // Exact single-part boundary fits in one part.
  assert.deepEqual(planPngParts(10000, 1600), [{ index: 0, startY: 0, endY: 10000, heightPx: 10000 }]);
  assert.deepEqual(planPngParts(0, 1600), []);
  assert.deepEqual(planPngParts(1000, 0), []);
});

test("intersectSliceWithPart distributes tiles across multiple parts without gaps or overlaps", () => {
  const widthPx = 1600;
  const sheetHeightCss = 1200;
  const scale = 1.5;
  const totalHeightPx = cssToPx(sheetHeightCss, scale); // 1800px
  const parts = planPngParts(totalHeightPx, widthPx, 700, 2_000_000); // 700px max edge -> 3 parts: 700, 700, 400
  assert.equal(parts.length, 3);

  const expected = new Int32Array(totalHeightPx);
  for (let r = 0; r < totalHeightPx; r += 1) expected[r] = encodeRowColor(r);

  const partBuffers = parts.map((p) => new Int32Array(p.heightPx).fill(-2));
  const viewportTopCss = 36;
  const viewportHeightCss = 300;
  const bitmapHeightPx = cssToPx(viewportTopCss + viewportHeightCss, scale);
  const scrollPlan = planTileScrollPositions(sheetHeightCss, viewportHeightCss, DEFAULT_TILE_OVERLAP_CSS_PX);

  let emittedHeightPx = 0;
  for (let i = 0; i < scrollPlan.length; i += 1) {
    const actualScrollTopCss = scrollPlan[i];
    const frame = renderSyntheticTile(expected, bitmapHeightPx, viewportTopCss, viewportHeightCss, actualScrollTopCss, scale);
    const slice = computeTileCopySlice({
      sheetHeightCss,
      viewportHeightCss,
      viewportTopCss,
      bitmapHeightPx,
      actualScrollTopCss,
      scaleY: scale,
      emittedHeightPx,
      isLastTile: i === scrollPlan.length - 1,
    });
    for (const part of parts) {
      const hit = intersectSliceWithPart(slice, part);
      if (!hit) continue;
      for (let off = 0; off < hit.heightPx; off += 1) {
        partBuffers[part.index][hit.dstY + off] = frame[hit.srcY + off];
      }
    }
    emittedHeightPx = slice.nextEmittedHeightPx;
  }

  const reassembled = new Int32Array(totalHeightPx);
  for (const part of parts) {
    reassembled.set(partBuffers[part.index], part.startY);
  }
  assert.deepEqual(reassembled, expected);
});

test("calibrateCaptureScale snaps to exact DPR when consistent and measures bitmap scale otherwise", () => {
  // Odd window size at 1.25x: 1001 * 1.25 = 1251.25 -> bitmap 1251px.
  assert.deepEqual(calibrateCaptureScale(1251, 1001, 1001, 801, 1.25), { scaleX: 1.25, scaleY: 1.25 });
  // Electron returned 1x bitmap on a 2x display -> measured scale 1.0 instead of misleading DPR 2.0.
  assert.deepEqual(calibrateCaptureScale(1000, 800, 1000, 800, 2), { scaleX: 1, scaleY: 1 });
  // Zoom factor 110% on 1.25x display -> effective 1.375x.
  assert.deepEqual(calibrateCaptureScale(1375, 1100, 1000, 800, 1.25), { scaleX: 1.375, scaleY: 1.375 });
  // No DPR supplied -> pure measured scale.
  assert.deepEqual(calibrateCaptureScale(1500, 1200, 1000, 800), { scaleX: 1.5, scaleY: 1.5 });
});

test("computeHorizontalCrop maps and clamps horizontal sheet bounds", () => {
  assert.deepEqual(computeHorizontalCrop(100, 800, 1500, 1.5), { srcX: 150, widthPx: 1200 });
  assert.deepEqual(computeHorizontalCrop(-20, 900, 1000, 1.25), { srcX: 0, widthPx: 1000 });
  assert.deepEqual(computeHorizontalCrop(0, 0, 1000, 1), { srcX: 0, widthPx: 0 });
});

test("sentinel palette produces distinct non-gray colors and tolerance check rejects stale colors", () => {
  const seen = Array.from({ length: 8 }, (_, i) => sentinelColorForTile(i));
  for (let i = 0; i < seen.length; i += 1) {
    assert.match(rgbToCss(seen[i]), /^rgb\(\d+, \d+, \d+\)$/);
    assert.ok(colorsMatchWithinTolerance(seen[i], seen[i]));
    assert.ok(colorsMatchWithinTolerance([seen[i][0] - 8, seen[i][1] + 5, seen[i][2]], seen[i]));
    // Adjacent colors must never match within tolerance (prevents stale frames passing).
    const next = sentinelColorForTile(i + 1);
    assert.equal(colorsMatchWithinTolerance(seen[i], next), false);
    // Grayscale backgrounds (light/dark themes) must never match any sentinel color.
    for (const gray of [0, 30, 128, 240, 255]) {
      assert.equal(colorsMatchWithinTolerance([gray, gray, gray], seen[i]), false);
    }
  }
});

test("external PNG path helpers handle Windows/POSIX paths, extensions, and multi-part numbering", () => {
  assert.equal(ensurePngExtension("C:\\Exports\\Note"), "C:\\Exports\\Note.png");
  assert.equal(ensurePngExtension("C:\\Exports\\Note.png"), "C:\\Exports\\Note.png");
  assert.equal(ensurePngExtension("/tmp/Note.PNG"), "/tmp/Note.PNG");
  assert.equal(ensurePngExtension("   "), "");

  assert.equal(dirnameOfFsPath("C:\\Exports\\sub\\Note.png"), "C:\\Exports\\sub");
  assert.equal(dirnameOfFsPath("C:\\Note.png"), "C:");
  assert.equal(dirnameOfFsPath("/tmp/exports/Note.png"), "/tmp/exports");
  assert.equal(dirnameOfFsPath("/Note.png"), "/");
  assert.equal(dirnameOfFsPath("Note.png"), undefined);

  assert.equal(joinFsPath("C:\\Exports\\", "Note.png"), "C:\\Exports\\Note.png");
  assert.equal(joinFsPath("C:", "Note.png"), "C:\\Note.png");
  assert.equal(joinFsPath("/tmp/exports/", "Note.png"), "/tmp/exports/Note.png");
  assert.equal(joinFsPath("/", "Note.png"), "/Note.png");
  assert.equal(joinFsPath("", "Note.png"), "Note.png");

  assert.deepEqual(deriveExternalPartPaths("C:\\Exports\\Note", 1), ["C:\\Exports\\Note.png"]);
  assert.deepEqual(deriveExternalPartPaths("C:\\Exports\\Note.png", 2), [
    "C:\\Exports\\Note-001.png",
    "C:\\Exports\\Note-002.png",
  ]);
  assert.deepEqual(deriveExternalPartPaths("C:\\Exports\\Note.png", 2, 2), [
    "C:\\Exports\\Note 2-001.png",
    "C:\\Exports\\Note 2-002.png",
  ]);
  assert.deepEqual(deriveExternalPartPaths("/tmp/Shot.PNG", 2), [
    "/tmp/Shot-001.PNG",
    "/tmp/Shot-002.PNG",
  ]);
  const thousand = deriveExternalPartPaths("/tmp/Tall.png", 1000);
  assert.equal(thousand.length, 1000);
  assert.equal(thousand[0], "/tmp/Tall-0001.png");
  assert.equal(thousand[999], "/tmp/Tall-1000.png");
  assert.deepEqual(deriveExternalPartPaths("", 2), []);
  assert.deepEqual(deriveExternalPartPaths("/tmp/Tall.png", 0), []);
});
