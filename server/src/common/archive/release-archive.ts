import { createWriteStream, existsSync, lstatSync, mkdirSync } from 'fs';
import { mkdir, rm, stat } from 'fs/promises';
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'path';
import { Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { Worker } from 'worker_threads';
import type { FileHeader } from 'node-unrar-js';

/**
 * Expanding a release that arrived as RAR, ZIP or 7z, into a staging directory and never into the
 * download's own directory: writing there would corrupt what the torrent is still seeding.
 */

export type ReleaseArchiveKind = 'zip' | 'rar' | '7z';

export const ARCHIVE_BOUNDS = {
  maxEntries: 5_000,
  maxCompressionRatio: 200,
} as const;

export class ReleaseArchiveError extends Error {}

/** Charge nested passes against the size of the original release to prevent compounding ratios. */
export interface ArchiveBudget {
  maxExpandedBytes: number;
  declaredBytes: number;
  writtenBytes: number;
}

export function createArchiveBudget(): ArchiveBudget {
  return { maxExpandedBytes: 0, declaredBytes: 0, writtenBytes: 0 };
}

export interface PlannedEntry {
  path: string;
  sizeBytes: number;
  packedBytes: number;
}

/**
 * Extracts one archive into `targetDirectory`, which the caller owns and must remove. Unwrapping a
 * nested archive is the caller's decision, made by calling again with the same `budget`; nothing
 * here recurses on its own.
 */
export async function extractReleaseArchive(
  archivePath: string,
  kind: ReleaseArchiveKind,
  targetDirectory: string,
  budget: ArchiveBudget = createArchiveBudget(),
): Promise<void> {
  await mkdir(targetDirectory, { recursive: true });
  if (!lstatSync(targetDirectory).isDirectory()) throw new ReleaseArchiveError('The extraction path is not a safe directory');
  const { size } = await stat(archivePath);
  budget.maxExpandedBytes ||= Math.max(1024 * 1024, size * ARCHIVE_BOUNDS.maxCompressionRatio);

  if (kind === 'zip') return extractZip(archivePath, targetDirectory, budget);
  if (kind === 'rar') return extractRar(archivePath, targetDirectory, budget);
  return extractSevenZip(archivePath, targetDirectory, budget);
}

/**
 * Rejects anything that would write outside the extraction root. Absolute paths and `..` are the
 * obvious cases; a normalized path that still escapes covers the rest, including the spellings
 * that only escape after the separators are resolved.
 */
function safeEntryPath(rawPath: string, targetDirectory: string): string {
  const cleaned = rawPath.replace(/\\/g, '/').trim();
  if (!cleaned || cleaned === '.' || cleaned.endsWith('/')) {
    throw new ReleaseArchiveError('The archive contains an entry with no file name');
  }
  if (isAbsolute(cleaned) || /^[a-zA-Z]:/.test(cleaned)) {
    throw new ReleaseArchiveError('The archive contains an absolute path, which is not safe to extract');
  }

  const resolvedTarget = resolve(targetDirectory);
  const resolvedEntry = resolve(resolvedTarget, normalize(cleaned));
  if (!resolvedEntry.startsWith(resolvedTarget + sep)) {
    throw new ReleaseArchiveError('The archive contains a path that escapes the extraction folder');
  }
  return resolvedEntry;
}

/** Applied to the whole archive before a single byte is written, so a bomb never lands on disk. */
export function planEntries<T extends PlannedEntry>(entries: T[], targetDirectory: string, budget: ArchiveBudget) {
  if (entries.length === 0) throw new ReleaseArchiveError('The archive is empty');
  if (entries.length > ARCHIVE_BOUNDS.maxEntries) {
    throw new ReleaseArchiveError(`The archive contains more than ${ARCHIVE_BOUNDS.maxEntries} files`);
  }

  const planned: Array<T & { destination: string }> = [];
  const destinations = new Set<string>();

  for (const entry of entries) {
    if (!Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes < 0 || !Number.isSafeInteger(entry.packedBytes) || entry.packedBytes < 0) {
      throw new ReleaseArchiveError('The archive contains an invalid file size');
    }
    budget.declaredBytes += entry.sizeBytes;
    if (
      !Number.isSafeInteger(budget.declaredBytes) ||
      budget.declaredBytes > budget.maxExpandedBytes ||
      (entry.sizeBytes > 1024 * 1024 && entry.sizeBytes > entry.packedBytes * ARCHIVE_BOUNDS.maxCompressionRatio)
    ) {
      throw new ReleaseArchiveError('The archive is compressed far beyond what a book release is, and was not extracted');
    }

    const destination = safeEntryPath(entry.path, targetDirectory);
    if (destinations.has(destination)) throw new ReleaseArchiveError('The archive contains duplicate file paths');
    destinations.add(destination);
    planned.push({ ...entry, destination });
  }

  const parents = new Set(planned.map((entry) => dirname(entry.destination)));
  for (const parent of parents) prepareOutputParents(targetDirectory, parent);
  return planned;
}

async function extractZip(archivePath: string, targetDirectory: string, budget: ArchiveBudget): Promise<void> {
  const unzipper = await import('unzipper');
  const directory = await unzipper.Open.file(archivePath).catch(() => {
    throw new ReleaseArchiveError('That ZIP file could not be read');
  });

  const files = directory.files.filter((file) => file.type === 'File');
  // Bit 0 of the general-purpose flag. An encrypted entry streams as garbage rather than failing,
  // so it has to be refused up front or the release imports as unreadable bytes.
  if (files.some((file) => ((file as { flags?: number }).flags ?? 0) & 0x1)) {
    throw new ReleaseArchiveError('That ZIP file is password protected');
  }

  const planned = planEntries(
    files.map((file) => ({ path: file.path, sizeBytes: file.uncompressedSize ?? 0, packedBytes: file.compressedSize ?? 0 })),
    targetDirectory,
    budget,
  );
  for (const [index, { destination, sizeBytes }] of planned.entries()) {
    await pipeline(files[index]!.stream(), meterBytes(sizeBytes, budget), createWriteStream(destination, { flags: 'wx' }));
  }
}

export function invalidEntrySize() {
  return new ReleaseArchiveError('The extracted file size does not match the archive directory');
}

function meterBytes(expected: number, budget: ArchiveBudget): Transform {
  let entryBytes = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      entryBytes += chunk.length;
      if (entryBytes > expected) {
        callback(invalidEntrySize());
        return;
      }
      budget.writtenBytes += chunk.length;
      callback(null, chunk);
    },
    flush(callback) {
      callback(entryBytes === expected ? null : invalidEntrySize());
    },
  });
}

