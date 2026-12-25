import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, HttpCode } from '@nestjs/common';
import { Permission } from '@bookorbit/types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { ForbidPermission } from '../../common/decorators/forbid-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { FileRecoveryService } from './file-recovery.service';
import { RecoveryPageDto, RecoveryPreferencesDto } from './dto/file-recovery.dto';

@Controller('maintenance/recovery')
@RequirePermission(Permission.ManageLibraries)
export class FileRecoveryController {
  constructor(private readonly service: FileRecoveryService) {}
  @Get()
  list(@CurrentUser() user: RequestUser, @Query() query: RecoveryPageDto) {
    return this.service.list(user, query.before);
  }
  @Put('preferences')
  @ForbidPermission(Permission.DemoRestricted, 'Demo accounts cannot change recovery settings')
  configure(@CurrentUser() user: RequestUser, @Body() body: RecoveryPreferencesDto) {
    return this.service.configure(user, body.enabled);
  }
  @Get(':id/preview')
  preview(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.preview(user, id);
  }
  @Post(':id/restore')
  @HttpCode(200)
  @ForbidPermission(Permission.DemoRestricted, 'Demo accounts cannot restore library files')
  restore(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.restore(user, id);
  }
}
