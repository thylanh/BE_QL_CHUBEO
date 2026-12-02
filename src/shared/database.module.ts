import { Global, Module } from '@nestjs/common';
import { DatabaseService } from './database.service';
import { TenantContextService } from './tenant-context';

@Global()
@Module({
  providers: [DatabaseService, TenantContextService],
  exports: [DatabaseService, TenantContextService],
})
export class DatabaseModule {}