async function extractRar(archivePath: string, targetDirectory: string, budget: ArchiveBudget): Promise<void> {
  const { createExtractorFromFile } = await import('node-unrar-js');
  const extractor = await createExtractorFromFile({
    filepath: archivePath,
    targetPath: targetDirectory,
    filenameTransform: (path) => relative(targetDirectory, safeEntryPath(path, targetDirectory)),
  }).catch(() => {
    throw new ReleaseArchiveError('That RAR file could not be read');
  });

  // Opening succeeds on any readable file; it is reading the header that rejects a non-RAR, and
  // the library's own wording ("File is not RAR archive") is not what an operator should be shown.
  const list = (() => {
    try {
      return extractor.getFileList();
    } catch {
      throw new ReleaseArchiveError('That RAR file could not be read');
    }
  })();

  if (list.arcHeader.flags.headerEncrypted) throw new ReleaseArchiveError('That RAR file is password protected');

  const headers = (() => {
    try {
      const files: FileHeader[] = [];
      for (const header of list.fileHeaders) {
        if (!header.flags.directory && files.length <= ARCHIVE_BOUNDS.maxEntries) files.push(header);
      }
      return files;
    } catch {
      throw new ReleaseArchiveError('That RAR file could not be read');
    }
  })();
  if (headers.some((header) => header.flags.encrypted)) throw new ReleaseArchiveError('That RAR file is password protected');

  const planned = planEntries(
    headers.map((header) => ({ path: header.name, sizeBytes: header.unpSize, packedBytes: header.packSize })),
    targetDirectory,
    budget,
  );
  const wanted = new Map(planned.map((entry) => [entry.path, entry]));

  try {
    // The generator is lazy: extraction only happens as it is walked.
    const extracted = extractor.extract({ files: (header) => wanted.has(header.name) });
    for (const { fileHeader } of extracted.files) {
      const entry = wanted.get(fileHeader.name);
      if (!entry) throw invalidEntrySize();
      const info = lstatSync(entry.destination);
      if (!info.isFile() || info.size !== entry.sizeBytes) throw invalidEntrySize();
      budget.writtenBytes += info.size;
      wanted.delete(entry.path);
    }
    if (wanted.size) throw invalidEntrySize();
  } catch (error) {
    if (error instanceof ReleaseArchiveError) throw error;
    // A multi-volume set that is missing volumes fails here rather than silently importing the
    // part that happened to be readable, which is the outcome worth protecting against.
    const reason = (error as { reason?: string }).reason;
    if (reason === 'ERAR_MISSING_PASSWORD' || reason === 'ERAR_BAD_PASSWORD') {
      throw new ReleaseArchiveError('That RAR file is password protected');
    }
    throw new ReleaseArchiveError(
      list.arcHeader.flags.volume
        ? 'That RAR release is split across volumes and at least one of them could not be read'
        : 'That RAR file could not be extracted',
    );
  }
}

