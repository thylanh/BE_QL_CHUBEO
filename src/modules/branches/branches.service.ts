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
  tableCount?: number;
  isHeadquarters?: boolean;
}

export interface UpdateBranchInput {
  code?: string;
  name?: string;
  address?: string;
  phone?: string;
  managerName?: string | null;
  status?: BranchStatus;
  tableCount?: number;
  isHeadquarters?: boolean;
}

export interface BranchSummary {
  branch: Branch;
  from: string | null;
  to: string | null;
  revenue: {
    orderCount: number;
    totalRevenue: number;
  };
  orders: {
    total: number;
    pending: number;
    completed: number;
    cancelled: number;
  };
  inventory: {
    totalItems: number;
    lowStockCount: number;
    outOfStockCount: number;
    totalValue: number;
  };
  cashbook: {
    income: number;
    expense: number;
    balance: number;
  };
  menuCount: number;
  employeeCount: number;
}

interface BranchRow extends Omit<Branch, 'createdAt' | 'updatedAt'> {
  createdAt: Date | string;
  updatedAt: Date | string;
}

interface BranchSummaryRow extends BranchRow {
  completedOrderCount: number | string;
  totalRevenue: number | string;
  totalOrders: number | string;
  pendingOrders: number | string;
  cancelledOrders: number | string;
  inventoryTotalItems: number | string;
  inventoryLowStockCount: number | string;
  inventoryOutOfStockCount: number | string;
  inventoryTotalValue: number | string;
  cashbookIncome: number | string;
  cashbookExpense: number | string;
  menuCount: number | string;
}

const branchSelect = `
  SELECT b.id, b.code, b.name, b.address, b.phone,
         b.manager_name AS "managerName",
         b.status,
         COALESCE(b.table_count, 0)::int AS "tableCount",
         COALESCE((
           SELECT COUNT(*)::int
           FROM employees e
           WHERE e.tenant_id::text = b.tenant_id::text
             AND e.branch_id::text = b.id::text
             AND e.status <> 'RESIGNED'
         ), 0)::int AS "employeeCount",
         b.is_headquarters AS "isHeadquarters",
         b.created_at AS "createdAt",
         b.updated_at AS "updatedAt"
  FROM branches b
`;

@Injectable()
export class BranchesService {
  constructor(private readonly database: DatabaseService) {}

  async list(tenantId: string): Promise<Branch[]> {
    const result = await this.database.query<BranchRow>(
      `${branchSelect}
       WHERE b.tenant_id = $1
       ORDER BY b.is_headquarters DESC, b.name ASC`,
      [tenantId],
    );
    return result.rows.map(mapBranch);
  }

  async get(id: string, tenantId: string): Promise<Branch> {
    const result = await this.database.query<BranchRow>(
      `${branchSelect} WHERE b.id = $1 AND b.tenant_id = $2`,
      [id, tenantId],
    );
    const branch = result.rows[0];
    if (!branch) throw new NotFoundException('Không tìm thấy chi nhánh');
    return mapBranch(branch);
  }

  async summarizeAll(tenantId: string, from?: string, to?: string) {
    validateDateRange(from, to);
    const rows = await this.querySummaryRows(tenantId, null, from, to);
    return {
      from: from ?? null,
      to: to ?? null,
      branches: rows.map((row) => mapSummaryRow(row, from, to)),
    };
  }

  async summarizeOne(
    id: string,
    tenantId: string,
    from?: string,
    to?: string,
  ): Promise<BranchSummary> {
    validateDateRange(from, to);
    const rows = await this.querySummaryRows(tenantId, id, from, to);
    const row = rows[0];
    if (!row) throw new NotFoundException('Không tìm thấy chi nhánh');
    return mapSummaryRow(row, from, to);
  }

  async create(tenantId: string, input: CreateBranchInput): Promise<Branch> {
    const code = requiredText(input.code, 'Mã chi nhánh');
    const name = requiredText(input.name, 'Tên chi nhánh');
    const address = requiredText(input.address, 'Địa chỉ');
    const phone = requiredText(input.phone, 'Số điện thoại');
    const status = input.status ?? 'ACTIVE';
    const tableCount = validateTableCount(input.tableCount ?? 0);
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
             status, table_count, is_headquarters, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW(), NOW())
           RETURNING id, code, name, address, phone, manager_name AS "managerName",
                     status, COALESCE(table_count, 0)::int AS "tableCount",
                     0::int AS "employeeCount",
                     is_headquarters AS "isHeadquarters",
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
            tableCount,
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
    if (input.tableCount !== undefined) validateTableCount(input.tableCount);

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
    const tableCount =
      input.tableCount === undefined
        ? (current.tableCount ?? 0)
        : validateTableCount(input.tableCount);

