import { truncateSync, writeFileSync } from 'fs';
import { mkdir, mkdtemp, readdir, readFile, lstat, rm, symlink, truncate, writeFile } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { deflateRawSync } from 'zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createExtractorFromFile } from 'node-unrar-js';
import createSevenZip from '7z-wasm';
import { ARCHIVE_BOUNDS, createArchiveBudget, extractReleaseArchive, ReleaseArchiveError } from './release-archive';

vi.mock('node-unrar-js', () => ({ createExtractorFromFile: vi.fn() }));

/**
 * Zips are built by hand rather than shelled out to, because every test here is about an archive
 * a normal tool would refuse to produce: a lying size field, a traversal path, an encryption flag.
 */
interface ZipEntry {
  name: string;
  contents: Buffer;
  /** Overrides the real uncompressed size in both headers, to fake a decompression bomb. */
  declaredSize?: number;
  encrypted?: boolean;
  deflate?: boolean;
}

function crc32(buffer: Buffer): number {
  let crc = ~0;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function buildZip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const stored = entry.deflate ? deflateRawSync(entry.contents) : entry.contents;
    const declaredSize = entry.declaredSize ?? entry.contents.length;
    const flags = entry.encrypted ? 0x1 : 0x0;
    const method = entry.deflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(entry.contents), 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(declaredSize, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, stored);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc32(entry.contents), 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(declaredSize, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + stored.length;
  }

  const centralBytes = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, centralBytes, end]);
}

