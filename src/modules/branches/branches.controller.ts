import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  type AuthenticatedRequest,
  TenantContextService,
} from '../../shared/tenant-context';
import { AuthGuard, Roles } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import {
  BranchesService,
  BranchStatus,
  CreateBranchInput,
  UpdateBranchInput,
} from './branches.service';

@Controller('branches')
@UseGuards(AuthGuard)
export class BranchesController {
  constructor(
    private readonly branches: BranchesService,
    private readonly tenantContext: TenantContextService,
    private readonly authService: AuthService,
  ) {}

  @Get()
  @Roles('ADMIN', 'MANAGER')
  list(@Req() request: AuthenticatedRequest) {
    return this.branches.list(this.tenantContext.resolveTenantId(request));
  }

  @Get('summary')
  @Roles('ADMIN')
  summarizeAll(
    @Req() request: AuthenticatedRequest,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.branches.summarizeAll(
      this.tenantContext.resolveTenantId(request),
      from,
      to,
    );
  }

  @Get(':id/summary')
  @Roles('ADMIN', 'MANAGER')
  summarizeOne(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    if (request.user.role !== 'ADMIN' && request.user.branchId !== id) {
      throw new ForbiddenException(
        'Bạn không có quyền xem thống kê chi nhánh khác',
      );
    }
    return this.branches.summarizeOne(
      id,
      this.tenantContext.resolveTenantId(request),
      from,
      to,
    );
  }

  @Get(':id')
  @Roles('ADMIN', 'MANAGER')
  get(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.branches.get(id, this.tenantContext.resolveTenantId(request));
  }

  @Post()
  @Roles('ADMIN')
  create(@Body() body: unknown = {}, @Req() request: AuthenticatedRequest) {
    return this.branches.create(
      this.tenantContext.resolveTenantId(request),
      validateCreateInput(body),
    );
  }

  @Post(':id/switch')
  @Roles('ADMIN')
  switchBranch(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Headers('authorization') authorization?: string,
  ) {
    const token = authorization?.replace(/^Bearer\s+/i, '') ?? '';
    return this.authService.switchBranch(token, request.user, id);
  }

  @Patch(':id')
  @Roles('ADMIN')
  update(
    @Param('id') id: string,
    @Body() body: unknown = {},
    @Req() request: AuthenticatedRequest,
  ) {
    return this.branches.update(
      id,
      this.tenantContext.resolveTenantId(request),
      validateUpdateInput(body),
    );
  }

  @Delete(':id')
  @Roles('ADMIN')
  delete(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.branches.delete(
      id,
      this.tenantContext.resolveTenantId(request),
    );
  }
}

function validateCreateInput(body: unknown): CreateBranchInput {
  const values = ensureRecord(body);
  const code = requiredString(values, 'code');
  const name = requiredString(values, 'name');
  const address = requiredString(values, 'address');
  const phone = requiredString(values, 'phone');
  const status = normalizeStatus(values.status);
  const tableCount = normalizeTableCount(values.tableCount);
  const isHeadquarters = normalizeBoolean(values.isHeadquarters);
  const managerName = normalizeManagerName(values.managerName);
  return {
    code,
    name,
    address,
    phone,
    ...(managerName === undefined ? {} : { managerName }),
    ...(status === undefined ? {} : { status }),
    ...(tableCount === undefined ? {} : { tableCount }),
    ...(isHeadquarters === undefined ? {} : { isHeadquarters }),
  };
}

function validateUpdateInput(body: unknown): UpdateBranchInput {
  const values = ensureRecord(body);
  const input: UpdateBranchInput = {};
  for (const field of ['code', 'name', 'address', 'phone'] as const) {
    if (values[field] !== undefined) {
      input[field] = requiredString(values, field);
    }
  }
  if (values.managerName !== undefined) {
    input.managerName = normalizeManagerName(values.managerName) ?? null;
  }
  const status = normalizeStatus(values.status);
  if (status !== undefined) input.status = status;
  const tableCount = normalizeTableCount(values.tableCount);
  if (tableCount !== undefined) input.tableCount = tableCount;
  const isHeadquarters = normalizeBoolean(values.isHeadquarters);
  if (isHeadquarters !== undefined) input.isHeadquarters = isHeadquarters;
  return input;
}

function ensureRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new BadRequestException('Body phải là một object JSON');
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== 'string' || !value.trim()) {
    throw new BadRequestException(`${field} không được để trống`);
  }
  return value.trim();
}

function normalizeManagerName(value: unknown): string | undefined {
  if (value === null) return undefined;
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new BadRequestException('managerName phải là chuỗi');
  }
  return value.trim() || undefined;
}

function normalizeStatus(value: unknown): BranchStatus | undefined {
  if (value === undefined) return undefined;
  if (value !== 'ACTIVE' && value !== 'INACTIVE') {
    throw new BadRequestException('status phải là ACTIVE hoặc INACTIVE');
  }
  return value;
}

function normalizeTableCount(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new BadRequestException('tableCount phải là số nguyên không âm');
  }
  return value;
}

function normalizeBoolean(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new BadRequestException('isHeadquarters phải là boolean');
  }
  return value;
}