    try {
      await this.database.transaction(async (client) => {
        if (isHeadquarters) {
          await client.query(
            'UPDATE branches SET is_headquarters = FALSE, updated_at = NOW() WHERE tenant_id = $1 AND is_headquarters = TRUE AND id <> $2',
            [tenantId, id],
          );
        }

        const result = await client.query<{ id: string }>(
          `UPDATE branches
           SET code = $3, name = $4, address = $5, phone = $6,
               manager_name = $7, status = $8, table_count = $9,
               is_headquarters = $10, updated_at = NOW()
           WHERE id = $1 AND tenant_id = $2
           RETURNING id`,
          [
            id,
            tenantId,
            code,
            name,
            address,
            phone,
            managerName,
            status,
            tableCount,
            isHeadquarters,
          ],
        );
        if (!result.rows[0]) {
          throw new NotFoundException('Không tìm thấy chi nhánh');
        }
      });
      return this.get(id, tenantId);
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
             (SELECT COUNT(*) FROM sessions WHERE branch_id = $1) +
             (SELECT COUNT(*) FROM orders WHERE tenant_id = $2 AND branch_id = $1) +
             (SELECT COUNT(*) FROM inventory WHERE tenant_id = $2 AND branch_id = $1) +
             (SELECT COUNT(*) FROM menu_items WHERE tenant_id = $2 AND branch_id = $1) +
             (SELECT COUNT(*) FROM employees WHERE tenant_id = $2 AND branch_id = $1) +
             (SELECT COUNT(*) FROM shop_cashbook_entries WHERE tenant_id = $2 AND branch_id = $1) +
             (SELECT COUNT(*) FROM calendar_events WHERE tenant_id = $2 AND branch_id = $1)
           ) AS count`,
          [id, tenantId],
        );
        if (Number(references.rows[0]?.count ?? 0) > 0) {
          throw new ConflictException(
            'Không thể xóa chi nhánh đang có dữ liệu hoạt động (tài khoản, đơn hàng, tồn kho, nhân sự hoặc thu chi)',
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

  private async querySummaryRows(
    tenantId: string,
    branchId: string | null,
    from?: string,
    to?: string,
  ): Promise<BranchSummaryRow[]> {
    const result = await this.database.query<BranchSummaryRow>(
      `
      SELECT
        b.id, b.code, b.name, b.address, b.phone,
        b.manager_name AS "managerName",
        b.status,
        COALESCE(b.table_count, 0)::int AS "tableCount",
        COALESCE(emp."employeeCount", 0)::int AS "employeeCount",
        b.is_headquarters AS "isHeadquarters",
        b.created_at AS "createdAt",
        b.updated_at AS "updatedAt",
        COALESCE(ord."completedOrderCount", 0)::int AS "completedOrderCount",
        COALESCE(ord."totalRevenue", 0)::float8 AS "totalRevenue",
        COALESCE(ord."totalOrders", 0)::int AS "totalOrders",
        COALESCE(ord."pendingOrders", 0)::int AS "pendingOrders",
        COALESCE(ord."cancelledOrders", 0)::int AS "cancelledOrders",
        COALESCE(inv."inventoryTotalItems", 0)::int AS "inventoryTotalItems",
        COALESCE(inv."inventoryLowStockCount", 0)::int AS "inventoryLowStockCount",
        COALESCE(inv."inventoryOutOfStockCount", 0)::int AS "inventoryOutOfStockCount",
        COALESCE(inv."inventoryTotalValue", 0)::float8 AS "inventoryTotalValue",
        COALESCE(cb."cashbookIncome", 0)::float8 AS "cashbookIncome",
        COALESCE(cb."cashbookExpense", 0)::float8 AS "cashbookExpense",
        COALESCE(mn."menuCount", 0)::int AS "menuCount"
      FROM branches b
      LEFT JOIN (
        SELECT branch_id::text AS branch_id,
               COUNT(*) FILTER (WHERE status <> 'RESIGNED')::int AS "employeeCount"
        FROM employees
        WHERE tenant_id::text = $1::text
        GROUP BY branch_id::text
      ) emp ON emp.branch_id = b.id::text
      LEFT JOIN (
        SELECT branch_id::text AS branch_id,
               COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS "completedOrderCount",
               COALESCE(SUM(total) FILTER (WHERE status = 'COMPLETED'), 0)::float8 AS "totalRevenue",
               COUNT(*)::int AS "totalOrders",
               COUNT(*) FILTER (WHERE status IN ('PENDING', 'CONFIRMED', 'PROCESSING'))::int AS "pendingOrders",
               COUNT(*) FILTER (WHERE status = 'CANCELLED')::int AS "cancelledOrders"
        FROM orders
        WHERE tenant_id::text = $1::text
          AND ($3::date IS NULL OR created_at >= $3::date)
          AND ($4::date IS NULL OR created_at < ($4::date + INTERVAL '1 day'))
        GROUP BY branch_id::text
      ) ord ON ord.branch_id = b.id::text
      LEFT JOIN (
        SELECT branch_id::text AS branch_id,
               COUNT(*)::int AS "inventoryTotalItems",
               COUNT(*) FILTER (WHERE quantity <= min_quantity)::int AS "inventoryLowStockCount",
               COUNT(*) FILTER (WHERE quantity <= 0)::int AS "inventoryOutOfStockCount",
               COALESCE(SUM(quantity * cost_price), 0)::float8 AS "inventoryTotalValue"
        FROM inventory
        WHERE tenant_id::text = $1::text
        GROUP BY branch_id::text
      ) inv ON inv.branch_id = b.id::text
      LEFT JOIN (
        SELECT branch_id::text AS branch_id,
               COALESCE(SUM(amount) FILTER (WHERE type = 'INCOME'), 0)::float8 AS "cashbookIncome",
               COALESCE(SUM(amount) FILTER (WHERE type = 'EXPENSE'), 0)::float8 AS "cashbookExpense"
        FROM shop_cashbook_entries
        WHERE tenant_id::text = $1::text
          AND ($3::date IS NULL OR occurred_at >= $3::date)
          AND ($4::date IS NULL OR occurred_at < ($4::date + INTERVAL '1 day'))
        GROUP BY branch_id::text
      ) cb ON cb.branch_id = b.id::text
      LEFT JOIN (
        SELECT branch_id::text AS branch_id,
               COUNT(*)::int AS "menuCount"
        FROM menu_items
        WHERE tenant_id::text = $1::text
        GROUP BY branch_id::text
      ) mn ON mn.branch_id = b.id::text
      WHERE b.tenant_id::text = $1::text
        AND ($2::text IS NULL OR b.id::text = $2::text)
      ORDER BY b.is_headquarters DESC, b.name ASC
      `,
      [tenantId, branchId, from ?? null, to ?? null],
    );
    return result.rows;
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

function validateTableCount(value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new BadRequestException('tableCount phải là số nguyên không âm');
  }
  return value;
}

function validateDateRange(from?: string, to?: string) {
  const isValidDate = (value: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(new Date(`${value}T00:00:00.000Z`).getTime()) &&
    new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;

  if ((from && !isValidDate(from)) || (to && !isValidDate(to))) {
    throw new BadRequestException('from và to phải có định dạng YYYY-MM-DD');
  }
  if (from && to && from > to) {
    throw new BadRequestException('from phải nhỏ hơn hoặc bằng to');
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
    tableCount: Number(row.tableCount ?? 0),
    employeeCount: Number(row.employeeCount ?? 0),
    isHeadquarters: Boolean(row.isHeadquarters),
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

function mapSummaryRow(
  row: BranchSummaryRow,
  from?: string,
  to?: string,
): BranchSummary {
  const income = Number(row.cashbookIncome ?? 0);
  const expense = Number(row.cashbookExpense ?? 0);
  const employeeCount = Number(row.employeeCount ?? 0);

  return {
    branch: mapBranch(row),
    from: from ?? null,
    to: to ?? null,
    revenue: {
      orderCount: Number(row.completedOrderCount ?? 0),
      totalRevenue: Number(row.totalRevenue ?? 0),
    },
    orders: {
      total: Number(row.totalOrders ?? 0),
      pending: Number(row.pendingOrders ?? 0),
      completed: Number(row.completedOrderCount ?? 0),
      cancelled: Number(row.cancelledOrders ?? 0),
    },
    inventory: {
      totalItems: Number(row.inventoryTotalItems ?? 0),
      lowStockCount: Number(row.inventoryLowStockCount ?? 0),
      outOfStockCount: Number(row.inventoryOutOfStockCount ?? 0),
      totalValue: Number(row.inventoryTotalValue ?? 0),
    },
    cashbook: {
      income,
      expense,
      balance: income - expense,
    },
    menuCount: Number(row.menuCount ?? 0),
    employeeCount,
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
