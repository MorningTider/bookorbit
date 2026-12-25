import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { AudiobookModule } from '../audiobook/audiobook.module';
import { BookModule } from '../book/book.module';
import { StoryGuidesModule } from '../story-guides/story-guides.module';
import { ReadingBridgeController } from './reading-bridge.controller';
import { ReadingBridgeService } from './reading-bridge.service';

@Module({
  imports: [AiModule, AudiobookModule, BookModule, StoryGuidesModule],
  controllers: [ReadingBridgeController],
  providers: [ReadingBridgeService],
})
export class ReadingBridgeModule {}
