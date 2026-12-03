import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Request } from 'express';
import { DatabaseService } from './database.service';
import { User } from './store.service';

export type BranchScope = {
  branchId: string;
};

export type AuthenticatedRequest = Request & { user: User };

export function isBranchScoped(
  value: Partial<BranchScope> | undefined,
): value is BranchScope {
  return !!value?.branchId;
}

export function branchScopeClause(alias = 't', branchParam = '$1') {
  return `${alias}.branch_id = ${branchParam}`;
}

@Injectable()
export class BranchContextService {
  constructor(private readonly database: DatabaseService) {}

  async resolveScope(
    request: AuthenticatedRequest,
    requestedBranchId?: string,
  ): Promise<BranchScope> {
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
      await this.assertBranchExists(overrideBranchId);
      return { branchId: overrideBranchId };
    }

    if (!sessionBranchId) {
      throw new ForbiddenException('Tài khoản chưa được gán chi nhánh');
    }

    return { branchId: sessionBranchId };
  }

  async assertBranchExists(
    branchId: string,
    requireActive = false,
  ): Promise<{ id: string; status: string }> {
    const result = await this.database.query<{ id: string; status: string }>(
      'SELECT id, status FROM branches WHERE id = $1 LIMIT 1',
      [branchId],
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
