import type * as unzipper from 'unzipper';

function safeDecodeURI(path: string): string {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

function joinZipPath(path: string): string {
  const resolved: string[] = [];
  for (const part of path.replace(/^\/+/, '').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (resolved.length > 0) resolved.pop();
      continue;
    }
    resolved.push(part);
  }
  return resolved.join('/');
}

export function normalizeZipPath(path: string): string {
  return joinZipPath(safeDecodeURI((path ?? '').replace(/\\/g, '/')));
}

export function cleanEpubZipPath(path: string): string {
  return joinZipPath((path ?? '').replace(/\\/g, '/'));
}

export function resolveHref(href: string, basePath: string): string {
  if (!href || /^[a-z][a-z\d+.-]*:/i.test(href)) return href;
  const decoded = safeDecodeURI(href);
  const [pathWithQuery, fragment] = decoded.split('#');
  const path = pathWithQuery.split('?')[0];
  const resolvedPath = path.startsWith('/') ? normalizeZipPath(path) : normalizeZipPath(basePath + path);
  return fragment ? `${resolvedPath}#${fragment}` : resolvedPath;
}

interface EpubZipEntryIndex {
  exact: Map<string, unzipper.File>;
  decoded: Map<string, unzipper.File>;
  caseless: Map<string, unzipper.File>;
}

// Every manifest item is looked up in one archive, and a page-image EPUB has tens of thousands of
// entries, so each opened archive's entry list, which never changes, is indexed once.
const zipEntryIndexes = new WeakMap<unzipper.File[], EpubZipEntryIndex>();

function setFirst(map: Map<string, unzipper.File>, key: string, file: unzipper.File): void {
  if (!map.has(key)) map.set(key, file);
}

function zipEntryIndex(files: unzipper.File[]): EpubZipEntryIndex {
  const cached = zipEntryIndexes.get(files);
  if (cached) return cached;
  const index: EpubZipEntryIndex = { exact: new Map(), decoded: new Map(), caseless: new Map() };
  for (const file of files) {
    setFirst(index.exact, cleanEpubZipPath(file.path), file);
    const decoded = normalizeZipPath(file.path);
    setFirst(index.decoded, decoded, file);
    setFirst(index.caseless, decoded.toLowerCase(), file);
  }
  zipEntryIndexes.set(files, index);
  return index;
}

/**
 * An entry named exactly `path` wins. Decoded names are compared only after that: hrefs arrive
 * decoded, so an entry whose name holds a literal escape such as `%20` is found only that way, but
 * it must not answer for the entry its escape decodes to. Within each tier the first entry wins.
 */
export function findEpubZipEntry(files: unzipper.File[], path: string): unzipper.File | undefined {
  const index = zipEntryIndex(files);
  const clean = normalizeZipPath(path);
  return index.exact.get(cleanEpubZipPath(path)) ?? index.decoded.get(clean) ?? index.caseless.get(clean.toLowerCase());
}

export { normalizeZipPath as normalizeEpubZipPath, resolveHref as resolveEpubHref };
