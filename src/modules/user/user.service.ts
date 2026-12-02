import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../../shared/database.service';
import {
  Role,
  User as StoredUser,
  hashPassword as hashPasswordValue,
  verifyPasswordHash,
} from '../../shared/store.service';
import { TenantContextService } from '../../shared/tenant-context';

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
export class UserStoreService {
  constructor(private readonly database: DatabaseService) {}

  private async resolveDefaultScope() {
    const tenantResult = await this.database.query<{ id: string }>(
      "SELECT id FROM tenants ORDER BY CASE WHEN code = 'default' THEN 0 ELSE 1 END, id ASC LIMIT 1",
    );
    const tenantId = tenantResult.rows[0]?.id;
    if (!tenantId) return { tenantId: null, branchId: null };

    const branchResult = await this.database.query<{ id: string }>(
      `SELECT id
       FROM branches
       WHERE tenant_id = $1
       ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END,
                is_headquarters DESC,
                CASE WHEN name = 'Default branch' THEN 0 ELSE 1 END,
                created_at ASC
       LIMIT 1`,
      [tenantId],
    );

    return {
      tenantId,
      branchId: branchResult.rows[0]?.id ?? null,
    };
  }

  async findUser(username: string) {
    const result = await this.database.query<StoredUser>(
      'SELECT id, username, name, role, password_hash AS "passwordHash", active, email, phone, tenant_id AS "tenantId", branch_id AS "branchId", created_at AS "createdAt" FROM users WHERE username = $1',
      [username],
    );
    return result.rows[0];
  }

  async createUser(user: {
    id: string;
    username: string;
    name: string;
    role: Role;
    passwordHash: string;
    active: boolean;
    tenantId?: string;
    branchId?: string;
  }) {
    const scope =
      user.tenantId && user.branchId
        ? { tenantId: user.tenantId, branchId: user.branchId }
        : await this.resolveDefaultScope();
    const tenantId = user.tenantId ?? scope.tenantId;
    const branchId = user.branchId ?? scope.branchId;

    await this.database.query(
      'INSERT INTO users (id, username, name, role, password_hash, active, tenant_id, branch_id, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())',
      [
        user.id,
        user.username,
        user.name,
        user.role,
        user.passwordHash,
        user.active,
        tenantId,
        branchId,
      ],
    );
    return { ...user, tenantId, branchId };
  }

  async listUsers(tenantId: string, branchId?: string) {
    const result = await this.database.query<StoredUser>(
      `SELECT id, username, name, role, password_hash AS "passwordHash", active, email, phone, tenant_id AS "tenantId", branch_id AS "branchId", created_at AS "createdAt"
       FROM users
       WHERE tenant_id = $1
         AND ($2::text IS NULL OR branch_id::text = $2::text)
       ORDER BY username ASC`,
      [tenantId, branchId ?? null],
    );
    return result.rows;
  }

  async getUserById(id: string, tenantId: string) {
    const result = await this.database.query<StoredUser>(
      'SELECT id, username, name, role, password_hash AS "passwordHash", active, email, phone, tenant_id AS "tenantId", branch_id AS "branchId", created_at AS "createdAt" FROM users WHERE id = $1 AND tenant_id = $2',
      [id, tenantId],
    );
    return result.rows[0];
  }

  async updateUser(
    id: string,
    tenantId: string,
    user: {
      username: string;
      name: string;
      role: Role;
      active: boolean;
      passwordHash: string;
      branchId?: string;
    },
  ) {
    const result = await this.database.query<StoredUser>(
      'UPDATE users SET username = $3, name = $4, role = $5, active = $6, password_hash = $7, branch_id = COALESCE($8, branch_id) WHERE id = $1 AND tenant_id = $2 RETURNING id, username, name, role, password_hash AS "passwordHash", active, email, phone, tenant_id AS "tenantId", branch_id AS "branchId", created_at AS "createdAt"',
      [
        id,
        tenantId,
        user.username,
        user.name,
        user.role,
        user.active,
        user.passwordHash,
        user.branchId ?? null,
      ],
    );
    return result.rows[0];
  }

  async deleteUser(id: string, tenantId: string) {
    await this.database.query(
      'DELETE FROM users WHERE id = $1 AND tenant_id = $2',
      [id, tenantId],
    );
  }

