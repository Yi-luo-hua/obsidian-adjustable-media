import { IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from "../format/v2.ts";

/** Query parameter used to bust Chromium's image/video cache after in-place attachment edits. */
export const MEDIA_REVISION_PARAM = "vml-rev";

/** Bare numeric cache-buster query token (Obsidian's `?mtime` or external `?Date.now()`). */
const NUMERIC_CACHE_TOKEN = /^\d+$/;

/** Whether a vault file extension is an image or video attachment refreshed by the media registry. */
export function isRefreshableMediaExtension(extension: string): boolean {
  const lower = extension.toLowerCase();
  return IMAGE_EXTENSIONS.has(lower) || VIDEO_EXTENSIONS.has(lower);
}

/**
 * Adds or replaces `vml-rev` in `url` while preserving all other query parameters (including
 * Obsidian's valueless `?1791302016559` token and pre-encoded values) and keeping any trailing
 * URL fragment (`#t=0.001`, `#t=10,20`, etc.) after the query string.
 */
export function withMediaRevision(url: string, revision: string): string {
  const { base, params, hash } = splitUrl(url);
  const retained = params.filter((part) => !isRevisionParam(part));
  retained.push(`${MEDIA_REVISION_PARAM}=${encodeURIComponent(revision)}`);
  return `${base}?${retained.join("&")}${hash}`;
}

/**
 * Removes our `vml-rev` cache-busting query parameter while preserving all other query
 * parameters and any trailing URL fragment.
 */
export function stripMediaRevision(url: string): string {
  const { base, params, hash, hasQuery } = splitUrl(url);
  if (!hasQuery) {
    return url;
  }
  const retained = params.filter((part) => !isRevisionParam(part));
  return `${base}${retained.length > 0 ? `?${retained.join("&")}` : ""}${hash}`;
}

/**
 * Produces a stable cache key for `mediaSizes`:
 * - Vault attachments key on their stable `TFile.path` (`file:<path>`), independent of mutable
 *   `?mtime` or `vml-rev` tokens.
 * - Non-vault URLs strip `vml-rev` and any trailing fragment (such as `#t=0.001`) so previews
 *   and reloads share one bounded entry.
 */
export function canonicalMediaKey(url: string, filePath?: string | null): string {
  if (filePath) {
    return `file:${filePath}`;
  }
  const { base, params } = splitUrl(url);
  const retained = params.filter((part) => !isRevisionParam(part));
  return retained.length > 0 ? `${base}?${retained.join("&")}` : base;
}

/**
 * Compares a resolved media URL with an `<img>`'s current `src` attribute, tolerating our
 * `vml-rev` cache-bust token (and for vault files, numeric `?mtime` cache tokens updated in-place).
 */
export function mediaUrlsMatch(expectedUrl: string, actualSrc: string | null, isVaultFile: boolean): boolean {
  if (!actualSrc) {
    return false;
  }
  if (stripMediaRevision(expectedUrl) === stripMediaRevision(actualSrc)) {
    return true;
  }
  if (!isVaultFile) {
    return false;
  }
  return stripCacheTokens(expectedUrl) === stripCacheTokens(actualSrc);
}

interface UrlParts {
  base: string;
  params: string[];
  hash: string;
  hasQuery: boolean;
}

function splitUrl(url: string): UrlParts {
  const hashIndex = url.indexOf("#");
  const beforeHash = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : url.slice(hashIndex);
  const queryIndex = beforeHash.indexOf("?");
  if (queryIndex === -1) {
    return { base: beforeHash, params: [], hash, hasQuery: false };
  }
  const base = beforeHash.slice(0, queryIndex);
  const rawQuery = beforeHash.slice(queryIndex + 1);
  const params = rawQuery === "" ? [] : rawQuery.split("&").filter((part) => part !== "");
  return { base, params, hash, hasQuery: true };
}

function isRevisionParam(part: string): boolean {
  const eq = part.indexOf("=");
  const name = eq === -1 ? part : part.slice(0, eq);
  return name === MEDIA_REVISION_PARAM;
}

function stripCacheTokens(url: string): string {
  const { base, params, hash } = splitUrl(url);
  const retained = params.filter((part) => !isRevisionParam(part) && !NUMERIC_CACHE_TOKEN.test(part));
  return `${base}${retained.length > 0 ? `?${retained.join("&")}` : ""}${hash}`;
}
