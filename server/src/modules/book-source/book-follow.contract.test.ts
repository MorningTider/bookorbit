import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Permission } from '@bookorbit/types';
import { BookFollowController } from './book-follow.controller';
import { BookFollowOperationDto, BookFollowSettingsDto } from './dto/book-follow.dto';
import { PERMISSION_KEY } from '../../common/decorators/require-permission.decorator';

describe('book follow API contract', () => {
  it('validates the exact settings and operation fields used by the frontend', async () => {
    const settings = plainToInstance(BookFollowSettingsDto, {
      fileId: 20,
      sourceBookId: '1234567890123456',
      statusOverride: null,
      autoEnabled: false,
      resetBaseline: true,
    });
    expect(await validate(settings, { whitelist: true, forbidNonWhitelisted: true })).toEqual([]);
    for (const operation of ['check', 'update']) expect(await validate(plainToInstance(BookFollowOperationDto, { operation }))).toEqual([]);
    for (const patch of [
      { fileId: -1 },
      { sourceBookId: '../secret' },
      { statusOverride: 'finished' },
      { autoEnabled: 'yes' },
      { url: 'http://localhost/' },
    ]) {
      expect(
        await validate(plainToInstance(BookFollowSettingsDto, { fileId: 20, sourceBookId: '1234567890123456', ...patch }), {
          whitelist: true,
          forbidNonWhitelisted: true,
        }),
      ).not.toHaveLength(0);
    }
  });
  it('enforces upload, download and metadata permissions for both writes', () => {
    for (const method of [BookFollowController.prototype.save, BookFollowController.prototype.enqueue])
      expect(Reflect.getMetadata(PERMISSION_KEY, method)).toEqual([
        Permission.LibraryUpload,
        Permission.BookRequestSelfFulfill,
        Permission.LibraryEditMetadata,
      ]);
  });
});