  hashPassword(password: string) {
    return hashPasswordValue(password);
  }

  verifyPassword(user: StoredUser, password: string) {
    return verifyPasswordHash(user, password);
  }
}

@Injectable()
export class UserService {
  constructor(
    private readonly store: UserStoreService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async listUsers(tenantId: string, branchId?: string) {
    if (branchId !== undefined) {
      const normalized = branchId.trim();
      if (!normalized) {
        throw new BadRequestException('branchId không được để trống');
      }
      await this.tenantContext.assertBranchInTenant(tenantId, normalized);
      const users = await this.store.listUsers(tenantId, normalized);
      return users.map((user) => this.publicUser(user));
    }
    const users = await this.store.listUsers(tenantId);
    return users.map((user) => this.publicUser(user));
  }

  async register(
    input: {
      username: string;
      password: string;
      name: string;
      role?: 'ADMIN' | 'MANAGER' | 'STAFF';
      branchId?: string;
    },
    tenantId: string,
  ) {
    const username = input.username.trim();
    const name = input.name.trim();
    const role = input.role ?? 'STAFF';

    if (!username || !name || !input.password) {
      throw new BadRequestException(
        'Tên đăng nhập, mật khẩu và tên hiển thị là bắt buộc',
      );
    }

    if (input.password.length < 6) {
      throw new BadRequestException('Mật khẩu phải có ít nhất 6 ký tự');
    }

    const existing = await this.store.findUser(username);
    if (existing) {
      throw new BadRequestException('Tên đăng nhập đã tồn tại');
    }

    const id = randomUUID();
    const passwordHash = this.store.hashPassword(input.password);

    const created = await this.store.createUser({
      id,
      username,
      name,
      role,
      passwordHash,
      active: true,
      tenantId,
      branchId: input.branchId,
    });

    return {
      id,
      username,
      name,
      role,
      tenantId: created.tenantId,
      branchId: created.branchId,
    };
  }

  async updateUser(
    id: string,
    input: {
      username?: string;
      password?: string;
      name?: string;
      role?: 'ADMIN' | 'MANAGER' | 'STAFF';
      active?: boolean;
      branchId?: string;
    },
    tenantId: string,
  ) {
    const current = await this.store.getUserById(id, tenantId);
    if (!current) {
      throw new NotFoundException('Không tìm thấy tài khoản');
    }

    const username = input.username?.trim() ?? current.username;
    const name = input.name?.trim() ?? current.name;
    const role = input.role ?? current.role;
    const active = input.active ?? current.active;
    const password = input.password;

    if (!username || !name) {
      throw new BadRequestException(
        'Tên đăng nhập và tên hiển thị không được để trống',
      );
    }

    if (password && password.length < 6) {
      throw new BadRequestException('Mật khẩu phải có ít nhất 6 ký tự');
    }

    if (!['ADMIN', 'MANAGER', 'STAFF'].includes(role)) {
      throw new BadRequestException('Vai trò không hợp lệ');
    }

    if (username !== current.username) {
      const duplicate = await this.store.findUser(username);
      if (duplicate) {
        throw new BadRequestException('Tên đăng nhập đã tồn tại');
      }
    }

    let branchId = current.branchId;
    if (input.branchId !== undefined) {
      const normalizedBranchId = input.branchId.trim();
      if (!normalizedBranchId) {
        throw new BadRequestException('branchId không được để trống');
      }
      await this.tenantContext.assertBranchInTenant(
        tenantId,
        normalizedBranchId,
      );
      branchId = normalizedBranchId;
    }

    const updated = await this.store.updateUser(id, tenantId, {
      username,
      name,
      role,
      active,
      passwordHash: password
        ? this.store.hashPassword(password)
        : current.passwordHash,
      branchId,
    });

    return this.publicUser(updated);
  }

  async deleteUser(id: string, tenantId: string) {
    const current = await this.store.getUserById(id, tenantId);
    if (!current) {
      throw new NotFoundException('Không tìm thấy tài khoản');
    }

    await this.store.deleteUser(id, tenantId);
    return { message: 'Đã xóa tài khoản', id };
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
