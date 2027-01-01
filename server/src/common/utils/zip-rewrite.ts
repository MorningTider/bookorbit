import { createWriteStream } from 'fs';
import type { Readable } from 'stream';
import { ZipArchive } from 'archiver';

const ZLIB_COMPRESSION_LEVEL = 6;

export interface ZipRewriteEntry {
  name: string;
  source: Buffer | (() => Readable);
  store?: boolean;
  date?: Date;
}

export interface ZipRewriteOptions {
  comment?: string;
}

/**
 * Archiver pipes an appended stream into its queue immediately, so appending every entry of a large
 * archive up front holds one descriptor and one decompression buffer per entry until the rewrite
 * finishes. Entries are appended one at a time and their sources opened only once archiver is ready
 * for them, which keeps descriptors and memory flat regardless of entry count.
 */
export async function writeZipArchive(tmpPath: string, entries: Iterable<ZipRewriteEntry>, options: ZipRewriteOptions = {}): Promise<void> {
  const archive = new ZipArchive({ zlib: { level: ZLIB_COMPRESSION_LEVEL }, comment: options.comment });
  const output = createWriteStream(tmpPath);

  let fail!: (error: Error) => void;
  const failure = new Promise<never>((_resolve, reject) => {
    fail = reject;
  });
  // The losing side of every race below stays rejected; keep it handled so it can never surface as
  // an unhandled rejection.
  failure.catch(() => {});

  archive.on('error', fail);
  output.on('error', fail);
  const closed = new Promise<void>((resolve) => output.once('close', resolve));
  archive.pipe(output);

  let active: Readable | undefined;
  try {
    for (const { source, ...metadata } of entries) {
      const input = typeof source === 'function' ? source() : source;
      active = Buffer.isBuffer(input) ? undefined : input;
      active?.once('error', fail);
      const appended = new Promise<void>((resolve) => archive.once('entry', () => resolve()));
      archive.append(input, metadata);
      await Promise.race([appended, failure]);
      active = undefined;
    }
    await Promise.race([Promise.all([archive.finalize(), closed]), failure]);
  } catch (error) {
    active?.destroy();
    output.destroy();
    throw error;
  }
}