function prepareOutputParents(root: string, parent: string) {
  let dir = root;
  for (const segment of relative(root, parent).split(sep)) {
    if (!segment) continue;
    dir = join(dir, segment);
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !lstatSync(dir).isDirectory())
        throw new ReleaseArchiveError('The extraction path is not a safe directory');
    }
  }
}

export interface SevenZipTask {
  archivePath: string;
  targetDirectory: string;
  budget: ArchiveBudget;
}

function extractSevenZip(archivePath: string, targetDirectory: string, budget: ArchiveBudget): Promise<void> {
  const built = join(__dirname, 'release-archive-sevenzip.worker.js');
  const path = existsSync(built) ? built : join(__dirname, 'release-archive-sevenzip.worker.ts');
  const worker = new Worker(path, {
    workerData: { archivePath, targetDirectory, budget } satisfies SevenZipTask,
    execArgv: path.endsWith('.ts') ? ['--import', 'tsx'] : undefined,
    resourceLimits: { maxOldGenerationSizeMb: 128 },
  });
  return new Promise<void>((resolve, reject) => {
    let result: { budget?: ArchiveBudget; error?: string } | undefined;
    worker.once('message', (message) => {
      result = message;
    });
    worker.once('error', () => reject(new ReleaseArchiveError('That 7z file could not be extracted')));
    worker.once('exit', (code) => {
      if (code !== 0 || !result?.budget) {
        reject(new ReleaseArchiveError(result?.error ?? 'That 7z file could not be extracted'));
        return;
      }
      Object.assign(budget, result.budget);
      resolve();
    });
  });
}

/** Removes an extraction directory in full. Only ever called on a directory this module created. */
export async function removeExtractionDirectory(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true }).catch(() => {});
}

/**
 * Where one import expands a release.
 *
 * `token` keeps two imports of the same download apart. They should not overlap - the attempt is
 * claimed before either starts - but the cost of being wrong is one pass deleting the tree the
 * other is still reading out of, in a `finally` that cannot tell whose it was.
 */
export function extractionDirectoryFor(stagingRoot: string, downloadId: number, token: string): string {
  return join(stagingRoot, `release-${downloadId}-${token}`);
}
