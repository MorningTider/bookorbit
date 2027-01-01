import { closeSync, constants, openSync, readSync, writeSync } from 'fs';
import { open } from 'fs/promises';
import { parentPort, workerData } from 'worker_threads';
import { crc32 } from 'zlib';
import type { FileSystem, SevenZipModule, SevenZipModuleFactory } from '7z-wasm';
import {
  ARCHIVE_BOUNDS,
  invalidEntrySize,
  planEntries,
  ReleaseArchiveError,
  type ArchiveBudget,
  type PlannedEntry,
  type SevenZipTask,
} from './release-archive';

const sevenZipInput = '/release.7z';
const sevenZipOptions = ['-t7z', '-p', '-bd', '-mmemuse=128m', sevenZipInput];

interface SevenZipEntry extends PlannedEntry {
  checksum: number;
}

// Only the selected descriptor is readable. Mounting NODEFS would also expose its neighbours.
function attachSevenZipInput(fs: FileSystem, descriptor: number, size: number) {
  const file = fs.open(sevenZipInput, 'w');
  const node = file.object;
  fs.close(file);
  fs.chmod(sevenZipInput, 0o400);
  // MEMFS uses usedBytes for stat and SEEK_END independently of the backing byte array.
  Object.assign(node, { usedBytes: size });
  const read = fs.read.bind(fs);
  fs.read = (stream, buffer, offset, length, position) => {
    if (stream.object !== node) return read(stream, buffer, offset, length, position);
    const at = position ?? fs.llseek(stream, 0, 1);
    const bytes = readSync(descriptor, new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength), offset, length, at);
    if (position === undefined) fs.llseek(stream, bytes, 1);
    return bytes;
  };
}

function parseSevenZipList(lines: string[]): SevenZipEntry[] {
  const files: SevenZipEntry[] = [];
  const blocks = new Map<string, { packed: number; expanded: number }>();
  const record = new Map<string, string>();
  let count = 0;
  for (const line of [...lines, '']) {
    if (line) {
      const split = line.indexOf(' = ');
      const key = line.slice(0, split);
      if (split < 1 || record.has(key)) throw new ReleaseArchiveError('That 7z directory could not be read');
      record.set(key, line.slice(split + 3));
      continue;
    }
    if (!record.size) continue;
    if (++count > ARCHIVE_BOUNDS.maxEntries) throw new ReleaseArchiveError(`The archive contains more than ${ARCHIVE_BOUNDS.maxEntries} files`);
    if (record.get('Encrypted') === '+') throw new ReleaseArchiveError('That 7z file is password protected');
    const attrs = record.get('Attributes') ?? '';
    if (/(?:^|\s)l|L/.test(attrs) || record.has('Symbolic Link') || record.has('Hard Link')) {
      throw new ReleaseArchiveError('That 7z file contains a link');
    }
    if (!attrs.startsWith('D')) {
      const path = record.get('Path');
      const sizeBytes = Number(record.get('Size'));
      const crc = record.get('CRC');
      if (!path || (sizeBytes && !/^[\da-f]{8}$/i.test(crc ?? ''))) throw new ReleaseArchiveError('That 7z directory could not be read');
      // A solid block only reports the packed size on the first of its files.
      const id = record.get('Block') ?? '';
      const block = blocks.get(id) ?? { packed: Number(record.get('Packed Size')), expanded: 0 };
      block.expanded += sizeBytes;
      blocks.set(id, block);
      files.push({ path, sizeBytes, packedBytes: block.packed, checksum: crc ? Number.parseInt(crc, 16) : 0 });
    }
    record.clear();
  }
  for (const block of blocks.values()) {
    if (block.expanded > 1024 * 1024 && block.expanded > block.packed * ARCHIVE_BOUNDS.maxCompressionRatio) {
      throw new ReleaseArchiveError('The archive is compressed far beyond what a book release is, and was not extracted');
    }
  }
  return files;
}

function writeSevenZipOutput(sevenZip: SevenZipModule, entries: Array<SevenZipEntry & { destination: string }>, budget: ArchiveBudget) {
  let index = 0;
  let fd: number | undefined;
  let length = 0;
  let crc = 0;
  function nextFile() {
    while (index < entries.length) {
      const entry = entries[index]!;
      fd = openSync(entry.destination, 'wx', 0o600);
      if (entry.sizeBytes) return;
      closeSync(fd);
      fd = undefined;
      index++;
    }
  }

  // -so sends the solid stream in listing order. No archive path is ever mounted or opened by WASM.
  sevenZip.FS.write = (stream, buffer, offset, size) => {
    if (!('fd' in stream) || stream.fd !== 1) throw new ReleaseArchiveError('That 7z file could not be extracted');
    const chunk = Buffer.from(buffer.buffer, buffer.byteOffset + offset, size);
    let pos = 0;
    while (pos < size) {
      const entry = entries[index];
      if (!entry || fd === undefined) throw invalidEntrySize();
      const bytes = Math.min(entry.sizeBytes - length, size - pos);
      if (writeSync(fd, chunk, pos, bytes) !== bytes) throw invalidEntrySize();
      crc = crc32(chunk.subarray(pos, pos + bytes), crc);
      length += bytes;
      budget.writtenBytes += bytes;
      pos += bytes;
      if (length === entry.sizeBytes) {
        if (crc !== entry.checksum) throw new ReleaseArchiveError('That 7z file failed its integrity check');
        closeSync(fd);
        fd = undefined;
        length = crc = 0;
        index++;
        nextFile();
      }
    }
    return size;
  };
  try {
    nextFile();
    const status: unknown = sevenZip.callMain(['x', '-so', ...sevenZipOptions]);
    if (status !== 0 || index !== entries.length) throw invalidEntrySize();
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

async function extractSevenZip(archivePath: string, targetDirectory: string, budget: ArchiveBudget): Promise<void> {
  const mod = await import('7z-wasm');
  const createSevenZip = (mod.default ?? mod) as unknown as SevenZipModuleFactory;
  const input = await open(archivePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const lines: string[] = [];
    let chars = 0;
    // The I/O hooks are per job and must never change the instance used by readers.
    const sevenZip = await createSevenZip({
      print: (line) => {
        chars += line.length + 1;
        if (line.length > 8192 || chars > 8 * 1024 * 1024) throw new ReleaseArchiveError('The 7z directory is too large');
        lines.push(line);
      },
      printErr: () => {},
    });
    attachSevenZipInput(sevenZip.FS, input.fd, (await input.stat()).size);
    const status: unknown = sevenZip.callMain(['l', '-slt', '-ba', ...sevenZipOptions]);
    if (status !== 0) throw new ReleaseArchiveError('That 7z file could not be read, and may be password protected');
    const files = parseSevenZipList(lines);
    const planned = planEntries(files, targetDirectory, budget);
    writeSevenZipOutput(sevenZip, planned, budget);
  } catch (error) {
    if (error instanceof ReleaseArchiveError) throw error;
    throw new ReleaseArchiveError('That 7z file could not be extracted, and may be password protected');
  } finally {
    await input.close();
  }
}

const { archivePath, targetDirectory, budget } = workerData as SevenZipTask;
void extractSevenZip(archivePath, targetDirectory, budget).then(
  () => parentPort!.postMessage({ budget }),
  (error: unknown) =>
    parentPort!.postMessage({ error: error instanceof ReleaseArchiveError ? error.message : 'That 7z file could not be extracted' }),
);
