import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Permission } from '@bookorbit/types';
import { InteractiveOnly } from '../../common/decorators/api-key-policy.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { ReadingBridgeParams, ReadingBridgeQuery, ReadingRecapDto } from './dto/reading-bridge.dto';
import { ReadingBridgeService } from './reading-bridge.service';

@Controller('books/:bookId/reading-bridge/:fileId')
@InteractiveOnly()
export class ReadingBridgeController {
  constructor(private readonly bridge: ReadingBridgeService) {}

  @Get('chapters')
  @Header('Cache-Control', 'private, no-store')
  chapters(@Param() params: ReadingBridgeParams, @Query() query: ReadingBridgeQuery, @CurrentUser() user: RequestUser) {
    return this.bridge.chapters(params, query, user);
  }

  @Post('recap')
  @Header('Cache-Control', 'private, no-store')
  @HttpCode(200)
  @RequirePermission(Permission.LibraryGenerateStoryGuide)
  recap(@Param() params: ReadingBridgeParams, @Body() body: ReadingRecapDto, @CurrentUser() user: RequestUser) {
    return this.bridge.recap(params, user, body.consent);
  }
}