describe('extractReleaseArchive with a ZIP', () => {
  let workspace: string;
  let target: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'bookorbit-archive-'));
    target = join(workspace, 'out');
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  async function extract(entries: ZipEntry[]): Promise<void> {
    const archive = join(workspace, 'release.zip');
    await writeFile(archive, buildZip(entries));
    await extractReleaseArchive(archive, 'zip', target);
  }

  it('extracts an ordinary release into the target folder', async () => {
    await extract([
      { name: 'Dune.epub', contents: Buffer.from('book bytes') },
      { name: 'cover.jpg', contents: Buffer.from('image bytes') },
    ]);

    expect((await readdir(target)).sort()).toEqual(['Dune.epub', 'cover.jpg']);
    expect(await readFile(join(target, 'Dune.epub'), 'utf8')).toBe('book bytes');
  });

  it('keeps the folder structure inside the archive', async () => {
    await extract([{ name: 'Dune/CD 1/track-01.mp3', contents: Buffer.from('audio') }]);

    expect(await readFile(join(target, 'Dune', 'CD 1', 'track-01.mp3'), 'utf8')).toBe('audio');
  });

  it('refuses an entry that escapes the extraction folder', async () => {
    await expect(extract([{ name: '../escaped.epub', contents: Buffer.from('nope') }])).rejects.toThrow(/escapes the extraction folder/);
    await expect(readdir(join(workspace))).resolves.not.toContain('escaped.epub');
  });

  it('refuses a deeply disguised traversal', async () => {
    await expect(extract([{ name: 'a/b/../../../escaped.epub', contents: Buffer.from('nope') }])).rejects.toThrow(ReleaseArchiveError);
  });

  it('refuses an absolute path', async () => {
    await expect(extract([{ name: '/path/to/escaped.epub', contents: Buffer.from('nope') }])).rejects.toThrow(/absolute path/);
  });

  it('refuses a password protected archive rather than writing unreadable bytes', async () => {
    await expect(extract([{ name: 'Dune.epub', contents: Buffer.from('encrypted'), encrypted: true }])).rejects.toThrow(/password protected/);
  });

  /** A bomb declares its true expanded size; the ratio check catches it before anything is written. */
  it('refuses a decompression bomb before writing a byte', async () => {
    const contents = Buffer.alloc(2 * 1024 * 1024, 0);
    await expect(extract([{ name: 'bomb.epub', contents, deflate: true }])).rejects.toThrow(/compressed far beyond/);
    await expect(readdir(target)).resolves.toEqual([]);
  });

  it('checks the expansion ratio of the whole ZIP even for individually small entries', async () => {
    const entries = ['first', 'second'].map((name) => ({ name, contents: Buffer.alloc(1024 * 1024), deflate: true }));
    await expect(extract(entries)).rejects.toThrow(/compressed far beyond/);
    await expect(readdir(target)).resolves.toEqual([]);
  });

  it('rejects two paths resolving to the same file before writing either one', async () => {
    await expect(
      extract([
        { name: 'a/book.epub', contents: Buffer.from('first') },
        { name: 'a/./book.epub', contents: Buffer.from('second') },
      ]),
    ).rejects.toThrow(/duplicate/);
    await expect(readdir(target)).resolves.toEqual([]);
  });

  it.each([1, 20000])('rejects a streamed length that differs from its %i byte declaration', async (declaredSize) => {
    await expect(extract([{ name: 'Dune.epub', contents: Buffer.alloc(16 * 1024), declaredSize, deflate: true }])).rejects.toThrow(/does not match/);
  });

  it('refuses an archive with more entries than the bound', async () => {
    const entries = Array.from({ length: ARCHIVE_BOUNDS.maxEntries + 1 }, (_, index) => ({
      name: `book-${index}.epub`,
      contents: Buffer.from('x'),
    }));
    await expect(extract(entries)).rejects.toThrow(/more than 5000 files/);
  });

  it('refuses an empty archive', async () => {
    await expect(extract([])).rejects.toThrow(/empty/);
  });

  it('refuses a file that is not a readable archive', async () => {
    const archive = join(workspace, 'broken.zip');
    await writeFile(archive, Buffer.from('this is not a zip'));
    await expect(extractReleaseArchive(archive, 'zip', target)).rejects.toThrow(/could not be read/);
  });

  /** Nothing here ever calls symlink(), so a link entry lands as an ordinary file of its target. */
  it('writes a symlink entry as a plain file rather than creating a link', async () => {
    await extract([{ name: 'link', contents: Buffer.from('/etc/passwd') }]);

    const info = await lstat(join(target, 'link'));
    expect(info.isSymbolicLink()).toBe(false);
    expect(info.isFile()).toBe(true);
  });

  describe('across nested extraction passes', () => {
    it('does not multiply the outer expansion allowance in a nested ZIP', async () => {
      const first = join(workspace, 'first.zip');
      const second = buildZip([{ name: 'book.epub', contents: Buffer.alloc(600 * 1024) }]);
      await writeFile(first, buildZip([{ name: 'nested.zip', contents: second, deflate: true }]));
      const budget = createArchiveBudget();
      await extractReleaseArchive(first, 'zip', target, budget);
      expect(budget).toMatchObject({ writtenBytes: second.length, declaredBytes: second.length });
      const nested = join(target, 'nested.zip');
      await expect(extractReleaseArchive(nested, 'zip', join(target, 'b'), budget)).rejects.toThrow(/compressed far beyond/);
      await expect(extractReleaseArchive(nested, 'zip', join(target, 'b'))).resolves.toBeUndefined();
    });

    it('starts a fresh budget for an unrelated release', async () => {
      const archive = join(workspace, 'release.zip');
      await writeFile(archive, buildZip([{ name: 'Dune.epub', contents: Buffer.from('book') }]));

      await extractReleaseArchive(archive, 'zip', join(target, 'a'));
      await expect(extractReleaseArchive(archive, 'zip', join(target, 'b'))).resolves.toBeUndefined();
    });
  });
});

describe('extractReleaseArchive with a file-backed RAR', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'bookorbit-rar-'));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
    vi.mocked(createExtractorFromFile).mockReset();
  });

  async function extractRarWithSizes(sizeBytes: number, actualBytes: number) {
    const archive = join(workspace, 'release.rar');
    const out = join(workspace, 'out');
    const headers = ['first.m4b', 'second.m4b'].map((name) => ({ name, flags: {}, unpSize: sizeBytes, packSize: sizeBytes }));
    // Sparse files exercise large on-disk sizes without allocating gigabytes in the test.
    await writeFile(archive, '');
    await truncate(archive, sizeBytes * headers.length);
    vi.mocked(createExtractorFromFile).mockResolvedValue({
      getFileList: () => ({ arcHeader: { flags: {} }, fileHeaders: headers }),
      extract: () => ({
        files: headers.map((fileHeader) => {
          const file = join(out, fileHeader.name);
          writeFileSync(file, '');
          truncateSync(file, actualBytes);
          return { fileHeader };
        }),
      }),
    } as never);
    const budget = createArchiveBudget();
    await extractReleaseArchive(archive, 'rar', out, budget);
    return budget;
  }

  it('allows files over 2 GiB and releases over 4 GiB with a normal compression ratio', async () => {
    const size = 2 * 1024 ** 3 + 1;
    await expect(extractRarWithSizes(size, size)).resolves.toMatchObject({ writtenBytes: size * 2, declaredBytes: size * 2 });
  });

  it('compares extracted files with their declared lengths', async () => {
    await expect(extractRarWithSizes(128, 127)).rejects.toThrow(/does not match/);
  });
});

