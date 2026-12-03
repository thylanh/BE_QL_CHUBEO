import {
  BadRequestException,
  Controller,
  Get,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  type AuthenticatedRequest,
  BranchContextService,
} from '../../shared/branch-context';
import { AuthGuard, Roles } from '../auth/auth.guard';
import {
  type ReportOverviewPeriod,
  ReportsStoreService,
} from './reports.service';

@Controller('reports')
@UseGuards(AuthGuard)
@Roles('ADMIN', 'MANAGER')
export class ReportsController {
  constructor(
    private readonly store: ReportsStoreService,
    private readonly branchContext: BranchContextService,
  ) {}

  @Get('revenue')
  async revenue(
    @Req() request: AuthenticatedRequest,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.revenue(from, to, scope);
  }

  @Get('best-selling')
  async bestSelling(
    @Req() request: AuthenticatedRequest,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('limit') limit?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.bestSelling(
      from,
      to,
      scope,
      parseOptionalInt(limit, 'limit'),
    );
  }

  @Get('top-dishes')
  async topDishes(
    @Req() request: AuthenticatedRequest,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('limit') limit?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.topDishes(
      {
        from,
        to,
        limit: parseOptionalInt(limit, 'limit'),
      },
      scope,
    );
  }

  @Get('overview')
  async overview(
    @Req() request: AuthenticatedRequest,
    @Query('period') period?: string,
    @Query('year') year?: string,
    @Query('month') month?: string,
    @Query('quarter') quarter?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.overview(
      {
        period: parseOverviewPeriod(period),
        year: parseOptionalInt(year, 'year'),
        month,
        quarter: parseOptionalInt(quarter, 'quarter'),
        from,
        to,
      },
      scope,
    );
  }

  @Get('monthly-sales')
  async monthlySales(
    @Req() request: AuthenticatedRequest,
    @Query('year') year?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.monthlySales(parseOptionalInt(year, 'year'), scope);
  }

  @Get('dashboard')
  async dashboard(
    @Req() request: AuthenticatedRequest,
    @Query('period') period?: string,
    @Query('year') year?: string,
    @Query('month') month?: string,
    @Query('quarter') quarter?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('limit') limit?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.dashboard(
      {
        period: parseOverviewPeriod(period),
        year: parseOptionalInt(year, 'year'),
        month,
        quarter: parseOptionalInt(quarter, 'quarter'),
        from,
        to,
        limit: parseOptionalInt(limit, 'limit'),
      },
      scope,
    );
  }
}

function parseOverviewPeriod(
  period?: string,
): ReportOverviewPeriod | undefined {
  if (period === undefined) return undefined;
  if (period === 'month' || period === 'quarter' || period === 'year') {
    return period;
  }
  throw new BadRequestException('period phải là month, quarter hoặc year');
}

function parseOptionalInt(
  value: string | undefined,
  field: string,
): number | undefined {
  if (value === undefined) return undefined;
  if (!value.trim() || !/^-?\d+$/.test(value.trim())) {
    throw new BadRequestException(`${field} phải là số nguyên`);
  }
  return Number(value.trim());
}
