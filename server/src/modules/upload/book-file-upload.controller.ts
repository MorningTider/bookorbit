import { ConvertTxtDto } from './dto/convert-txt.dto';
import { BadRequestException, Body, Controller, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Req } from '@nestjs/common';
import { Permission } from '@bookorbit/types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { BOOK_UPLOAD_MULTIPART_LIMITS } from '../../common/constants/upload.constants';
import type { MultipartRequest } from '../../common/types/multipart-request';
import type { RequestUser } from '../../common/types/request-user';
import { UploadService } from './upload.service';

@Controller('books')
export class BookFileUploadController {
  constructor(private readonly uploadService: UploadService) {}

  @Post(':id/files')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission(Permission.LibraryUpload)
  async addFileToBook(@Param('id', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser, @Req() req: MultipartRequest) {
    const data = await req.file({ limits: BOOK_UPLOAD_MULTIPART_LIMITS });
    if (!data) throw new BadRequestException('No file provided');
    return this.uploadService.addFileToBook(bookId, data.filename, data.file, user);
  }

  @Post(':id/convert-txt-to-epub')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission(Permission.LibraryUpload)
  convertTxtToEpub(@Param('id', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser, @Body() options: ConvertTxtDto) {
    return this.uploadService.convertTxtToEpub(bookId, user, options);
  }

  @Post(':id/repair-converted-epub')
  @RequirePermission(Permission.LibraryUpload, Permission.LibraryDeleteBooks)
  repairConvertedEpub(@Param('id', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.uploadService.repairConvertedEpub(bookId, user);
  }

  @Post(':id/rename-files')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.LibraryEditMetadata)
  async renameBookFiles(@Param('id', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser): Promise<void> {
    await this.uploadService.renameBookFiles(bookId, user);
  }
}
