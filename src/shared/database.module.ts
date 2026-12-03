import { Global, Module } from '@nestjs/common';
import { BranchContextService } from './branch-context';
import { DatabaseService } from './database.service';

@Global()
@Module({
  providers: [DatabaseService, BranchContextService],
  exports: [DatabaseService, BranchContextService],
})
export class DatabaseModule {}
