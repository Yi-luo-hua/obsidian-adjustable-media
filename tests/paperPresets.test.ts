import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CSS_PX_PER_MM,
  DEFAULT_DOWNSCALE_PERCENT,
  DEFAULT_PAPER_PREVIEW_CONFIG,
  MARGIN_PRESETS_MM,
  MAX_DOWNSCALE_PERCENT,
  MIN_DOWNSCALE_PERCENT,
  PAPER_PRESETS,
  PAPER_SIZE_ORDER,
  clampDownscalePercent,
  computeFitScale,
  computePageGuideOffsets,
  computePaperGeometry,
} from "../src/export/paperPresets.ts";

function approxEqual(actual: number, expected: number, epsilon = 1e-6): void {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `Expected ${actual} to be within ${epsilon} of ${expected}`,
  );
}

test("A4 portrait and landscape geometry keep fixed physical sheet dimensions across margins", () => {
  const a4PortraitDefault = computePaperGeometry(DEFAULT_PAPER_PREVIEW_CONFIG);
  assert.equal(a4PortraitDefault.paperWidthMm, 210);
  assert.equal(a4PortraitDefault.paperHeightMm, 297);
  assert.equal(a4PortraitDefault.marginMm, 10.16);
  assert.equal(a4PortraitDefault.downscalePercent, 100);
  assert.equal(a4PortraitDefault.scaleFactor, 1);
  approxEqual(a4PortraitDefault.paperWidthPx, 210 * CSS_PX_PER_MM);
  approxEqual(a4PortraitDefault.paperHeightPx, 297 * CSS_PX_PER_MM);
  approxEqual(a4PortraitDefault.marginPx, 38.4);
  approxEqual(a4PortraitDefault.contentBoxWidthPx, (210 - 20.32) * CSS_PX_PER_MM);
  approxEqual(a4PortraitDefault.printableWidthPx, a4PortraitDefault.contentBoxWidthPx);
  approxEqual(a4PortraitDefault.printableHeightPx, (297 - 20.32) * CSS_PX_PER_MM);

  // Switching default -> none keeps paperWidthPx fixed while widening contentBoxWidthPx/printableWidthPx.
  const a4PortraitNone = computePaperGeometry({
    ...DEFAULT_PAPER_PREVIEW_CONFIG,
    margin: "none",
  });
  approxEqual(a4PortraitNone.paperWidthPx, a4PortraitDefault.paperWidthPx);
  assert.equal(a4PortraitNone.marginPx, 0);
  approxEqual(a4PortraitNone.contentBoxWidthPx, a4PortraitNone.paperWidthPx);
  assert.ok(a4PortraitNone.printableWidthPx > a4PortraitDefault.printableWidthPx);

  const a4LandscapeDefault = computePaperGeometry({
    ...DEFAULT_PAPER_PREVIEW_CONFIG,
    orientation: "landscape",
  });
  assert.equal(a4LandscapeDefault.paperWidthMm, 297);
  assert.equal(a4LandscapeDefault.paperHeightMm, 210);
  approxEqual(a4LandscapeDefault.paperWidthPx, a4PortraitDefault.paperHeightPx);
  approxEqual(a4LandscapeDefault.printableWidthPx, a4PortraitDefault.printableHeightPx);
  approxEqual(a4LandscapeDefault.printableHeightPx, a4PortraitDefault.printableWidthPx);

  for (const [margin, marginMm] of Object.entries(MARGIN_PRESETS_MM) as Array<[keyof typeof MARGIN_PRESETS_MM, number]>) {
    const geo = computePaperGeometry({
      ...DEFAULT_PAPER_PREVIEW_CONFIG,
      margin,
    });
    assert.equal(geo.marginMm, marginMm);
    approxEqual(geo.paperWidthPx, 210 * CSS_PX_PER_MM);
    approxEqual(geo.marginPx, marginMm * CSS_PX_PER_MM);
    approxEqual(geo.printableWidthPx, (210 - 2 * marginMm) * CSS_PX_PER_MM);
    approxEqual(geo.printableHeightPx, (297 - 2 * marginMm) * CSS_PX_PER_MM);
  }
});

