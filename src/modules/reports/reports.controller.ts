import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import {
  type AuthenticatedRequest,
  TenantContextService,
} from '../../shared/tenant-context';
import { AuthGuard, Roles } from '../auth/auth.guard';
import { ReportsStoreService } from './reports.service';

@Controller('reports')
@UseGuards(AuthGuard)
@Roles('ADMIN', 'MANAGER')
export class ReportsController {
  constructor(
    private readonly store: ReportsStoreService,
    private readonly tenantContext: TenantContextService,
  ) {}

  @Get('revenue')
  async revenue(
    @Req() request: AuthenticatedRequest,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.tenantContext.resolveScope(request, branchId);
    return this.store.revenue(from, to, scope);
  }

  @Get('best-selling')
  async bestSelling(
    @Req() request: AuthenticatedRequest,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.tenantContext.resolveScope(request, branchId);
    return this.store.bestSelling(from, to, scope);
  }
}
