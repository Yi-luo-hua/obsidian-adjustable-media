import assert from "node:assert/strict";
import { test } from "node:test";

import {
  MEDIA_REVISION_PARAM,
  canonicalMediaKey,
  isRefreshableMediaExtension,
  mediaUrlsMatch,
  stripMediaRevision,
  withMediaRevision,
} from "../src/layout/mediaUrl.ts";

test("withMediaRevision preserves Obsidian valueless mtime queries and encoded query params", () => {
  assert.equal(
    withMediaRevision("app://local/C:/vault/photo.png?1791302016559", "1791302017000-1"),
    `app://local/C:/vault/photo.png?1791302016559&${MEDIA_REVISION_PARAM}=1791302017000-1`,
  );
  assert.equal(
    withMediaRevision("app://local/vault/photo.png", "100-1"),
    `app://local/vault/photo.png?${MEDIA_REVISION_PARAM}=100-1`,
  );
  assert.equal(
    withMediaRevision("https://example.com/img.png?signature=a%2Bb&size=lg", "200-2"),
    `https://example.com/img.png?signature=a%2Bb&size=lg&${MEDIA_REVISION_PARAM}=200-2`,
  );
});

test("withMediaRevision keeps video media fragments after the query string", () => {
  assert.equal(
    withMediaRevision("capacitor://localhost/_capacitor_file_/vault/clip%20one.mp4?1791302016559#t=0.001", "1791302019000-1"),
    `capacitor://localhost/_capacitor_file_/vault/clip%20one.mp4?1791302016559&${MEDIA_REVISION_PARAM}=1791302019000-1#t=0.001`,
  );
  assert.equal(
    withMediaRevision("app://local/vault/clip.mp4#t=0.001", "10-1"),
    `app://local/vault/clip.mp4?${MEDIA_REVISION_PARAM}=10-1#t=0.001`,
  );
  assert.equal(
    withMediaRevision("https://example.com/clip.mp4?token=a%2Bb#t=10,20", "20-2"),
    `https://example.com/clip.mp4?token=a%2Bb&${MEDIA_REVISION_PARAM}=20-2#t=10,20`,
  );
});

test("withMediaRevision replaces previous revisions instead of duplicating vml-rev", () => {
  const first = withMediaRevision("app://local/vault/clip.mp4?1000#t=10,20", "1000-1");
  const second = withMediaRevision(first, "2000-2");
  const third = withMediaRevision(second, "2000-3");
  assert.equal(third, `app://local/vault/clip.mp4?1000&${MEDIA_REVISION_PARAM}=2000-3#t=10,20`);

  const leading = `app://local/vault/photo.png?${MEDIA_REVISION_PARAM}=1-1&token=abc`;
  assert.equal(
    withMediaRevision(leading, "2-2"),
    `app://local/vault/photo.png?token=abc&${MEDIA_REVISION_PARAM}=2-2`,
  );
});

test("stripMediaRevision restores exact original URLs including valueless queries and fragments", () => {
  for (const original of [
    "app://local/vault/photo.png",
    "app://local/vault/photo.png?1791302016559",
    "capacitor://localhost/_capacitor_file_/vault/clip%20one.mp4?1791302016559#t=0.001",
    "https://example.com/clip.mp4?signature=a%2Bb#t=10,20",
  ]) {
    const revised = withMediaRevision(original, "42-7");
    assert.equal(stripMediaRevision(revised), original);
  }
  assert.equal(stripMediaRevision(`app://local/vault/a.png?${MEDIA_REVISION_PARAM}=1-1`), "app://local/vault/a.png");
  assert.equal(stripMediaRevision(`app://local/vault/a.png?${MEDIA_REVISION_PARAM}=1-1#t=0.001`), "app://local/vault/a.png#t=0.001");
});

test("canonicalMediaKey uses stable vault path when present and strips revision and fragment otherwise", () => {
  assert.equal(
    canonicalMediaKey("app://local/vault/assets/photo.png?1000&vml-rev=1000-1", "assets/photo.png"),
    "file:assets/photo.png",
  );
  assert.equal(
    canonicalMediaKey("app://local/vault/assets/photo.png?2000", "assets/photo.png"),
    "file:assets/photo.png",
  );
  assert.equal(
    canonicalMediaKey("app://local/vault/clip.mp4?1000&vml-rev=1000-1#t=0.001", null),
    "app://local/vault/clip.mp4?1000",
  );
  assert.equal(
    canonicalMediaKey("https://example.com/clip.mp4?sig=a%2Bb&vml-rev=5-1#t=10,20"),
    "https://example.com/clip.mp4?sig=a%2Bb",
  );
});

test("mediaUrlsMatch tolerates revision and vault numeric cache tokens without conflating distinct files", () => {
  assert.equal(
    mediaUrlsMatch(
      "app://local/vault/pic.png?2000",
      `app://local/vault/pic.png?2000&${MEDIA_REVISION_PARAM}=2000-1`,
      true,
    ),
    true,
  );
  assert.equal(
    mediaUrlsMatch(
      "app://local/vault/pic.png?2000",
      "app://local/vault/pic.png?1000",
      true,
    ),
    true,
  );
  assert.equal(
    mediaUrlsMatch(
      "app://local/vault/pic.png?2000",
      "app://local/vault/other.png?2000",
      true,
    ),
    false,
  );
  assert.equal(
    mediaUrlsMatch(
      "https://cdn.example/img.png?id=1",
      "https://cdn.example/img.png?id=2",
      false,
    ),
    false,
  );
  assert.equal(
    mediaUrlsMatch(
      "https://cdn.example/img.png?id=1",
      `https://cdn.example/img.png?id=1&${MEDIA_REVISION_PARAM}=9-1`,
      false,
    ),
    true,
  );
  assert.equal(mediaUrlsMatch("app://local/vault/pic.png", null, true), false);
});

test("isRefreshableMediaExtension accepts image and video extensions and ignores non-media files", () => {
  for (const ext of ["png", "PNG", "jpg", "jpeg", "webp", "gif", "svg", "avif", "bmp", "mp4", "MP4", "webm", "mov", "mkv", "ogv"]) {
    assert.equal(isRefreshableMediaExtension(ext), true, `expected ${ext} to be refreshable`);
  }
  for (const ext of ["md", "excalidraw", "pdf", "canvas", "txt", "json", "css", ""]) {
    assert.equal(isRefreshableMediaExtension(ext), false, `expected ${ext} to be ignored`);
  }
});
