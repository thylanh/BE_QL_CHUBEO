import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { BranchContextService } from '../../shared/branch-context';
import { User as StoredUser } from '../../shared/store.service';
import { AuthStoreService } from './store.service';

export interface User {
  id: string;
  name: string;
  email: string;
  role: 'ADMIN' | 'MANAGER' | 'STAFF';
  status: 'ACTIVE' | 'INACTIVE';
  phone?: string;
  branchId?: string;
  createdAt: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly store: AuthStoreService,
    private readonly branchContext: BranchContextService,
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
      await this.branchContext.assertBranchExists(normalizedBranchId, true);
      targetBranchId = normalizedBranchId;
    }

    const session = await this.store.createSession(user.id, targetBranchId);
    const branchId = session.branchId ?? null;
    const branch = await this.store.getBranchInfo(branchId);

    return {
      accessToken: session.token,
      user: this.publicUser({
        ...user,
        branchId: branchId ?? undefined,
      }),
      branchId,
      branch,
    };
  }

  async me(user: StoredUser) {
    const branchId = user.branchId ?? null;
    const branch = await this.store.getBranchInfo(branchId);
    return {
      user: this.publicUser(user),
      branchId,
      branch,
    };
  }

  async switchBranch(token: string, user: StoredUser, branchId: string) {
    if (user.role !== 'ADMIN') {
      throw new ForbiddenException('Chỉ ADMIN mới có quyền chuyển chi nhánh');
    }

    await this.branchContext.assertBranchExists(branchId, true);
    await this.store.updateSessionBranch(token, branchId);
    const branch = await this.store.getBranchInfo(branchId);

    return {
      branchId,
      branch,
      user: this.publicUser({ ...user, branchId }),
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
      ...(user.branchId ? { branchId: user.branchId } : {}),
      createdAt: user.createdAt
        ? new Date(user.createdAt).toISOString()
        : new Date(0).toISOString(),
    };
  }
}
