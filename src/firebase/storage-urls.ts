/**
 * Our files are stored by their long-lived download link, e.g.
 * https://firebasestorage.googleapis.com/v0/b/<bucket>/o/<encoded path>?alt=media&token=...
 * To delete a file we need its bucket and path back from that link.
 */

const DOWNLOAD_URL =
  /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/([^/?#]+)\/o\/([^?#]+)/;

/**
 * The bucket and path behind one of our download links, or null for any
 * other value, or a link to a bucket that isn't ours, so a stray or
 * tampered link can never point a delete somewhere else.
 */
export const storageObjectFromUrl = (
  url: unknown,
  ourBuckets: ReadonlySet<string>,
): { bucket: string; path: string } | null => {
  if (typeof url !== 'string') return null;
  const match = DOWNLOAD_URL.exec(url.trim());
  if (!match) return null;
  const bucket = match[1];
  if (!ourBuckets.has(bucket)) return null;
  let path: string;
  try {
    path = decodeURIComponent(match[2]);
  } catch {
    return null;
  }
  if (!path || path.includes('..') || path.startsWith('/')) return null;
  return { bucket, path };
};

/**
 * Every download link anywhere inside a value, e.g. a filled form's answers
 * (image fields and signatures are stored as links).
 */
export const collectStorageUrls = (value: unknown, out = new Set<string>()) => {
  const seen = new WeakSet<object>();
  const walk = (v: unknown, depth: number) => {
    if (depth > 20 || v == null) return;
    if (typeof v === 'string') {
      if (DOWNLOAD_URL.test(v.trim())) out.add(v.trim());
      return;
    }
    if (typeof v !== 'object') return;
    if (seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      v.forEach((item) => walk(item, depth + 1));
      return;
    }
    if (v instanceof Date) return;
    Object.values(v as Record<string, unknown>).forEach((item) =>
      walk(item, depth + 1),
    );
  };
  walk(value, 0);
  return out;
};

const SIGNED_URL =
  /^https:\/\/storage\.googleapis\.com\/([^/?#]+)\/([^?#]+)\?[^#]*X-Goog-Signature=/;

/** every one of our download links inside a JSON string */
export const DOWNLOAD_URLS_IN_JSON =
  /https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[^"\\\s<>]+/g;

/**
 * The stable form we store for one of our short-lived signed links, e.g. a
 * note's photo an app sends back when the note's text is edited. Null for
 * anything else, so only our own links are rewritten.
 */
export const storedUrlFromSignedUrl = (
  url: string,
  ourBuckets: ReadonlySet<string>,
): string | null => {
  const match = SIGNED_URL.exec(url.trim());
  if (!match || !ourBuckets.has(match[1])) return null;
  let path: string;
  try {
    path = decodeURIComponent(match[2]);
  } catch {
    return null;
  }
  return `https://firebasestorage.googleapis.com/v0/b/${
    match[1]
  }/o/${encodeURIComponent(path)}?alt=media`;
};

/** which stored file a link (download or signed, any token) points at */
export const storedFileKey = (url: unknown): string | null => {
  if (typeof url !== 'string') return null;
  const download = DOWNLOAD_URL.exec(url.trim());
  const signed = download ? null : SIGNED_URL.exec(url.trim());
  const match = download ?? signed;
  if (!match) return null;
  try {
    return `${match[1]}/${decodeURIComponent(match[2])}`;
  } catch {
    return null;
  }
};

/** rewrites, in place, every string inside a parsed JSON body */
export const rewriteStrings = (
  value: unknown,
  rewrite: (s: string) => string | null,
  depth = 0,
): unknown => {
  if (depth > 30 || value == null) return value;
  if (typeof value === 'string') return rewrite(value) ?? value;
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      value[i] = rewriteStrings(item, rewrite, depth + 1);
    });
    return value;
  }
  if (typeof value === 'object' && !Buffer.isBuffer(value)) {
    const obj = value as Record<string, unknown>;
    for (const key of Object.keys(obj)) {
      obj[key] = rewriteStrings(obj[key], rewrite, depth + 1);
    }
  }
  return value;
};
