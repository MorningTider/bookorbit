import { Controller, Get, Param, Query } from '@nestjs/common';
import { Permission } from '@bookorbit/types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { BookSourceAliasService } from './book-source-alias.service';
import { FanqiePreviewParams, SourceAliasQuery } from './dto/source-alias-query.dto';

@Controller('book-sources')
@RequirePermission(Permission.LibraryUpload, Permission.BookRequestSelfFulfill)
export class BookSourceAliasController {
  constructor(private readonly aliases: BookSourceAliasService) {}
  @Get('fanqie/:bookId/preview')
  preview(@Param() params: FanqiePreviewParams, @CurrentUser() user: RequestUser) {
    return this.aliases.preview(params.bookId, user);
  }

  @Get('title-hints')
  get(@Query() query: SourceAliasQuery, @CurrentUser() user: RequestUser) {
    return this.aliases.find(query, user);
  }
}
