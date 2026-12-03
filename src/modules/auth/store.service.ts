import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../../shared/database.service';
import {
  Role,
  User,
  hashPassword as hashPasswordValue,
  verifyPasswordHash,
} from '../../shared/store.service';

export interface SessionBranchInfo {
  id: string;
  code: string;
  name: string;
  address: string;
  phone: string;
  status: string;
  isHeadquarters: boolean;
}

@Injectable()
export class AuthStoreService {
  constructor(private readonly database: DatabaseService) {}

  private async resolveDefaultBranchId(): Promise<string | null> {
    const branchResult = await this.database.query<{ id: string }>(
      `SELECT id
       FROM branches
       ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END,
                is_headquarters DESC,
                CASE WHEN name = 'Default branch' THEN 0 ELSE 1 END,
                created_at ASC
       LIMIT 1`,
    );
    return branchResult.rows[0]?.id ?? null;
  }

  async findUser(username: string) {
    const result = await this.database.query<User>(
      'SELECT id, username, name, role, password_hash AS "passwordHash", active, email, phone, branch_id AS "branchId", created_at AS "createdAt" FROM users WHERE username = $1',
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
    branchId?: string;
  }) {
    const branchId = user.branchId ?? (await this.resolveDefaultBranchId());

    await this.database.query(
      'INSERT INTO users (id, username, name, role, password_hash, active, branch_id, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())',
      [
        user.id,
        user.username,
        user.name,
        user.role,
        user.passwordHash,
        user.active,
        branchId,
      ],
    );
    return { ...user, branchId };
  }

  async listUsers() {
    const result = await this.database.query<User>(
      'SELECT id, username, name, role, password_hash AS "passwordHash", active, email, phone, branch_id AS "branchId", created_at AS "createdAt" FROM users ORDER BY username ASC',
    );
    return result.rows;
  }

  async getUserById(id: string) {
    const result = await this.database.query<User>(
      'SELECT id, username, name, role, password_hash AS "passwordHash", active, email, phone, branch_id AS "branchId", created_at AS "createdAt" FROM users WHERE id = $1',
      [id],
    );
    return result.rows[0];
  }

  async updateUser(
    id: string,
    user: {
      username: string;
      name: string;
      role: Role;
      active: boolean;
      passwordHash: string;
      branchId?: string;
    },
  ) {
    const result = await this.database.query<User>(
      'UPDATE users SET username = $2, name = $3, role = $4, active = $5, password_hash = $6, branch_id = COALESCE($7, branch_id) WHERE id = $1 RETURNING id, username, name, role, password_hash AS "passwordHash", active, branch_id AS "branchId"',
      [
        id,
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

  async deleteUser(id: string) {
    await this.database.query('DELETE FROM users WHERE id = $1', [id]);
  }

  hashPassword(password: string) {
    return hashPasswordValue(password);
  }

  verifyPassword(user: User, password: string) {
    return verifyPasswordHash(user, password);
  }

  async createSession(userId: string, branchId?: string) {
    const token = randomUUID();
    const createdAt = new Date();
    const resolvedBranchId = branchId ?? (await this.resolveDefaultBranchId());

    await this.database.query(
      'INSERT INTO sessions (token, user_id, branch_id, created_at) VALUES ($1, $2, $3, $4)',
      [token, userId, resolvedBranchId, createdAt],
    );
    return {
      token,
      userId,
      branchId: resolvedBranchId,
      createdAt: createdAt.toISOString(),
    };
  }

  async updateSessionBranch(token: string, branchId: string) {
    await this.database.query(
      'UPDATE sessions SET branch_id = $2 WHERE token = $1',
      [token, branchId],
    );
  }

  async getBranchInfo(
    branchId?: string | null,
  ): Promise<SessionBranchInfo | null> {
    if (!branchId) return null;
    const result = await this.database.query<SessionBranchInfo>(
      `SELECT id, code, name, address, phone, status, is_headquarters AS "isHeadquarters"
       FROM branches
       WHERE id = $1
       LIMIT 1`,
      [branchId],
    );
    return result.rows[0] ?? null;
  }

  async getUserByToken(token: string) {
    const result = await this.database.query<User>(
      'SELECT u.id, u.username, u.name, u.role, u.password_hash AS "passwordHash", u.active, u.email, u.phone, COALESCE(s.branch_id, u.branch_id) AS "branchId", u.created_at AS "createdAt" FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = $1 AND u.active = TRUE',
      [token],
    );
    return result.rows[0];
  }

  async deleteSession(token: string) {
    await this.database.query('DELETE FROM sessions WHERE token = $1', [token]);
  }
}
