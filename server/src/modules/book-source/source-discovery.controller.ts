import { Controller, Get, Param, Query } from '@nestjs/common';
import { Permission } from '@bookorbit/types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { SourceCatalogParams, SourceCatalogQuery, SourceSearchPageQuery } from './dto/source-discovery.dto';
import { SourceDiscoveryService } from './source-discovery.service';

@Controller('book-sources')
@RequirePermission(Permission.LibraryUpload, Permission.BookRequestSelfFulfill)
export class SourceDiscoveryController {
  constructor(private readonly discovery: SourceDiscoveryService) {}

  @Get('health')
  health(@CurrentUser() user: RequestUser) {
    return this.discovery.health(user);
  }

  @Get('fanqie/more')
  more(@Query() query: SourceSearchPageQuery, @CurrentUser() user: RequestUser) {
    return this.discovery.more(query, user);
  }

  @Get(':source/:bookId/catalog')
  catalog(@Param() params: SourceCatalogParams, @Query() query: SourceCatalogQuery, @CurrentUser() user: RequestUser) {
    return this.discovery.catalog(params, query.offset ?? 0, user);
  }
}
