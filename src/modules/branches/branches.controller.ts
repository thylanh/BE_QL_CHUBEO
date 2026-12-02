import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { AuthGuard, Roles } from '../auth/auth.guard';
import { User } from '../../shared/store.service';
import {
  BranchesService,
  BranchStatus,
  CreateBranchInput,
  UpdateBranchInput,
} from './branches.service';

type AuthenticatedRequest = Request & { user: User };

@Controller('branches')
@UseGuards(AuthGuard)
export class BranchesController {
  constructor(private readonly branches: BranchesService) {}

  @Get()
  @Roles('ADMIN', 'MANAGER')
  list(@Req() request: AuthenticatedRequest) {
    return this.branches.list(getTenantId(request));
  }

  @Get(':id')
  @Roles('ADMIN', 'MANAGER')
  get(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.branches.get(id, getTenantId(request));
  }

  @Post()
  @Roles('ADMIN')
  create(@Body() body: unknown = {}, @Req() request: AuthenticatedRequest) {
    return this.branches.create(
      getTenantId(request),
      validateCreateInput(body),
    );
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
      getTenantId(request),
      validateUpdateInput(body),
    );
  }

  @Delete(':id')
  @Roles('ADMIN')
  delete(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.branches.delete(id, getTenantId(request));
  }
}

function getTenantId(request: AuthenticatedRequest): string {
  const tenantId = request.user.tenantId?.trim();
  if (!tenantId) {
    throw new ForbiddenException('Tài khoản chưa được gán doanh nghiệp');
  }
  return tenantId;
}

function validateCreateInput(body: unknown): CreateBranchInput {
  const values = ensureRecord(body);
  const code = requiredString(values, 'code');
  const name = requiredString(values, 'name');
  const address = requiredString(values, 'address');
  const phone = requiredString(values, 'phone');
  const status = normalizeStatus(values.status);
  const isHeadquarters = normalizeBoolean(values.isHeadquarters);
  const managerName = normalizeManagerName(values.managerName);
  return {
    code,
    name,
    address,
    phone,
    ...(managerName === undefined ? {} : { managerName }),
    ...(status === undefined ? {} : { status }),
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

function normalizeBoolean(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new BadRequestException('isHeadquarters phải là boolean');
  }
  return value;
}
