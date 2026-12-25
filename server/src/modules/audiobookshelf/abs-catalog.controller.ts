import { createReadStream } from 'node:fs';
import { Controller, Get, Param, Query, Res, UseGuards } from '@nestjs/common';
import type { FastifyReply } from 'fastify';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { imageContentTypeFromPath } from '../../common/image-content-type';
import type { RequestUser } from '../../common/types/request-user';
import { AbsGuard } from './abs.guard';
import { AbsCatalogParams, AbsCatalogQuery, catalogPage } from './abs-catalog.dto';
import { AbsCatalogService } from './abs-catalog.service';
import { AbsPlaybackService } from './abs-playback.service';

@Public()
@UseGuards(AbsGuard)
@Controller('abs/api')
export class AbsCatalogController {
  constructor(
    private readonly catalog: AbsCatalogService,
    private readonly playback: AbsPlaybackService,
  ) {}

  @Get('libraries')
  async libraries(@CurrentUser() user: RequestUser) {
    return { libraries: await this.catalog.libraries(user) };
  }

  @Get('playlists')
  playlists() {
    return { playlists: [] };
  }

  @Get('libraries/:id')
  library(@Param() params: AbsCatalogParams, @CurrentUser() user: RequestUser, @Query() query: AbsCatalogQuery) {
    return this.catalog.library(params.id, user, query);
  }

  @Get('libraries/:id/items')
  items(@Param() params: AbsCatalogParams, @CurrentUser() user: RequestUser, @Query() query: AbsCatalogQuery) {
    return this.catalog.items(params.id, user, query);
  }

  @Get('libraries/:id/authors')
  authors(@Param() params: AbsCatalogParams, @CurrentUser() user: RequestUser, @Query() query: AbsCatalogQuery) {
    return this.catalog.authors(params.id, user, query);
  }

  @Get('authors/:id')
  author(@Param() params: AbsCatalogParams, @CurrentUser() user: RequestUser, @Query() query: AbsCatalogQuery) {
    return this.catalog.author(params.id, user, query);
  }

  @Get('libraries/:id/series')
  series(@Param() params: AbsCatalogParams, @CurrentUser() user: RequestUser, @Query() query: AbsCatalogQuery) {
    return this.catalog.series(params.id, user, query);
  }

  @Get('series/:id')
  seriesDetail(@Param() params: AbsCatalogParams, @CurrentUser() user: RequestUser, @Query() query: AbsCatalogQuery) {
    return this.catalog.seriesDetail(params.id, user, query);
  }

  @Get('libraries/:id/search')
  search(@Param() params: AbsCatalogParams, @CurrentUser() user: RequestUser, @Query() query: AbsCatalogQuery) {
    return this.catalog.search(params.id, user, query);
  }

  @Get('libraries/:id/filterdata')
  filterData(@Param() params: AbsCatalogParams, @CurrentUser() user: RequestUser, @Query() query: AbsCatalogQuery) {
    return this.catalog.filterData(params.id, user, query);
  }

  @Get('libraries/:id/personalized')
  async personalized(@Param() params: AbsCatalogParams, @CurrentUser() user: RequestUser, @Query() query: AbsCatalogQuery) {
    await this.catalog.library(params.id, user);
    const { limit } = catalogPage(query, 10);
    const items = (await this.playback.recentWithItems(user, params.id)).slice(0, limit);
    const entities = items.map(({ item, progress }) => ({ ...item, userMediaProgress: progress }));
    return [{ id: 'continue-listening', label: 'Continue Listening', type: 'book', entities }];
  }

  @Get('items/:id/cover')
  async cover(@Param() params: AbsCatalogParams, @CurrentUser() user: RequestUser, @Res() reply: FastifyReply) {
    const path = await this.catalog.cover(params.id, user);
    return reply.type(imageContentTypeFromPath(path)).send(createReadStream(path));
  }
}
