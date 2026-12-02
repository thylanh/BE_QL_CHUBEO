import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../../shared/database.service';

export type BranchStatus = 'ACTIVE' | 'INACTIVE';

export interface Branch {
  id: string;
  code: string;
  name: string;
  address: string;
  phone: string;
  managerName?: string;
  status: BranchStatus;
  tableCount?: number;
  employeeCount?: number;
  isHeadquarters?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface CreateBranchInput {
  code: string;
  name: string;
  address: string;
  phone: string;
  managerName?: string;
  status?: BranchStatus;
  isHeadquarters?: boolean;
}

export interface UpdateBranchInput {
  code?: string;
  name?: string;
  address?: string;
  phone?: string;
  managerName?: string | null;
  status?: BranchStatus;
  isHeadquarters?: boolean;
}

interface BranchRow extends Omit<Branch, 'createdAt' | 'updatedAt'> {
  createdAt: Date | string;
  updatedAt: Date | string;
}

const branchSelect = `
  SELECT id, code, name, address, phone, manager_name AS "managerName",
         status, is_headquarters AS "isHeadquarters",
         created_at AS "createdAt", updated_at AS "updatedAt"
  FROM branches
`;

@Injectable()
export class BranchesService {
  constructor(private readonly database: DatabaseService) {}

  async list(tenantId: string): Promise<Branch[]> {
    const result = await this.database.query<BranchRow>(
      `${branchSelect}
       WHERE tenant_id = $1
       ORDER BY is_headquarters DESC, name ASC`,
      [tenantId],
    );
    return result.rows.map(mapBranch);
  }

  async get(id: string, tenantId: string): Promise<Branch> {
    const result = await this.database.query<BranchRow>(
      `${branchSelect} WHERE id = $1 AND tenant_id = $2`,
      [id, tenantId],
    );
    const branch = result.rows[0];
    if (!branch) throw new NotFoundException('Không tìm thấy chi nhánh');
    return mapBranch(branch);
  }

  async create(tenantId: string, input: CreateBranchInput): Promise<Branch> {
    const code = requiredText(input.code, 'Mã chi nhánh');
    const name = requiredText(input.name, 'Tên chi nhánh');
    const address = requiredText(input.address, 'Địa chỉ');
    const phone = requiredText(input.phone, 'Số điện thoại');
    const status = input.status ?? 'ACTIVE';
    const isHeadquarters = input.isHeadquarters ?? false;
    validateStatus(status);
    if (isHeadquarters && status !== 'ACTIVE') {
      throw new BadRequestException('Trụ sở chính phải đang hoạt động');
    }

    const id = randomUUID();
    try {
      const branch = await this.database.transaction(async (client) => {
        if (isHeadquarters) {
          await client.query(
            'UPDATE branches SET is_headquarters = FALSE, updated_at = NOW() WHERE tenant_id = $1 AND is_headquarters = TRUE',
            [tenantId],
          );
        }

        const result = await client.query<BranchRow>(
          `INSERT INTO branches (
             id, tenant_id, code, name, address, phone, manager_name,
             status, is_headquarters, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())
           RETURNING id, code, name, address, phone, manager_name AS "managerName",
                     status, is_headquarters AS "isHeadquarters",
                     created_at AS "createdAt", updated_at AS "updatedAt"`,
          [
            id,
            tenantId,
            code.toUpperCase(),
            name,
            address,
            phone,
            optionalText(input.managerName) ?? null,
            status,
            isHeadquarters,
          ],
        );
        return result.rows[0];
      });
      return mapBranch(branch);
    } catch (error) {
      throw translateDatabaseError(error);
    }
  }