test("all 6 Obsidian native paper presets produce exact 96 DPI CSS dimensions", () => {
  assert.deepEqual([...PAPER_SIZE_ORDER].sort(), ["a3", "a4", "a5", "legal", "letter", "tabloid"]);
  for (const id of PAPER_SIZE_ORDER) {
    const spec = PAPER_PRESETS[id];
    const geo = computePaperGeometry({
      paper: id,
      orientation: "portrait",
      margin: "none",
      downscalePercent: 100,
    });
    approxEqual(geo.paperWidthPx, spec.widthMm * CSS_PX_PER_MM);
    approxEqual(geo.paperHeightPx, spec.heightMm * CSS_PX_PER_MM);
    approxEqual(geo.printableWidthPx, geo.paperWidthPx);
    approxEqual(geo.printableHeightPx, geo.paperHeightPx);
  }

  // Letter exact check: 8.5in = 816px, 11in = 1056px.
  const letterNone = computePaperGeometry({
    paper: "letter",
    orientation: "portrait",
    margin: "none",
    downscalePercent: 100,
  });
  approxEqual(letterNone.paperWidthPx, 816);
  approxEqual(letterNone.paperHeightPx, 1056);
});

test("downscalePercent keeps physical paper & margins fixed, widens layout area inversely, and clamps to 10..100", () => {
  const base = computePaperGeometry({
    paper: "a4",
    orientation: "portrait",
    margin: "default",
    downscalePercent: 100,
  });
  const scaled50 = computePaperGeometry({
    paper: "a4",
    orientation: "portrait",
    margin: "default",
    downscalePercent: 50,
  });
  approxEqual(scaled50.paperWidthPx, base.paperWidthPx);
  approxEqual(scaled50.marginPx, base.marginPx);
  approxEqual(scaled50.contentBoxWidthPx, base.contentBoxWidthPx);
  assert.equal(scaled50.scaleFactor, 0.5);
  approxEqual(scaled50.printableWidthPx, base.printableWidthPx / 0.5);
  approxEqual(scaled50.printableHeightPx, base.printableHeightPx / 0.5);

  const tooLow = computePaperGeometry({
    paper: "a4",
    orientation: "portrait",
    margin: "default",
    downscalePercent: 2,
  });
  assert.equal(tooLow.downscalePercent, MIN_DOWNSCALE_PERCENT);
  approxEqual(tooLow.printableWidthPx, base.printableWidthPx / 0.1);

  const tooHigh = computePaperGeometry({
    paper: "a4",
    orientation: "portrait",
    margin: "default",
    downscalePercent: 150,
  });
  assert.equal(tooHigh.downscalePercent, MAX_DOWNSCALE_PERCENT);
  approxEqual(tooHigh.printableWidthPx, base.printableWidthPx);

  assert.equal(clampDownscalePercent(Number.NaN), DEFAULT_DOWNSCALE_PERCENT);
  assert.equal(clampDownscalePercent(Number.POSITIVE_INFINITY), DEFAULT_DOWNSCALE_PERCENT);
});

test("computeFitScale scales down only when stage is narrower and never upscales", () => {
  assert.equal(computeFitScale(1000, 793.7), 1);
  assert.equal(computeFitScale(793.7, 793.7), 1);
  approxEqual(computeFitScale(396.85, 793.7), 0.5);
  assert.equal(computeFitScale(0, 793.7), 1);
  assert.equal(computeFitScale(-50, 793.7), 1);
  assert.equal(computeFitScale(500, 0), 1);
  assert.equal(computeFitScale(Number.NaN, 793.7), 1);
});

test("computePageGuideOffsets returns simulated page boundaries strictly inside content height", () => {
  assert.deepEqual(computePageGuideOffsets(0, 1000), []);
  assert.deepEqual(computePageGuideOffsets(999, 1000), []);
  assert.deepEqual(computePageGuideOffsets(1000, 1000), []);
  assert.deepEqual(computePageGuideOffsets(1000.5, 1000), []);
  assert.deepEqual(computePageGuideOffsets(1002, 1000), [1000]);
  assert.deepEqual(computePageGuideOffsets(3400, 1000), [1000, 2000, 3000]);
  assert.deepEqual(computePageGuideOffsets(5000, 1000, 2), [1000, 2000]);
  assert.deepEqual(computePageGuideOffsets(2500, 0), []);
  assert.deepEqual(computePageGuideOffsets(Number.NaN, 1000), []);
});
