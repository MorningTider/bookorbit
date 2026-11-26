import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { BookSerializationService } from './book-serialization.service';
import { SerializationBadgeQueryDto, SerializationReadDto } from './dto/serialization-badge.dto';

@Controller('book-sources/serialization')
export class BookSerializationController {
  constructor(private readonly serialization: BookSerializationService) {}
  @Post('query')
  @HttpCode(200)
  query(@Body() dto: SerializationBadgeQueryDto, @CurrentUser() user: RequestUser) {
    return this.serialization.query(dto.bookIds, user);
  }
  @Post('read')
  @HttpCode(200)
  read(@Body() dto: SerializationReadDto, @CurrentUser() user: RequestUser) {
    return this.serialization.acknowledge(dto, user);
  }
}
