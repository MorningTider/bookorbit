import { Module } from '@nestjs/common';
import { PathModule } from '../path/path.module';
import { LibraryCareController } from './library-care.controller';
import { LibraryCareRepository } from './library-care.repository';
import { LibraryCareService } from './library-care.service';
import { LibraryCareDiskService } from './library-care-disk.service';

@Module({
  imports: [PathModule],
  controllers: [LibraryCareController],
  providers: [LibraryCareRepository, LibraryCareService, LibraryCareDiskService],
})
export class LibraryCareModule {}