describe('extractReleaseArchive with a 7z', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'bookorbit-7z-'));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  async function archiveAt(name: string, contents: string | Buffer, flags: string[] = []) {
    const pack = await createSevenZip({ print: () => {}, printErr: () => {} });
    pack.FS.mkdir('/books');
    pack.FS.writeFile('/books/作品.epub', contents);
    pack.FS.writeFile('/books/comment.txt', 'note');
    pack.FS.writeFile('/books/empty', '');
    if (flags.includes('-snl')) pack.FS.symlink('作品.epub', '/books/link');
    pack.callMain(['a', '-t7z', ...flags, '/archive.7z', '/books']);
    const path = join(workspace, name);
    await writeFile(path, pack.FS.readFile('/archive.7z'));
    return path;
  }

  it('streams solid files, zero-length entries and Unicode paths through separate instances', async () => {
    const [first, second] = await Promise.all([archiveAt('a.7z', 'first'), archiveAt('b.7z', 'second')]);
    const budgets = [createArchiveBudget(), createArchiveBudget()];
    await Promise.all([
      extractReleaseArchive(first, '7z', join(workspace, 'a'), budgets[0]),
      extractReleaseArchive(second, '7z', join(workspace, 'b'), budgets[1]),
    ]);
    expect(await readFile(join(workspace, 'a/books/作品.epub'), 'utf8')).toBe('first');
    expect(await readFile(join(workspace, 'b/books/作品.epub'), 'utf8')).toBe('second');
    expect(await readFile(join(workspace, 'a/books/empty'), 'utf8')).toBe('');
    expect(await readFile(join(workspace, 'b/books/comment.txt'), 'utf8')).toBe('note');
    expect(budgets[0]).toMatchObject({ declaredBytes: 9, writtenBytes: 9 });
    expect(budgets[1]).toMatchObject({ declaredBytes: 10, writtenBytes: 10 });
  });

  it('rejects high expansion before creating any output file', async () => {
    const path = await archiveAt('bomb.7z', Buffer.alloc(2 * 1024 * 1024));
    const out = join(workspace, 'out');
    await expect(extractReleaseArchive(path, '7z', out)).rejects.toThrow(/compressed far beyond/);
    expect(await readdir(out)).toEqual([]);
  });

  it('rejects links in the archive itself', async () => {
    const path = await archiveAt('link.7z', 'book', ['-snl']);
    const out = join(workspace, 'out');
    await expect(extractReleaseArchive(path, '7z', out)).rejects.toThrow(/contains a link/);
    expect(await readdir(out)).toEqual([]);
  });

  it('does not follow links in the staging path or overwrite existing files', async () => {
    const path = await archiveAt('normal.7z', 'book');
    const out = join(workspace, 'out');
    const outside = join(workspace, 'outside');
    await mkdir(out);
    await mkdir(outside);
    await symlink(outside, join(out, 'books'), 'dir');
    await expect(extractReleaseArchive(path, '7z', out)).rejects.toThrow(/safe directory/);
    expect(await readdir(outside)).toEqual([]);
    const previous = join(workspace, 'previous');
    await mkdir(join(previous, 'books'), { recursive: true });
    await writeFile(join(previous, 'books/作品.epub'), 'keep');
    await expect(extractReleaseArchive(path, '7z', previous)).rejects.toThrow(ReleaseArchiveError);
    expect(await readFile(join(previous, 'books/作品.epub'), 'utf8')).toBe('keep');
  });

  it('refuses encrypted contents before opening any output files', async () => {
    const path = await archiveAt('protected.7z', 'book', ['-psecret']);
    const out = join(workspace, 'out');
    await expect(extractReleaseArchive(path, '7z', out)).rejects.toThrow(/password protected/);
    expect(await readdir(out)).toEqual([]);
  });

  it('rejects damaged payloads even when the 7z directory remains readable', async () => {
    const path = await archiveAt('damaged.7z', 'book', ['-mx=0']);
    const bytes = await readFile(path);
    bytes[32] ^= 1;
    await writeFile(path, bytes);
    await expect(extractReleaseArchive(path, '7z', join(workspace, 'out'))).rejects.toThrow(ReleaseArchiveError);
  });
});
