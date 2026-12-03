import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { BranchScope } from '../../shared/branch-context';
import { DatabaseService } from '../../shared/database.service';
import { User } from '../../shared/store.service';

export interface PayrollRecord {
  id: string;
  employeeId: string;
  employeeName?: string;
  month: string;
  totalMinutes: number;
  hourlyRate: number;
  baseSalary: number;
  bonus: number;
  deduction: number;
  netSalary: number;
  status: string;
  confirmedAt?: string | null;
  confirmedBy?: string | null;
  paidAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface UpdatePayrollInput {
  hourlyRate?: number;
  baseSalary?: number;
  bonus?: number;
  deduction?: number;
  totalMinutes?: number;
}

@Injectable()
export class PayrollService implements OnModuleInit {
  private readonly logger = new Logger(PayrollService.name);

  constructor(private readonly database: DatabaseService) {}

  async onModuleInit() {
    try {
      await this.ensureConfirmationColumns('payroll');
      await this.ensureConfirmationColumns('employee_payrolls');
      await this.ensureAttendanceApprovalColumn('attendance');
      await this.ensureAttendanceApprovalColumn('employee_attendance');
    } catch (error) {
      this.logger.warn(
        `Không thể tự động kiểm tra cột xác nhận bảng lương: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async listPayroll(
    employeeId: string | undefined,
    month: string,
    scope: BranchScope,
    actor?: User,
  ) {
    let targetEmployeeId = employeeId?.trim() || undefined;
    if (actor?.role === 'STAFF') {
      const ownEmployee = await this.getEmployeeByUserId(actor.id, scope);
      if (targetEmployeeId && targetEmployeeId !== ownEmployee.id) {
        throw new ForbiddenException(
          'Bạn chỉ có thể xem bảng lương của chính mình',
        );
      }
      targetEmployeeId = ownEmployee.id;
    }

    const monthStart = `${month}-01`;
    const tableName = await this.resolveTableName(
      'payroll',
      'employee_payrolls',
    );

    if (tableName === 'employee_payrolls') {
      const result = await this.database.query<{ [key: string]: any }>(
        `
          SELECT p.id, p.employee_id AS "employeeId",
                 e.full_name AS "employeeName",
                 TO_CHAR(p.period_end, 'YYYY-MM') AS "month",
                 COALESCE(SUM(a.hours_worked), 0)::int AS "totalMinutes",
                 p.base_salary AS "baseSalary",
                 p.allowance AS bonus,
                 p.deduction,
                 p.total_salary AS "netSalary",
                 p.status,
                 p.confirmed_at AS "confirmedAt",
                 p.confirmed_by AS "confirmedBy",
                 p.paid_at AS "paidAt",
                 p.created_at AS "createdAt",
                 p.updated_at AS "updatedAt"
          FROM employee_payrolls p
          JOIN employees e ON e.id::text = p.employee_id::text
          LEFT JOIN employee_attendance a
            ON a.employee_id::text = p.employee_id::text
           AND a.work_date >= $3::date
           AND a.work_date < ($3::date + INTERVAL '1 month')
          WHERE e.branch_id = $1
            AND ($2::text IS NULL OR p.employee_id::text = $2::text)
            AND p.period_end >= $3::date
            AND p.period_end < ($3::date + INTERVAL '1 month')
          GROUP BY p.id, p.employee_id, e.full_name, p.base_salary, p.allowance, p.deduction, p.total_salary, p.status, p.confirmed_at, p.confirmed_by, p.paid_at, p.created_at, p.updated_at
          ORDER BY p.created_at DESC
        `,
        [scope.branchId, targetEmployeeId ?? null, monthStart],
      );

      return result.rows.map((row) => this.mapPayroll(row));
    }

    const result = await this.database.query<{ [key: string]: any }>(
      `
        SELECT p.id, p.employee_id AS "employeeId",
               e.full_name AS "employeeName",
               p.month,
               p.total_minutes AS "totalMinutes",
               p.hourly_rate AS "hourlyRate",
               p.base_salary AS "baseSalary",
               p.bonus,
               p.deduction,
               p.net_salary AS "netSalary",
               p.status,
               p.confirmed_at AS "confirmedAt",
               p.confirmed_by AS "confirmedBy",
               p.created_at AS "createdAt",
               p.updated_at AS "updatedAt"
        FROM payroll p
        JOIN employees e ON e.id::text = p.employee_id::text
        WHERE e.branch_id = $1
          AND ($2::text IS NULL OR p.employee_id::text = $2::text)
          AND p.month::text = $3::text
        ORDER BY p.created_at DESC
      `,
      [scope.branchId, targetEmployeeId ?? null, month],
    );

    return result.rows.map((row) => this.mapPayroll(row));
  }

  async listMyPayroll(month: string, scope: BranchScope, actor: User) {
    const ownEmployee = await this.getEmployeeByUserId(actor.id, scope);
    return this.listPayroll(ownEmployee.id, month, scope);
  }

  async calculatePayroll(
    employeeId: string,
    input: {
      month?: string;
      hourlyRate?: number;
      baseSalary?: number;
      bonus?: number;
      deduction?: number;
    } = {},
    scope: BranchScope,
  ) {
    const employee = await this.getEmployee(employeeId, scope);
    const month =
      input.month ??
      `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`;
    const monthStart = `${month}-01`;
    const tableName = await this.resolveTableName(
      'payroll',
      'employee_payrolls',
    );

    const hasExplicitHourlyRate = input.hourlyRate !== undefined;
    const baseSalary = hasExplicitHourlyRate
      ? Number(input.baseSalary ?? 0)
      : Number(input.baseSalary ?? employee.base_salary ?? 0);
    const hourlyRate = roundMoney(
      hasExplicitHourlyRate
        ? Number(input.hourlyRate)
        : baseSalary > 0
          ? baseSalary / 160
          : 0,
    );
    const bonus = roundMoney(Number(input.bonus ?? 0));
    const deduction = roundMoney(Number(input.deduction ?? 0));

    validateNonNegativeNumbers({ baseSalary, hourlyRate, bonus, deduction });

    if (tableName === 'employee_payrolls') {
      const attendance = await this.database.query<{ total_minutes: number }>(
        `
          SELECT COALESCE(SUM(hours_worked), 0)::float8 AS total_minutes
          FROM employee_attendance
          WHERE employee_id = $1
            AND COALESCE(approval_status, 'PENDING') <> 'REJECTED'
            AND work_date >= $2::date
            AND work_date < ($2::date + INTERVAL '1 month')
        `,
        [employeeId, monthStart],
      );

      const totalMinutes = Number(attendance.rows[0]?.total_minutes ?? 0);
      const workedSalary = (totalMinutes / 60) * hourlyRate;
      const netSalary = roundMoney(
        Math.max(0, workedSalary + bonus - deduction),
      );

      const id = randomUUID();
      const periodStart = monthStart;
      const periodEnd = new Date(
        Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0),
      )
        .toISOString()
        .slice(0, 10);

      await this.database.query(
        `
          INSERT INTO employee_payrolls (
            id, branch_id, employee_id, period_start, period_end, base_salary,
            working_days, attendance_days, overtime_hours, allowance,
            deduction, total_salary, status, paid_at, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, 0, 0, 0, $7, $8, $9, 'DRAFT', NULL, NOW(), NOW())
        `,
        [
          id,
          scope.branchId,
          employeeId,
          periodStart,
          periodEnd,
          baseSalary,
          bonus,
          deduction,
          netSalary,
        ],
      );

      const result = await this.database.query<{ [key: string]: any }>(
        `SELECT p.*, e.full_name AS "employeeName"
         FROM employee_payrolls p
         JOIN employees e ON e.id::text = p.employee_id::text
         WHERE p.id = $1`,
        [id],
      );

      return this.mapPayroll(result.rows[0]);
    }

    const attendance = await this.database.query<{ total_minutes: number }>(
      `
        SELECT COALESCE(SUM(total_minutes), 0)::int AS total_minutes
        FROM attendance
        WHERE employee_id = $1
          AND COALESCE(approval_status, 'PENDING') <> 'REJECTED'
          AND check_in >= $2::date
          AND check_in < ($2::date + INTERVAL '1 month')
      `,
      [employeeId, monthStart],
    );

    const totalMinutes = Number(attendance.rows[0]?.total_minutes ?? 0);
    const workedSalary = (totalMinutes / 60) * hourlyRate;
    const netSalary = roundMoney(Math.max(0, workedSalary + bonus - deduction));

    const id = randomUUID();
    await this.database.query(
      `
        INSERT INTO payroll (
          id, branch_id, employee_id, month, total_minutes, hourly_rate,
          base_salary, bonus, deduction, net_salary, status,
          created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'DRAFT', NOW(), NOW())
      `,
      [
        id,
        scope.branchId,
        employeeId,
        month,
        totalMinutes,
        hourlyRate,
        baseSalary,
        bonus,
        deduction,
        netSalary,
      ],
    );

    const result = await this.database.query<{ [key: string]: any }>(
      `SELECT p.*, e.full_name AS "employeeName"
       FROM payroll p
       JOIN employees e ON e.id::text = p.employee_id::text
       WHERE p.id = $1`,
      [id],
    );

    return this.mapPayroll(result.rows[0]);
  }

  async updatePayroll(
    id: string,
    input: UpdatePayrollInput,
    scope: BranchScope,
  ) {
    const tableName = await this.resolveTableName(
      'payroll',
      'employee_payrolls',
    );
    await this.ensureConfirmationColumns(tableName);

    const existing = await this.database.query<{ [key: string]: any }>(
      `SELECT p.*, e.full_name AS "employeeName"
       FROM ${tableName} p
       JOIN employees e ON e.id::text = p.employee_id::text
       WHERE p.id = $1 AND e.branch_id = $2
       LIMIT 1`,
      [id, scope.branchId],
    );

    const row = existing.rows[0];
    if (!row) {
      throw new NotFoundException(
        'Không tìm thấy bảng lương trong chi nhánh này',
      );
    }

    const current = this.mapPayroll(row);
    if (current.status === 'CONFIRMED') {
      throw new ConflictException(
        'Không thể chỉnh sửa bảng lương đã được nhân viên xác nhận',
      );
    }
    if (current.status === 'PAID') {
      throw new ConflictException(
        'Không thể chỉnh sửa bảng lương đã thanh toán',
      );
    }

    const baseSalary =
      input.baseSalary !== undefined
        ? Number(input.baseSalary)
        : current.baseSalary;
    const hourlyRate = roundMoney(
      input.hourlyRate !== undefined
        ? Number(input.hourlyRate)
        : input.baseSalary !== undefined && current.hourlyRate === 0
          ? baseSalary / 160
          : current.hourlyRate,
    );
    const totalMinutes =
      input.totalMinutes !== undefined
        ? Number(input.totalMinutes)
        : current.totalMinutes;
    const bonus =
      input.bonus !== undefined
        ? roundMoney(Number(input.bonus))
        : current.bonus;
    const deduction =
      input.deduction !== undefined
        ? roundMoney(Number(input.deduction))
        : current.deduction;

    validateNonNegativeNumbers({ baseSalary, hourlyRate, bonus, deduction });
    if (!Number.isInteger(totalMinutes) || totalMinutes < 0) {
      throw new BadRequestException('totalMinutes phải là số nguyên không âm');
    }

    const effectiveRate =
      hourlyRate > 0 ? hourlyRate : baseSalary > 0 ? baseSalary / 160 : 0;
    const netSalary = roundMoney(
      Math.max(0, (totalMinutes / 60) * effectiveRate + bonus - deduction),
    );

    if (tableName === 'employee_payrolls') {
      await this.database.query(
        `UPDATE employee_payrolls
         SET base_salary = $2,
             allowance = $3,
             deduction = $4,
             total_salary = $5,
             updated_at = NOW()
         WHERE id = $1`,
        [id, baseSalary, bonus, deduction, netSalary],
      );
    } else {
      await this.database.query(
        `UPDATE payroll
         SET total_minutes = $2,
             hourly_rate = $3,
             base_salary = $4,
             bonus = $5,
             deduction = $6,
             net_salary = $7,
             updated_at = NOW()
         WHERE id = $1`,
        [id, totalMinutes, hourlyRate, baseSalary, bonus, deduction, netSalary],
      );
    }

    const updated = await this.database.query<{ [key: string]: any }>(
      `SELECT p.*, e.full_name AS "employeeName"
       FROM ${tableName} p
       JOIN employees e ON e.id::text = p.employee_id::text
       WHERE p.id = $1`,
      [id],
    );

    return this.mapPayroll(updated.rows[0]);
  }

  async confirmPayroll(id: string, actor: User, scope: BranchScope) {
    const tableName = await this.resolveTableName(
      'payroll',
      'employee_payrolls',
    );
    await this.ensureConfirmationColumns(tableName);

    const existing = await this.database.query<{
      id: string;
      employee_id: string;
      status: string;
      user_id: string | null;
    }>(
      `SELECT p.id, p.employee_id::text AS employee_id, p.status, e.user_id::text AS user_id
       FROM ${tableName} p
       JOIN employees e ON e.id::text = p.employee_id::text
       WHERE p.id = $1 AND e.branch_id = $2
       LIMIT 1`,
      [id, scope.branchId],
    );

    const record = existing.rows[0];
    if (!record) {
      throw new NotFoundException(
        'Không tìm thấy bảng lương trong chi nhánh này',
      );
    }

    if (actor.role === 'STAFF') {
      const ownEmployee = await this.getEmployeeByUserId(actor.id, scope);
      if (record.employee_id !== ownEmployee.id) {
        throw new ForbiddenException(
          'Bạn chỉ có thể xác nhận bảng lương của chính mình',
        );
      }
    }

    if (record.status === 'CONFIRMED') {
      throw new ConflictException('Bảng lương đã được xác nhận trước đó');
    }
    if (record.status === 'PAID') {
      throw new ConflictException('Bảng lương đã được thanh toán');
    }

    await this.database.query(
      `UPDATE ${tableName}
       SET status = 'CONFIRMED',
           confirmed_at = NOW(),
           confirmed_by = $2,
           updated_at = NOW()
       WHERE id = $1`,
      [id, actor.id],
    );

    const updated = await this.database.query<{ [key: string]: any }>(
      `SELECT p.*, e.full_name AS "employeeName"
       FROM ${tableName} p
       JOIN employees e ON e.id::text = p.employee_id::text
       WHERE p.id = $1`,
      [id],
    );

    return this.mapPayroll(updated.rows[0]);
  }

  async markPaid(id: string, scope: BranchScope) {
    const tableName = await this.resolveTableName(
      'payroll',
      'employee_payrolls',
    );
    await this.ensureConfirmationColumns(tableName);

    const existing = await this.database.query<{
      id: string;
      status: string;
    }>(
      `SELECT p.id, p.status
       FROM ${tableName} p
       JOIN employees e ON e.id::text = p.employee_id::text
       WHERE p.id = $1 AND e.branch_id = $2
       LIMIT 1`,
      [id, scope.branchId],
    );

    const record = existing.rows[0];
    if (!record) {
      throw new NotFoundException(
        'Không tìm thấy bảng lương trong chi nhánh này',
      );
    }
    if (record.status === 'PAID') {
      throw new ConflictException('Bảng lương đã được thanh toán trước đó');
    }

    if (tableName === 'employee_payrolls') {
      await this.database.query(
        `UPDATE employee_payrolls
         SET status = 'PAID',
             paid_at = NOW(),
             updated_at = NOW()
         WHERE id = $1`,
        [id],
      );
    } else {
      await this.database.query(
        `UPDATE payroll
         SET status = 'PAID',
             updated_at = NOW()
         WHERE id = $1`,
        [id],
      );
    }

    const updated = await this.database.query<{ [key: string]: any }>(
      `SELECT p.*, e.full_name AS "employeeName"
       FROM ${tableName} p
       JOIN employees e ON e.id::text = p.employee_id::text
       WHERE p.id = $1`,
      [id],
    );

    return this.mapPayroll(updated.rows[0]);
  }

  private async ensureConfirmationColumns(tableName: string) {
    const check = await this.database.query<{ exists: boolean }>(
      'SELECT to_regclass($1) IS NOT NULL AS exists',
      [tableName],
    );
    if (!check.rows[0]?.exists) return;

    await this.database.query(
      `ALTER TABLE ${tableName}
         ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ,
         ADD COLUMN IF NOT EXISTS confirmed_by TEXT`,
    );
  }

  private async ensureAttendanceApprovalColumn(tableName: string) {
    const check = await this.database.query<{ exists: boolean }>(
      'SELECT to_regclass($1) IS NOT NULL AS exists',
      [tableName],
    );
    if (!check.rows[0]?.exists) return;

    await this.database.query(
      `ALTER TABLE ${tableName}
         ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'PENDING'`,
    );
  }

  private async resolveTableName(primary: string, fallback: string) {
    const primaryCheck = await this.database.query<{ exists: boolean }>(
      'SELECT to_regclass($1) IS NOT NULL AS exists',
      [primary],
    );
    if (primaryCheck.rows[0]?.exists) {
      return primary;
    }

    const fallbackCheck = await this.database.query<{ exists: boolean }>(
      'SELECT to_regclass($1) IS NOT NULL AS exists',
      [fallback],
    );
    if (fallbackCheck.rows[0]?.exists) {
      return fallback;
    }

    return primary;
  }

  private async getEmployee(employeeId: string, scope: BranchScope) {
    const result = await this.database.query<{
      id: string;
      base_salary: number;
    }>(
      'SELECT id, base_salary AS "base_salary" FROM employees WHERE id = $1 AND branch_id = $2',
      [employeeId, scope.branchId],
    );

    if (!result.rowCount) {
      throw new NotFoundException(
        'Không tìm thấy nhân viên trong chi nhánh này',
      );
    }

    return result.rows[0];
  }

  private async getEmployeeByUserId(userId: string, scope: BranchScope) {
    const result = await this.database.query<{ id: string }>(
      'SELECT id FROM employees WHERE user_id::text = $1::text AND branch_id = $2 LIMIT 1',
      [userId, scope.branchId],
    );
    const employee = result.rows[0];
    if (!employee) {
      throw new ForbiddenException(
        'Tài khoản chưa được liên kết với hồ sơ nhân viên trong chi nhánh này',
      );
    }
    return employee;
  }

  private mapPayroll(row: Record<string, unknown>): PayrollRecord {
    const value = (...keys: string[]) =>
      keys
        .map((key) => row[key])
        .find((item) => item !== undefined && item !== null);
    const dateToIso = (val: unknown) => {
      if (val instanceof Date) {
        return val.toISOString();
      }

      if (typeof val === 'string' && val) {
        return new Date(val).toISOString();
      }

      return null;
    };
    const status =
      typeof row.status === 'string' && row.status.trim()
        ? row.status
        : 'DRAFT';

    const toNumber = (val: unknown, fallback = 0): number => {
      if (typeof val === 'number' && Number.isFinite(val)) {
        return val;
      }

      if (typeof val === 'string' && val.trim() !== '') {
        const parsed = Number(val);
        return Number.isFinite(parsed) ? parsed : fallback;
      }

      return fallback;
    };
    const monthValue = value('month', 'period_end');
    const month =
      typeof monthValue === 'string' && /^\d{4}-\d{2}$/.test(monthValue)
        ? monthValue
        : (dateToIso(monthValue)?.slice(0, 7) ?? '');
    const employeeId = value('employeeId', 'employee_id');
    const employeeName = value('employeeName', 'employee_name');
    const confirmedBy = value('confirmedBy', 'confirmed_by');
    const id = value('id');

    return {
      id: typeof id === 'string' || typeof id === 'number' ? String(id) : '',
      employeeId:
        typeof employeeId === 'string' || typeof employeeId === 'number'
          ? String(employeeId)
          : '',
      ...(typeof employeeName === 'string' && employeeName
        ? { employeeName }
        : {}),
      month,
      totalMinutes: toNumber(value('totalMinutes', 'total_minutes')),
      hourlyRate: toNumber(value('hourlyRate', 'hourly_rate')),
      baseSalary: toNumber(value('baseSalary', 'base_salary')),
      bonus: toNumber(value('bonus', 'allowance')),
      deduction: toNumber(value('deduction')),
      netSalary: toNumber(value('netSalary', 'net_salary', 'total_salary')),
      status,
      confirmedAt: dateToIso(value('confirmedAt', 'confirmed_at')),
      confirmedBy:
        typeof confirmedBy === 'string' && confirmedBy ? confirmedBy : null,
      paidAt: dateToIso(value('paidAt', 'paid_at')),
      createdAt: dateToIso(value('createdAt', 'created_at')),
      updatedAt: dateToIso(value('updatedAt', 'updated_at')),
    };
  }
}

function validateNonNegativeNumbers(values: {
  baseSalary: number;
  hourlyRate: number;
  bonus: number;
  deduction: number;
}) {
  if (
    !Number.isFinite(values.baseSalary) ||
    values.baseSalary < 0 ||
    !Number.isFinite(values.hourlyRate) ||
    values.hourlyRate < 0 ||
    !Number.isFinite(values.bonus) ||
    values.bonus < 0 ||
    !Number.isFinite(values.deduction) ||
    values.deduction < 0
  ) {
    throw new BadRequestException(
      'Mức lương, đơn giá giờ, thưởng và khấu trừ phải là số không âm',
    );
  }
}

function roundMoney(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
