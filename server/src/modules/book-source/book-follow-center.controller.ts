import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { Permission } from '@bookorbit/types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { InteractiveOnly } from '../../common/decorators/api-key-policy.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { BookFollowCenterService } from './book-follow-center.service';
import { FollowBatchDto, FollowListDto, FollowPageDto } from './dto/book-follow-center.dto';

@Controller('book-follows')
export class BookFollowCenterController {
  constructor(private readonly service: BookFollowCenterService) {}
  @Get()
  list(@CurrentUser() user: RequestUser, @Query() query: FollowListDto) {
    return this.service.list(user, query);
  }
  @Post('batch')
  @InteractiveOnly()
  @HttpCode(200)
  @RequirePermission(Permission.LibraryUpload, Permission.BookRequestSelfFulfill, Permission.LibraryEditMetadata)
  batch(@CurrentUser() user: RequestUser, @Body() dto: FollowBatchDto) {
    return this.service.batch(user, dto);
  }
  @Get(':id/history')
  history(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number, @Query() query: FollowPageDto) {
    return this.service.history(id, user, query.page);
  }
  @Get(':id/update')
  update(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number) {
    return this.service.update(id, user);
  }
  @Get(':id/compare')
  @InteractiveOnly()
  @RequirePermission(Permission.LibraryUpload, Permission.BookRequestSelfFulfill, Permission.LibraryEditMetadata)
  compare(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number) {
    return this.service.compare(id, user);
  }
}
