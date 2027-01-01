import { Test, type TestingModule } from '@nestjs/testing';
import { PayloadTooLargeException, RequestTimeoutException } from '@nestjs/common';
import { createReadStream, createWriteStream, type WriteStream } from 'fs';
import { copyFile, link, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, symlink, unlink, utimes, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { PassThrough, Readable, Writable } from 'stream';
import { randomUUID } from 'crypto';

import { storageConfig } from '../../config/config';
import { UploadStorageService } from './upload-storage.service';

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return {
    ...actual,
    copyFile: vi.fn(actual.copyFile),
    link: vi.fn(actual.link),
    open: vi.fn(actual.open),
    rename: vi.fn(actual.rename),
    stat: vi.fn(actual.stat),
    unlink: vi.fn(actual.unlink),
  };
});

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, createReadStream: vi.fn(actual.createReadStream), createWriteStream: vi.fn(actual.createWriteStream) };
});

vi.mock('crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('crypto')>();
  return { ...actual, randomUUID: vi.fn(actual.randomUUID) };
});

const realFs = await vi.importActual<typeof import('fs/promises')>('fs/promises');
const ioError = (code: string) => Object.assign(new Error(`Injected ${code}`), { code });

describe('UploadStorageService', () => {
  let module: TestingModule;
  let tempDir: string;
  let stagingDirectory: string;
  let service: UploadStorageService;
  let source: string;
  let destination: string;
  let destinationDir: string;
  const payload = Buffer.from('Book upload content\n');

  beforeEach(async () => {
    vi.resetAllMocks();
    tempDir = await mkdtemp(join(tmpdir(), 'bookorbit-upload-test-'));
    source = join(tempDir, 'source.epub');
    stagingDirectory = join(tempDir, 'upload-staging');
    destinationDir = join(tempDir, 'dock');
    destination = join(destinationDir, 'book.epub');
    await writeFile(source, payload);
    module = await Test.createTestingModule({
      providers: [UploadStorageService, { provide: storageConfig.KEY, useValue: { appDataPath: tempDir } }],
    }).compile();
    await module.init();
    service = module.get(UploadStorageService);
  });

  afterEach(async () => {
    await module.close();
    await rm(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function crossDeviceMove() {
    vi.mocked(rename).mockRejectedValueOnce(ioError('EXDEV'));
    return service.moveToPath(source, destination);
  }

  async function expectPreservedSource() {
    expect(await readFile(source)).toEqual(payload);
    expect(vi.mocked(unlink).mock.calls.flat()).not.toContain(source);
  }

  async function expectEmptyDestination() {
    expect(await readdir(destinationDir)).toEqual([]);
  }

  describe('placing a file and leaving the source where it is', () => {
    it('hard links, so the source and the destination share one file', async () => {
      await expect(service.linkToPath(source, destination)).resolves.toBe('linked');

      const [original, placed] = await Promise.all([stat(source), stat(destination)]);
      expect(placed.ino).toBe(original.ino);
      expect(original.nlink).toBe(2);
      expect(await readFile(source)).toEqual(payload);
      expect(rename).not.toHaveBeenCalled();
    });

    it.each(['EXDEV', 'EPERM', 'ENOTSUP', 'EMLINK'])(
      'copies through a staging file when linking fails with %s, and keeps the source',
      async (code) => {
        vi.mocked(link).mockRejectedValueOnce(ioError(code));

        await expect(service.linkToPath(source, destination)).resolves.toBe('copied');

        expect(await readFile(destination)).toEqual(payload);
        expect((await stat(destination)).ino).not.toBe((await stat(source)).ino);
        expect(await readdir(destinationDir)).toEqual(['book.epub']);
        expect(open).toHaveBeenCalledWith(expect.stringMatching(/\.bookorbit-upload-.*\.tmp$/), 'wx');
        await expectPreservedSource();
      },
    );

    it('never replaces a destination that is already there', async () => {
      await mkdir(destinationDir, { recursive: true });
      await writeFile(destination, 'someone else');

      await expect(service.linkToPath(source, destination)).rejects.toThrow('Upload destination already exists');

      expect(await readFile(destination, 'utf8')).toBe('someone else');
      await expectPreservedSource();
    });

    it('propagates any other link failure without copying', async () => {
      const failure = ioError('EACCES');
      vi.mocked(link).mockRejectedValueOnce(failure);

      await expect(service.linkToPath(source, destination)).rejects.toBe(failure);

      expect(open).not.toHaveBeenCalled();
      await expectPreservedSource();
      await expectEmptyDestination();
    });
  });

  it('streams multipart input to a temporary file and reports its actual size', async () => {
    const result = await service.streamToTemp(Readable.from(payload));
    expect(result.tempPath).toContain(stagingDirectory);
    expect(result.sizeBytes).toBe(payload.length);
    expect(await readFile(result.tempPath)).toEqual(payload);
  });

  it('passes more than 4 GiB to a streaming sink without buffering the file', async () => {
    const block = Buffer.alloc(1024 * 1024);
    const sizeBytes = 4097 * block.length;
    let written = 0;
    const sink = new Writable({
      write(bytes: Buffer, _encoding, done) {
        written += bytes.length;
        done();
      },
    });
    vi.mocked(createWriteStream).mockReturnValueOnce(sink as WriteStream);
    vi.mocked(stat).mockResolvedValueOnce({ size: sizeBytes } as never);
    function* blocks() {
      for (let index = 0; index < 4097; index++) yield block;
    }
    const result = await service.streamToTemp(Readable.from(blocks()));
    expect(written).toBe(sizeBytes);
    expect(result.sizeBytes).toBe(sizeBytes);
  });

  it('starts without a writable staging area and refuses to follow a redirected directory', async () => {
    await service.cleanupAbandonedUploads();
    await expect(readdir(stagingDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
    await symlink(tempDir, stagingDirectory);
    await expect(service.streamToTemp(Readable.from(payload))).rejects.toThrow('Upload staging directory is unavailable');
    expect((await readdir(tempDir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('cleans up expired scratch files while keeping recent uploads, unrelated files, and symlinks', async () => {
    const expired = await service.streamToTemp(Readable.from(payload));
    const recent = await service.streamToTemp(Readable.from(payload));
    const other = join(stagingDirectory, 'other.tmp');
    const symbolic = join(stagingDirectory, `bookorbit-upload-${randomUUID()}.tmp`);
    await symlink(source, symbolic);
    await writeFile(other, payload);
    await utimes(expired.tempPath, 1, 1);
    await utimes(other, 1, 1);
    await service.cleanupAbandonedUploads();
    await expect(stat(expired.tempPath)).rejects.toMatchObject({ code: 'ENOENT' });
    for (const path of [other, recent.tempPath, symbolic]) expect(await readFile(path)).toEqual(payload);
  });

  it('enforces the remaining chunk budget across multiple writes', async () => {
    const stream = Readable.from([payload, payload]);
    await expect(service.streamToTemp(stream, payload.length + 1)).rejects.toBeInstanceOf(PayloadTooLargeException);
    expect(await readdir(stagingDirectory)).toEqual([]);
  });

  it('rejects a truncated multipart stream and removes its temporary file', async () => {
    const input = Object.assign(Readable.from(payload), { truncated: true });
    await expect(service.streamToTemp(input)).rejects.toBeInstanceOf(PayloadTooLargeException);
    expect(await readdir(stagingDirectory)).toEqual([]);
  });

  it('preserves the stream error and removes the incomplete temporary upload', async () => {
    const failure = ioError('ECONNRESET');
    const input = Readable.from(
      (function* () {
        yield payload;
        throw failure;
      })(),
    );
    await expect(service.streamToTemp(input)).rejects.toBe(failure);
    expect(await readdir(stagingDirectory)).toEqual([]);
  });

  it('gives up a source that sends nothing for the idle timeout and removes its temporary file', async () => {
    const input = new PassThrough();
    input.write(payload);

    await expect(service.streamToTemp(input, undefined, { idleTimeoutMs: 20 })).rejects.toBeInstanceOf(RequestTimeoutException);
    expect(await readdir(stagingDirectory)).toEqual([]);
  });

  it('keeps reading a source that keeps sending, however long it takes in all', async () => {
    const input = new PassThrough();
    const sent = (async () => {
      for (let index = 0; index < 4; index += 1) {
        input.write(payload);
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      input.end();
    })();

    const result = await service.streamToTemp(input, undefined, { idleTimeoutMs: 40 });
    await sent;
    expect(result.sizeBytes).toBe(payload.length * 4);
  });

  it('uses rename directly on the same filesystem, without opening a staging file', async () => {
    await service.moveToPath(source, destination);
    expect(await readFile(destination)).toEqual(payload);
    await expect(stat(source)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(rename).toHaveBeenCalledExactlyOnceWith(source, destination);
    expect(open).not.toHaveBeenCalled();
    expect(createReadStream).not.toHaveBeenCalled();
  });

  it.each(['EACCES', 'EPERM', 'ENOENT', 'EIO'])('propagates %s from rename without attempting a copy', async (code) => {
    const failure = ioError(code);
    vi.mocked(rename).mockRejectedValueOnce(failure);
    await expect(service.moveToPath(source, destination)).rejects.toBe(failure);
    expect(open).not.toHaveBeenCalled();
    await expectPreservedSource();
    await expectEmptyDestination();
  });

  it('does not move or delete the source when the destination directory cannot be created', async () => {
    await writeFile(destinationDir, 'not a directory');
    await expect(service.moveToPath(source, destination)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(rename).not.toHaveBeenCalled();
    await expectPreservedSource();
  });

  it('copies bytes across devices without requiring permission-copying support', async () => {
    vi.mocked(copyFile).mockRejectedValue(ioError('EPERM'));
    await crossDeviceMove();
    expect(await readFile(destination)).toEqual(payload);
    await expect(stat(source)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readdir(destinationDir)).toEqual(['book.epub']);
    expect(copyFile).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/\.bookorbit-upload-.*\.tmp$/), 'wx');
    expect(unlink).toHaveBeenCalledExactlyOnceWith(source);
    expect(vi.mocked(rename).mock.invocationCallOrder[1]).toBeLessThan(vi.mocked(unlink).mock.invocationCallOrder[0]);
  });

  it('keeps the final filename absent and the source intact until the stream has finished', async () => {
    const input = new PassThrough();
    vi.mocked(createReadStream).mockReturnValueOnce(input as ReturnType<typeof createReadStream>);
    const moving = crossDeviceMove();
    try {
      await vi.waitFor(() => expect(input.listenerCount('data')).toBeGreaterThan(0));
      input.write(payload);
      await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' });
      await expectPreservedSource();
      expect(await readdir(destinationDir)).toEqual([expect.stringMatching(/^\.bookorbit-upload-.*\.tmp$/)]);
      expect(rename).toHaveBeenCalledOnce();
    } finally {
      input.end();
      await moving;
    }
    expect(await readFile(destination)).toEqual(payload);
  });

  it('copies a multi-chunk binary file without altering its contents', async () => {
    const bytes = Buffer.alloc(2 * 1024 * 1024);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
    await writeFile(source, bytes);
    await crossDeviceMove();
    expect((await readFile(destination)).equals(bytes)).toBe(true);
  });

  it('supports empty files', async () => {
    await writeFile(source, '');
    await crossDeviceMove();
    expect((await stat(destination)).size).toBe(0);
    await expect(stat(source)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not copy restrictive source permissions to the destination', async () => {
    await realFs.chmod(source, 0o400);
    await mkdir(destinationDir);
    const reference = join(destinationDir, 'reference');
    await writeFile(reference, '');
    const expectedMode = (await stat(reference)).mode & 0o777;
    await crossDeviceMove();
    expect((await stat(destination)).mode & 0o777).toBe(expectedMode);
  });

  it.each(['EACCES', 'ENOSPC'])('preserves the source when staging creation fails with %s', async (code) => {
    const failure = ioError(code);
    vi.mocked(open).mockRejectedValueOnce(failure);
    await expect(crossDeviceMove()).rejects.toBe(failure);
    await expectPreservedSource();
    await expectEmptyDestination();
    expect(unlink).not.toHaveBeenCalled();
  });

  it.each(['file', 'symlink'])('does not overwrite or delete a colliding staging %s', async (kind) => {
    const id = '00000000-0000-4000-8000-000000000000';
    vi.mocked(randomUUID).mockReturnValueOnce(id);
    await mkdir(destinationDir);
    const staging = join(destinationDir, `.bookorbit-upload-${id}.tmp`);
    if (kind === 'symlink') await symlink(source, staging);
    else await writeFile(staging, 'existing data');
    await expect(crossDeviceMove()).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(staging)).toEqual(kind === 'symlink' ? payload : Buffer.from('existing data'));
    await expectPreservedSource();
    expect(unlink).not.toHaveBeenCalled();
  });

  it('removes staging and preserves the source after a read error mid-copy', async () => {
    const failure = ioError('EIO');
    const input = Readable.from(
      (function* () {
        yield payload;
        throw failure;
      })(),
    );
    vi.mocked(createReadStream).mockReturnValueOnce(input as ReturnType<typeof createReadStream>);
    await expect(crossDeviceMove()).rejects.toBe(failure);
    await expectPreservedSource();
    await expectEmptyDestination();
    expect(rename).toHaveBeenCalledOnce();
  });

  it('closes staging and preserves the source when opening the read stream throws', async () => {
    const failure = ioError('EIO');
    vi.mocked(createReadStream).mockImplementationOnce(() => {
      throw failure;
    });
    await expect(crossDeviceMove()).rejects.toBe(failure);
    const handle = await vi.mocked(open).mock.results[0].value;
    expect(handle.fd).toBe(-1);
    await expectPreservedSource();
    await expectEmptyDestination();
  });

  it('closes staging and preserves the source when the destination stream runs out of space', async () => {
    const failure = ioError('ENOSPC');
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      const handle = await realFs.open(...args);
      vi.spyOn(handle, 'createWriteStream').mockReturnValueOnce(
        new Writable({
          write(_chunk, _encoding, callback) {
            callback(failure);
          },
        }) as WriteStream,
      );
      return handle;
    });
    await expect(crossDeviceMove()).rejects.toBe(failure);
    const handle = await vi.mocked(open).mock.results[0].value;
    expect(handle.fd).toBe(-1);
    await expectPreservedSource();
    await expectEmptyDestination();
    expect(rename).toHaveBeenCalledOnce();
  });

  it('preserves an existing destination and source when final placement fails', async () => {
    await mkdir(destinationDir);
    await writeFile(destination, 'existing book');
    const failure = ioError('EACCES');
    vi.mocked(rename).mockRejectedValueOnce(ioError('EXDEV')).mockRejectedValueOnce(failure);
    await expect(service.moveToPath(source, destination)).rejects.toBe(failure);
    expect(await readFile(destination, 'utf8')).toBe('existing book');
    expect(await readdir(destinationDir)).toEqual(['book.epub']);
    await expectPreservedSource();
  });

  it('retains rename replacement semantics after a successful cross-device copy', async () => {
    await mkdir(destinationDir);
    await writeFile(destination, 'old content');
    await crossDeviceMove();
    expect(await readFile(destination)).toEqual(payload);
    expect(await readdir(destinationDir)).toEqual(['book.epub']);
  });

  it('preserves the primary error and logs a staging cleanup failure', async () => {
    const warn = vi.spyOn(service['logger'], 'warn').mockImplementation(() => {});
    const failure = ioError('EACCES');
    vi.mocked(rename).mockRejectedValueOnce(ioError('EXDEV')).mockRejectedValueOnce(failure);
    vi.mocked(unlink).mockRejectedValueOnce(ioError('EBUSY'));
    await expect(service.moveToPath(source, destination)).rejects.toBe(failure);
    await expectPreservedSource();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('EBUSY'));
  });

  it('keeps the completed destination and logs when source cleanup fails', async () => {
    const warn = vi.spyOn(service['logger'], 'warn').mockImplementation(() => {});
    vi.mocked(unlink).mockRejectedValueOnce(ioError('EBUSY'));
    await crossDeviceMove();
    expect(await readFile(destination)).toEqual(payload);
    expect(await readFile(source)).toEqual(payload);
    expect(await readdir(destinationDir)).toEqual(['book.epub']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('EBUSY'));
  });

  it('handles concurrent cross-device moves using distinct staging files', async () => {
    const otherSource = join(tempDir, 'other.epub');
    const otherDestination = join(destinationDir, 'other.epub');
    await writeFile(otherSource, 'another book');
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (from === source || from === otherSource) throw ioError('EXDEV');
      return realFs.rename(from, to);
    });
    await Promise.all([service.moveToPath(source, destination), service.moveToPath(otherSource, otherDestination)]);
    expect(await readFile(destination)).toEqual(payload);
    expect(await readFile(otherDestination, 'utf8')).toBe('another book');
    expect((await readdir(destinationDir)).sort()).toEqual(['book.epub', 'other.epub']);
    expect(new Set(vi.mocked(open).mock.calls.map(([path]) => path)).size).toBe(2);
  });

  it('ignores missing files during concurrent cleanup', async () => {
    const warn = vi.spyOn(service['logger'], 'warn').mockImplementation(() => {});
    await Promise.all([service.cleanup(source), service.cleanup(source), service.cleanup(source)]);
    await expect(stat(source)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(warn).not.toHaveBeenCalled();
  });
});
