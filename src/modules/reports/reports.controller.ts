import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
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
  type CreateIndicatorInput,
  type ReportIndicatorKind,
  type ReportOverviewPeriod,
  ReportsStoreService,
  type UpdateIndicatorInput,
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

  @Get('financial-summary')
  async financialSummary(
    @Req() request: AuthenticatedRequest,
    @Query('month') month?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.financialSummary({ month, from, to }, scope);
  }

  @Get('indicators')
  async listIndicators(
    @Req() request: AuthenticatedRequest,
    @Query('month') month?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.listIndicators(month, scope);
  }

  @Post('indicators')
  async createIndicator(
    @Req() request: AuthenticatedRequest,
    @Body() body: Record<string, unknown> = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.createIndicator(
      validateCreateIndicator(body),
      request.user.id,
      scope,
    );
  }

  @Patch('indicators/:id')
  async updateIndicator(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Body() body: Record<string, unknown> = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.updateIndicator(id, validateUpdateIndicator(body), scope);
  }

  @Delete('indicators/:id')
  async deleteIndicator(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.deleteIndicator(id, scope);
  }

  @Get('targets')
  async getTargets(
    @Req() request: AuthenticatedRequest,
    @Query('month') month?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.getTargets(month, scope);
  }

  @Put('targets')
  async putTargets(
    @Req() request: AuthenticatedRequest,
    @Body() body: Record<string, unknown> = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.saveTargets(validateTargetsBody(body), scope);
  }

  @Patch('targets')
  async patchTargets(
    @Req() request: AuthenticatedRequest,
    @Body() body: Record<string, unknown> = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.saveTargets(validateTargetsBody(body), scope);
  }
}

function validateCreateIndicator(
  body: Record<string, unknown>,
): CreateIndicatorInput {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    throw new BadRequestException('name là bắt buộc');
  }

  let kind: ReportIndicatorKind | undefined;
  if (body.kind !== undefined) {
    if (
      typeof body.kind !== 'string' ||
      !['EXPENSE', 'INCOME', 'INFO'].includes(body.kind)
    ) {
      throw new BadRequestException('kind phải là EXPENSE, INCOME hoặc INFO');
    }
    kind = body.kind as ReportIndicatorKind;
  }

  if (body.month !== undefined && typeof body.month !== 'string') {
    throw new BadRequestException('month phải là chuỗi YYYY-MM');
  }

  const actual = body.actual === undefined ? undefined : Number(body.actual);
  if (actual !== undefined && (!Number.isFinite(actual) || actual < 0)) {
    throw new BadRequestException('actual phải là số không âm');
  }

  let target: number | null | undefined;
  if (body.target !== undefined) {
    if (body.target === null) {
      target = null;
    } else {
      const parsed = Number(body.target);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new BadRequestException('target phải là số không âm hoặc null');
      }
      target = parsed;
    }
  }

  if (
    body.note !== undefined &&
    body.note !== null &&
    typeof body.note !== 'string'
  ) {
    throw new BadRequestException('note phải là chuỗi');
  }

  const sortOrder =
    body.sortOrder === undefined ? undefined : Number(body.sortOrder);
  if (
    sortOrder !== undefined &&
    (!Number.isInteger(sortOrder) || sortOrder < 0)
  ) {
    throw new BadRequestException('sortOrder phải là số nguyên không âm');
  }

  return {
    name,
    ...(kind === undefined ? {} : { kind }),
    ...(typeof body.month === 'string' ? { month: body.month } : {}),
    ...(actual === undefined ? {} : { actual }),
    ...(target === undefined ? {} : { target }),
    ...(body.note !== undefined ? { note: body.note } : {}),
    ...(sortOrder === undefined ? {} : { sortOrder }),
  };
}

function validateUpdateIndicator(
  body: Record<string, unknown>,
): UpdateIndicatorInput {
  const input: UpdateIndicatorInput = {};

  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) {
      throw new BadRequestException('name không được để trống');
    }
    input.name = body.name.trim();
  }

  if (body.kind !== undefined) {
    if (
      typeof body.kind !== 'string' ||
      !['EXPENSE', 'INCOME', 'INFO'].includes(body.kind)
    ) {
      throw new BadRequestException('kind phải là EXPENSE, INCOME hoặc INFO');
    }
    input.kind = body.kind as ReportIndicatorKind;
  }

  if (body.actual !== undefined) {
    const actual = Number(body.actual);
    if (!Number.isFinite(actual) || actual < 0) {
      throw new BadRequestException('actual phải là số không âm');
    }
    input.actual = actual;
  }

  if (body.target !== undefined) {
    if (body.target === null) {
      input.target = null;
    } else {
      const target = Number(body.target);
      if (!Number.isFinite(target) || target < 0) {
        throw new BadRequestException('target phải là số không âm hoặc null');
      }
      input.target = target;
    }
  }

  if (body.note !== undefined) {
    if (body.note !== null && typeof body.note !== 'string') {
      throw new BadRequestException('note phải là chuỗi');
    }
    input.note = body.note;
  }

  if (body.sortOrder !== undefined) {
    const sortOrder = Number(body.sortOrder);
    if (!Number.isInteger(sortOrder) || sortOrder < 0) {
      throw new BadRequestException('sortOrder phải là số nguyên không âm');
    }
    input.sortOrder = sortOrder;
  }

  return input;
}

function validateTargetsBody(body: Record<string, unknown>) {
  if (body.month !== undefined && typeof body.month !== 'string') {
    throw new BadRequestException('month phải là chuỗi YYYY-MM');
  }

  let targets: Record<string, number | null> | undefined;
  if (body.targets !== undefined) {
    if (
      typeof body.targets !== 'object' ||
      body.targets === null ||
      Array.isArray(body.targets)
    ) {
      throw new BadRequestException('targets phải là object');
    }
    targets = {};
    for (const [key, val] of Object.entries(
      body.targets as Record<string, unknown>,
    )) {
      if (val === null) {
        targets[key] = null;
      } else {
        const num = Number(val);
        if (!Number.isFinite(num) || num < 0) {
          throw new BadRequestException(
            `targets.${key} phải là số không âm hoặc null`,
          );
        }
        targets[key] = num;
      }
    }
  }

  let items: Array<{ key: string; target: number | null }> | undefined;
  if (body.items !== undefined) {
    if (!Array.isArray(body.items)) {
      throw new BadRequestException('items phải là mảng');
    }
    items = body.items.map((raw) => {
      if (typeof raw !== 'object' || raw === null) {
        throw new BadRequestException('Mỗi phần tử trong items phải là object');
      }
      const item = raw as Record<string, unknown>;
      const key = typeof item.key === 'string' ? item.key.trim() : '';
      if (!key) {
        throw new BadRequestException('Mỗi item phải có key');
      }
      if (item.target === null) {
        return { key, target: null };
      }
      const num = Number(item.target);
      if (!Number.isFinite(num) || num < 0) {
        throw new BadRequestException(
          `target của ${key} phải là số không âm hoặc null`,
        );
      }
      return { key, target: num };
    });
  }

  if (!targets && !items) {
    throw new BadRequestException('Cần truyền targets hoặc items');
  }

  return {
    ...(typeof body.month === 'string' ? { month: body.month } : {}),
    ...(targets ? { targets } : {}),
    ...(items ? { items } : {}),
  };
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
