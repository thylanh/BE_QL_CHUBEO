import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Request } from 'express';
import { DatabaseService } from './database.service';
import { User } from './store.service';

export type TenantScope = {
  tenantId: string;
  branchId: string;
};

export type AuthenticatedRequest = Request & { user: User };

export function isTenantScoped(
  value: Partial<TenantScope> | undefined,
): value is TenantScope {
  return !!value?.tenantId && !!value?.branchId;
}

export function tenantScopeClause(
  alias = 't',
  tenantParam = '$1',
  branchParam = '$2',
) {
  return `${alias}.tenant_id = ${tenantParam} AND ${alias}.branch_id = ${branchParam}`;
}

@Injectable()
export class TenantContextService {
  constructor(private readonly database: DatabaseService) {}

  resolveTenantId(request: AuthenticatedRequest): string {
    const tenantId = request.user?.tenantId?.trim();
    if (!tenantId) {
      throw new ForbiddenException('Tài khoản chưa được gán doanh nghiệp');
    }
    return tenantId;
  }

  async resolveScope(
    request: AuthenticatedRequest,
    requestedBranchId?: string,
  ): Promise<TenantScope> {
    const tenantId = this.resolveTenantId(request);
    const headerBranchId = extractHeaderBranchId(request);

    if (requestedBranchId !== undefined && !requestedBranchId.trim()) {
      throw new BadRequestException('branchId không được để trống');
    }

    const overrideBranchId = requestedBranchId?.trim() || headerBranchId;
    const sessionBranchId = request.user?.branchId?.trim();

    if (overrideBranchId && overrideBranchId !== sessionBranchId) {
      if (request.user.role !== 'ADMIN') {
        throw new ForbiddenException(
          'Bạn không có quyền truy cập chi nhánh khác',
        );
      }
      await this.assertBranchInTenant(tenantId, overrideBranchId);
      return { tenantId, branchId: overrideBranchId };
    }

    if (!sessionBranchId) {
      throw new ForbiddenException('Tài khoản chưa được gán chi nhánh');
    }

    return { tenantId, branchId: sessionBranchId };
  }

  async assertBranchInTenant(
    tenantId: string,
    branchId: string,
    requireActive = false,
  ): Promise<{ id: string; status: string }> {
    const result = await this.database.query<{ id: string; status: string }>(
      'SELECT id, status FROM branches WHERE id = $1 AND tenant_id = $2 LIMIT 1',
      [branchId, tenantId],
    );
    const branch = result.rows[0];
    if (!branch) {
      throw new NotFoundException('Không tìm thấy chi nhánh');
    }
    if (requireActive && branch.status !== 'ACTIVE') {
      throw new BadRequestException('Chi nhánh hiện đang ngừng hoạt động');
    }
    return branch;
  }
}

function extractHeaderBranchId(request: Request): string | undefined {
  const raw = request.headers['x-branch-id'];
  if (Array.isArray(raw)) {
    const first = raw[0]?.trim();
    return first || undefined;
  }
  if (typeof raw === 'string') {
    if (!raw.trim()) {
      throw new BadRequestException('x-branch-id không được để trống');
    }
    return raw.trim();
  }
  return undefined;
}
