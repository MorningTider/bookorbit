import { Controller, Get, Query } from '@nestjs/common';
import { Permission } from '@bookorbit/types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { BookSourceAliasService } from './book-source-alias.service';
import { SourceAliasQuery } from './dto/source-alias-query.dto';

@Controller('book-sources/title-hints')
@RequirePermission(Permission.LibraryUpload, Permission.BookRequestSelfFulfill)
export class BookSourceAliasController {
  constructor(private readonly aliases: BookSourceAliasService) {}
  @Get()
  get(@Query() query: SourceAliasQuery, @CurrentUser() user: RequestUser) {
    return this.aliases.find(query, user);
  }
}
