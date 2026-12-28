import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_IMAGE_SCALE,
  MIN_IMAGE_SCALE,
  clampImageScale,
  fitImageScale,
  imageZoomPercent,
  zoomImageScale,
} from "../src/lib/image-zoom.ts";

test("image zoom: fit scale never upscales and handles invalid measurements", () => {
  assert.equal(
    fitImageScale({ width: 2000, height: 1000 }, { width: 1000, height: 800 }),
    0.5,
  );
  // Height is the limiting dimension.
  assert.equal(
    fitImageScale({ width: 800, height: 2000 }, { width: 1000, height: 800 }),
    0.4,
  );
  // Small images stay at their natural pixel size.
  assert.equal(
    fitImageScale({ width: 100, height: 80 }, { width: 1000, height: 800 }),
    1,
  );
  assert.equal(fitImageScale({ width: 0, height: 10 }, { width: 100, height: 100 }), 1);
  assert.equal(fitImageScale({ width: 10, height: 10 }, { width: 0, height: 100 }), 1);
  assert.equal(
    fitImageScale({ width: Number.NaN, height: 10 }, { width: 100, height: 100 }),
    1,
  );
});

test("image zoom: steps clamp to the supported range", () => {
  assert.equal(zoomImageScale(1, 1), 1.25);
  assert.equal(zoomImageScale(1.25, -1), 1);
  assert.equal(zoomImageScale(MAX_IMAGE_SCALE, 1), MAX_IMAGE_SCALE);
  assert.equal(zoomImageScale(MIN_IMAGE_SCALE, -1), MIN_IMAGE_SCALE);
  assert.equal(clampImageScale(100), MAX_IMAGE_SCALE);
  assert.equal(clampImageScale(0), 1);
  assert.equal(clampImageScale(Number.NaN), 1);
  assert.equal(clampImageScale(0.0001), MIN_IMAGE_SCALE);
  assert.equal(imageZoomPercent(0.5), 50);
  assert.equal(imageZoomPercent(2), 200);
});
