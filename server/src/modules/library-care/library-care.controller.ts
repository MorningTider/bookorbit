import { Controller, Get, Param, ParseIntPipe, Query } from '@nestjs/common';
import { Permission } from '@bookorbit/types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { LibraryCareQuery } from './dto/library-care.dto';
import { LibraryCareService } from './library-care.service';

@Controller('library-care')
@RequirePermission(Permission.ManageLibraries)
export class LibraryCareController {
  constructor(private readonly care: LibraryCareService) {}
  @Get(':libraryId')
  page(@Param('libraryId', ParseIntPipe) id: number, @Query() query: LibraryCareQuery, @CurrentUser() user: RequestUser) {
    return this.care.page(id, query, user);
  }
}
