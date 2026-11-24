import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Put } from '@nestjs/common';
import { Permission } from '@bookorbit/types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { BookFollowService } from './book-follow.service';
import { BookFollowOperationDto, BookFollowSettingsDto } from './dto/book-follow.dto';

@Controller('books/:id/follow')
export class BookFollowController {
  constructor(private readonly follow: BookFollowService) {}

  @Get()
  get(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.follow.get(id, user);
  }

  @Put()
  @RequirePermission(Permission.LibraryUpload, Permission.BookRequestSelfFulfill, Permission.LibraryEditMetadata)
  save(@Param('id', ParseIntPipe) id: number, @Body() dto: BookFollowSettingsDto, @CurrentUser() user: RequestUser) {
    return this.follow.save(id, dto, user);
  }

  @Post('jobs')
  @HttpCode(202)
  @RequirePermission(Permission.LibraryUpload, Permission.BookRequestSelfFulfill, Permission.LibraryEditMetadata)
  enqueue(@Param('id', ParseIntPipe) id: number, @Body() dto: BookFollowOperationDto, @CurrentUser() user: RequestUser) {
    return this.follow.enqueue(id, dto.operation, user);
  }
}
