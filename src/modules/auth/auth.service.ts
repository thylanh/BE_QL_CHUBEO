import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { User as StoredUser } from '../../shared/store.service';
import { TenantContextService } from '../../shared/tenant-context';
import { AuthStoreService } from './store.service';

export interface User {
  id: string;
  name: string;
  email: string;
  role: 'ADMIN' | 'MANAGER' | 'STAFF';
  status: 'ACTIVE' | 'INACTIVE';
  phone?: string;
  tenantId?: string;
  branchId?: string;
  createdAt: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly store: AuthStoreService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async login(username: string, password: string, requestedBranchId?: string) {
    const user = await this.store.findUser(username);
    if (!user || !user.active || !this.store.verifyPassword(user, password)) {
      throw new UnauthorizedException('Tên đăng nhập hoặc mật khẩu không đúng');
    }

    let targetBranchId = user.branchId ?? undefined;
    if (requestedBranchId?.trim()) {
      const normalizedBranchId = requestedBranchId.trim();
      if (user.role !== 'ADMIN' && normalizedBranchId !== user.branchId) {
        throw new ForbiddenException(
          'Bạn không có quyền đăng nhập vào chi nhánh này',
        );
      }
      if (!user.tenantId) {
        throw new ForbiddenException('Tài khoản chưa được gán doanh nghiệp');
      }
      await this.tenantContext.assertBranchInTenant(
        user.tenantId,
        normalizedBranchId,
        true,
      );
      targetBranchId = normalizedBranchId;
    }

    const session = await this.store.createSession(
      user.id,
      user.tenantId ?? undefined,
      targetBranchId,
    );
    const tenantId = session.tenantId ?? null;
    const branchId = session.branchId ?? null;
    const branch = await this.store.getBranchInfo(tenantId, branchId);

    return {
      accessToken: session.token,
      user: this.publicUser({
        ...user,
        tenantId: tenantId ?? undefined,
        branchId: branchId ?? undefined,
      }),
      tenantId,
      branchId,
      branch,
    };
  }

  async me(user: StoredUser) {
    const tenantId = user.tenantId ?? null;
    const branchId = user.branchId ?? null;
    const branch = await this.store.getBranchInfo(tenantId, branchId);
    return {
      user: this.publicUser(user),
      tenantId,
      branchId,
      branch,
    };
  }

  async switchBranch(token: string, user: StoredUser, branchId: string) {
    if (user.role !== 'ADMIN') {
      throw new ForbiddenException('Chỉ ADMIN mới có quyền chuyển chi nhánh');
    }
    const tenantId = user.tenantId?.trim();
    if (!tenantId) {
      throw new ForbiddenException('Tài khoản chưa được gán doanh nghiệp');
    }

    await this.tenantContext.assertBranchInTenant(tenantId, branchId, true);
    await this.store.updateSessionBranch(token, branchId);
    const branch = await this.store.getBranchInfo(tenantId, branchId);

    return {
      tenantId,
      branchId,
      branch,
      user: this.publicUser({ ...user, tenantId, branchId }),
    };
  }

  async logout(token: string) {
    await this.store.deleteSession(token);
  }

  publicUser(user: StoredUser): User {
    return {
      id: user.id,
      name: user.name,
      email: user.email ?? user.username,
      role: user.role,
      status: user.active ? 'ACTIVE' : 'INACTIVE',
      ...(user.phone ? { phone: user.phone } : {}),
      ...(user.tenantId ? { tenantId: user.tenantId } : {}),
      ...(user.branchId ? { branchId: user.branchId } : {}),
      createdAt: user.createdAt
        ? new Date(user.createdAt).toISOString()
        : new Date(0).toISOString(),
    };
  }
}