  async update(
    id: string,
    tenantId: string,
    input: UpdateBranchInput,
  ): Promise<Branch> {
    if (input.status !== undefined) validateStatus(input.status);

    const current = await this.get(id, tenantId);
    const status = input.status ?? current.status;
    const isHeadquarters =
      input.isHeadquarters ??
      (status === 'INACTIVE' ? false : (current.isHeadquarters ?? false));
    if (isHeadquarters && status !== 'ACTIVE') {
      throw new BadRequestException('Trụ sở chính phải đang hoạt động');
    }

    const code =
      input.code === undefined
        ? current.code
        : requiredText(input.code, 'Mã chi nhánh').toUpperCase();
    const name =
      input.name === undefined
        ? current.name
        : requiredText(input.name, 'Tên chi nhánh');
    const address =
      input.address === undefined
        ? current.address
        : requiredText(input.address, 'Địa chỉ');
    const phone =
      input.phone === undefined
        ? current.phone
        : requiredText(input.phone, 'Số điện thoại');
    const managerName =
      input.managerName === undefined
        ? (current.managerName ?? null)
        : (optionalText(input.managerName) ?? null);

    try {
      const branch = await this.database.transaction(async (client) => {
        if (isHeadquarters) {
          await client.query(
            'UPDATE branches SET is_headquarters = FALSE, updated_at = NOW() WHERE tenant_id = $1 AND is_headquarters = TRUE AND id <> $2',
            [tenantId, id],
          );
        }

        const result = await client.query<BranchRow>(
          `UPDATE branches
           SET code = $3, name = $4, address = $5, phone = $6,
               manager_name = $7, status = $8, is_headquarters = $9,
               updated_at = NOW()
           WHERE id = $1 AND tenant_id = $2
           RETURNING id, code, name, address, phone, manager_name AS "managerName",
                     status, is_headquarters AS "isHeadquarters",
                     created_at AS "createdAt", updated_at AS "updatedAt"`,
          [
            id,
            tenantId,
            code,
            name,
            address,
            phone,
            managerName,
            status,
            isHeadquarters,
          ],
        );
        if (!result.rows[0]) {
          throw new NotFoundException('Không tìm thấy chi nhánh');
        }
        return result.rows[0];
      });
      return mapBranch(branch);
    } catch (error) {
      throw translateDatabaseError(error);
    }
  }

  async delete(id: string, tenantId: string) {
    try {
      return await this.database.transaction(async (client) => {
        const branch = await client.query<{ id: string }>(
          'SELECT id FROM branches WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
          [id, tenantId],
        );
        if (!branch.rows[0]) {
          throw new NotFoundException('Không tìm thấy chi nhánh');
        }

        const references = await client.query<{ count: number | string }>(
          `SELECT (
             (SELECT COUNT(*) FROM users WHERE branch_id = $1) +
             (SELECT COUNT(*) FROM sessions WHERE branch_id = $1)
           ) AS count`,
          [id],
        );
        if (Number(references.rows[0]?.count ?? 0) > 0) {
          throw new ConflictException(
            'Không thể xóa chi nhánh đang được tài khoản hoặc phiên đăng nhập sử dụng',
          );
        }

        await client.query(
          'DELETE FROM branches WHERE id = $1 AND tenant_id = $2',
          [id, tenantId],
        );
        return { id, message: 'Đã xóa chi nhánh' };
      });
    } catch (error) {
      throw translateDatabaseError(error);
    }
  }
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new BadRequestException(`${label} không được để trống`);
  }
  return value.trim();
}

function optionalText(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new BadRequestException('managerName phải là chuỗi');
  }
  return value.trim() || undefined;
}

function validateStatus(value: string) {
  if (value !== 'ACTIVE' && value !== 'INACTIVE') {
    throw new BadRequestException('status phải là ACTIVE hoặc INACTIVE');
  }
}

function mapBranch(row: BranchRow): Branch {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    address: row.address,
    phone: row.phone,
    ...(row.managerName ? { managerName: row.managerName } : {}),
    status: row.status,
    isHeadquarters: Boolean(row.isHeadquarters),
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

function translateDatabaseError(error: unknown): unknown {
  if (isPostgresError(error, '23505')) {
    const constraint =
      'constraint' in error && typeof error.constraint === 'string'
        ? error.constraint
        : undefined;
    if (constraint === 'branches_one_headquarters_per_tenant') {
      return new ConflictException('Doanh nghiệp chỉ được có một trụ sở chính');
    }
    return new ConflictException('Mã chi nhánh đã tồn tại trong doanh nghiệp');
  }
  if (isPostgresError(error, '23503')) {
    return new ConflictException(
      'Không thể thay đổi chi nhánh do dữ liệu liên quan đang sử dụng',
    );
  }
  return error;
}

function isPostgresError(
  error: unknown,
  code: string,
): error is { code: string } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === code
  );
}
