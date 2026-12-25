import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { basename } from 'node:path';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { contentDispositionHeader } from '../../common/utils/content-disposition.utils';
import { sendFileResponse } from '../../common/utils/file-range-response.utils';
import { AbsCatalogParams, AbsCatalogQuery } from './abs-catalog.dto';
import { AbsLegacyTrackParams, AbsPlayDto, AbsProgressDto, AbsSyncDto, AbsTrackParams } from './abs-playback.dto';
import { AbsPlaybackService } from './abs-playback.service';
import { audioMimeType } from './abs-playback.utils';
import { AbsGuard } from './abs.guard';

function sendTrack(reply: FastifyReply, asset: Awaited<ReturnType<AbsPlaybackService['asset']>>, headers: FastifyRequest['headers']) {
  reply.header('Content-Disposition', contentDispositionHeader('inline', basename(asset.path), 'audiobook'));
  reply.type(audioMimeType(asset.format));
  const ifRange = headers['if-range'];
  sendFileResponse(reply, asset, {
    range: headers.range,
    ifRange: Array.isArray(ifRange) ? ifRange[0] : ifRange,
    ifNoneMatch: headers['if-none-match'],
  });
}

@Public()
@UseGuards(AbsGuard)
@Controller('abs/api')
export class AbsPlaybackController {
  constructor(private readonly playback: AbsPlaybackService) {}

  @Get('items/:id')
  item(@Param() params: AbsCatalogParams, @Query() query: AbsCatalogQuery, @CurrentUser() user: RequestUser) {
    return this.playback.item(params.id, user, query.include?.split(',').includes('progress') ?? false);
  }

  @Get('items/:id/file/:fileId')
  @RouteConfig({ compress: false })
  async track(
    @Param() params: AbsTrackParams,
    @CurrentUser() user: RequestUser,
    @Headers() headers: FastifyRequest['headers'],
    @Res() reply: FastifyReply,
  ) {
    sendTrack(reply, await this.playback.asset(params.id, params.fileId, user), headers);
  }

  @Post('items/:id/play')
  @HttpCode(HttpStatus.OK)
  play(@Param() params: AbsCatalogParams, @Body() dto: AbsPlayDto, @CurrentUser() user: RequestUser) {
    return this.playback.play(params.id, user, dto ?? {});
  }

  @Get('session/:id')
  session(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.playback.session(id, user);
  }

  @Post('session/:id/sync')
  @HttpCode(HttpStatus.OK)
  sync(@Param('id') id: string, @Body() dto: AbsSyncDto, @CurrentUser() user: RequestUser) {
    return this.playback.sync(id, user, dto ?? {}, false);
  }

  @Post('session/:id/close')
  @HttpCode(HttpStatus.OK)
  close(@Param('id') id: string, @Body() dto: AbsSyncDto, @CurrentUser() user: RequestUser) {
    return this.playback.sync(id, user, dto ?? {}, true);
  }

  @Get('me/progress/:id')
  progress(@Param() params: AbsCatalogParams, @CurrentUser() user: RequestUser) {
    return this.playback.progress(params.id, user);
  }

  @Patch('me/progress/:id')
  updateProgress(@Param() params: AbsCatalogParams, @Body() dto: AbsProgressDto, @CurrentUser() user: RequestUser) {
    return this.playback.updateProgress(params.id, user, dto);
  }

  @Delete('me/progress/:id')
  @HttpCode(HttpStatus.OK)
  deleteProgress(@Param() params: AbsCatalogParams, @CurrentUser() user: RequestUser) {
    return this.playback.deleteProgress(params.id, user);
  }
}

@Public()
@UseGuards(AbsGuard)
@Controller('abs/s')
export class AbsPlaybackLegacyController {
  constructor(private readonly playback: AbsPlaybackService) {}

  @Get('item/:id/:filename')
  @RouteConfig({ compress: false })
  async track(
    @Param() params: AbsLegacyTrackParams,
    @CurrentUser() user: RequestUser,
    @Headers() headers: FastifyRequest['headers'],
    @Res() reply: FastifyReply,
  ) {
    const [fileId, format] = params.filename.split('.');
    if (Number(fileId) > 2147483647) throw new BadRequestException('Invalid file ID');
    sendTrack(reply, await this.playback.asset(params.id, Number(fileId), user, format), headers);
  }
}
