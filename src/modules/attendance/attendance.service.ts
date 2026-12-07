import {
  BadRequestException,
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

export type AttendanceStatus = 'PRESENT' | 'LATE' | 'ABSENT' | 'LEAVE';
export type AttendanceApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

const STANDARD_SHIFT_MINUTES = 480; // 8 hours

export interface AttendanceRecord {
  id: string;
  employeeId: string;
  employeeCode?: string;
  employeeName?: string;
  workDate?: string | null;
  checkIn: string | null;
  checkOut: string | null;
  totalMinutes: number;
  hoursWorked: number;
  overtimeMinutes: number;
  overtimeHours: number;
  status: AttendanceStatus;
  approvalStatus: AttendanceApprovalStatus;
  reason?: string | null;
  note?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface AttendanceListFilters {
  employeeId?: string;
  month?: string;
  from?: string;
  to?: string;
  approvalStatus?: AttendanceApprovalStatus;
}

export interface UpdateAttendanceInput {
  checkIn?: string;
  checkOut?: string;
  totalMinutes?: number;
  hoursWorked?: number;
  overtimeMinutes?: number;
  status?: AttendanceStatus;
  reason?: string;
  note?: string;
  approvalStatus?: AttendanceApprovalStatus;
  approved?: boolean;
}

export interface AttendanceEmployeeSummary {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  workingDays: number;
  totalMinutes: number;
  totalHours: number;
  overtimeMinutes: number;
  overtimeHours: number;
  lateCount: number;
  presentCount: number;
  absentCount: number;
  leaveCount: number;
  pendingCount: number;
  approvedCount: number;
  rejectedCount: number;
}

@Injectable()
export class AttendanceService implements OnModuleInit {
  private readonly logger = new Logger(AttendanceService.name);

  constructor(private readonly database: DatabaseService) {}

  async onModuleInit() {
    try {
      await this.ensureWorkflowColumns('attendance');
      await this.ensureWorkflowColumns('employee_attendance');
    } catch (error) {
      this.logger.warn(
        `Không thể tự động kiểm tra cột quy trình chấm công: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async listAttendance(
    filters: AttendanceListFilters = {},
    scope: BranchScope,
    actor?: User,
  ) {
    const targetEmployeeId = await this.resolveFilterEmployeeId(
      filters.employeeId,
      scope,
      actor,
    );
    const { fromDate, toDate } = resolveDateWindow(
      filters.month,
      filters.from,
      filters.to,
      false,
    );

    const tableName = await this.resolveTableName(
      'attendance',
      'employee_attendance',
    );
    await this.ensureWorkflowColumns(tableName);

    if (tableName === 'employee_attendance') {
      const result = await this.database.query<{ [key: string]: any }>(
        `
          SELECT a.id, a.employee_id AS "employeeId",
                 e.code AS "employeeCode",
                 e.full_name AS "employeeName",
                 a.work_date AS "workDate",
                 a.check_in AS "checkIn",
                 a.check_out AS "checkOut",
                 a.hours_worked AS "totalMinutes",
                 COALESCE(a.overtime_minutes, 0) AS "overtimeMinutes",
                 a.status,
                 COALESCE(a.approval_status, 'PENDING') AS "approvalStatus",
                 a.adjustment_reason AS reason,
                 a.note,
                 a.approved_by AS "approvedBy",
                 a.approved_at AS "approvedAt",
                 a.created_at AS "createdAt",
                 a.updated_at AS "updatedAt"
          FROM employee_attendance a
          JOIN employees e ON e.id::text = a.employee_id::text
          WHERE e.branch_id = $1
            AND ($2::text IS NULL OR a.employee_id::text = $2::text)
            AND ($3::date IS NULL OR a.work_date >= $3::date)
            AND ($4::date IS NULL OR a.work_date <= $4::date)
            AND ($5::text IS NULL OR COALESCE(a.approval_status, 'PENDING') = $5::text)
          ORDER BY a.work_date DESC, a.created_at DESC
        `,
        [
          scope.branchId,
          targetEmployeeId ?? null,
          fromDate,
          toDate,
          filters.approvalStatus ?? null,
        ],
      );

      return result.rows.map((row) => this.mapAttendance(row));
    }

    const result = await this.database.query<{ [key: string]: any }>(
      `
        SELECT a.id, a.employee_id AS "employeeId",
               e.code AS "employeeCode",
               e.full_name AS "employeeName",
               a.check_in AS "checkIn",
               a.check_out AS "checkOut",
               a.total_minutes AS "totalMinutes",
               COALESCE(a.overtime_minutes, 0) AS "overtimeMinutes",
               a.status,
               COALESCE(a.approval_status, 'PENDING') AS "approvalStatus",
               a.adjustment_reason AS reason,
               a.note,
               a.approved_by AS "approvedBy",
               a.approved_at AS "approvedAt",
               a.created_at AS "createdAt",
               a.updated_at AS "updatedAt"
        FROM attendance a
        JOIN employees e ON e.id::text = a.employee_id::text
        WHERE e.branch_id = $1
          AND ($2::text IS NULL OR a.employee_id::text = $2::text)
          AND ($3::date IS NULL OR a.check_in >= $3::date)
          AND ($4::date IS NULL OR a.check_in < ($4::date + INTERVAL '1 day'))
          AND ($5::text IS NULL OR COALESCE(a.approval_status, 'PENDING') = $5::text)
        ORDER BY a.check_in DESC NULLS LAST
      `,
      [
        scope.branchId,
        targetEmployeeId ?? null,
        fromDate,
        toDate,
        filters.approvalStatus ?? null,
      ],
    );

    return result.rows.map((row) => this.mapAttendance(row));
  }

  async checkIn(
    employeeId: string | undefined,
    note: string | undefined,
    scope: BranchScope,
    actor?: User,
  ) {
    const employee = await this.resolveTargetEmployee(employeeId, scope, actor);
    const tableName = await this.resolveTableName(
      'attendance',
      'employee_attendance',
    );
    await this.ensureWorkflowColumns(tableName);

    if (tableName === 'employee_attendance') {
      const existing = await this.database.query<{ id: string }>(
        `SELECT id FROM employee_attendance WHERE employee_id = $1 AND check_out IS NULL ORDER BY work_date DESC LIMIT 1`,
        [employee.id],
      );

      if (existing.rowCount) {
        throw new BadRequestException(
          'Nhân viên đã chấm công vào và chưa chấm ra',
        );
      }

      const checkIn = new Date();
      const id = randomUUID();
      const status = this.getStatus(checkIn);
      await this.database.query(
        `
          INSERT INTO employee_attendance (
            id, branch_id, employee_id, work_date, check_in, check_out, hours_worked, overtime_minutes, status, approval_status, note, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, NULL, 0, 0, $6, 'PENDING', $7, NOW(), NOW())
        `,
        [
          id,
          scope.branchId,
          employee.id,
          formatVietnamDate(checkIn),
          checkIn.toISOString(),
          status,
          note?.trim() || null,
        ],
      );

      return this.getAttendanceById(id, tableName, scope);
    }

    const existing = await this.database.query<{ id: string }>(
      `SELECT id FROM attendance WHERE employee_id = $1 AND check_out IS NULL ORDER BY check_in DESC LIMIT 1`,
      [employee.id],
    );

    if (existing.rowCount) {
      throw new BadRequestException(
        'Nhân viên đã chấm công vào và chưa chấm ra',
      );
    }

    const checkIn = new Date();
    const id = randomUUID();
    const status = this.getStatus(checkIn);
    await this.database.query(
      `
        INSERT INTO attendance (
          id, branch_id, employee_id, check_in, check_out, total_minutes, overtime_minutes, status, approval_status, note, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, NULL, 0, 0, $5, 'PENDING', $6, NOW(), NOW())
      `,
      [
        id,
        scope.branchId,
        employee.id,
        checkIn.toISOString(),
        status,
        note?.trim() || null,
      ],
    );

    return this.getAttendanceById(id, tableName, scope);
  }

  async checkOut(
    employeeId: string | undefined,
    note: string | undefined,
    scope: BranchScope,
    actor?: User,
  ) {
    const employee = await this.resolveTargetEmployee(employeeId, scope, actor);
    const tableName = await this.resolveTableName(
      'attendance',
      'employee_attendance',
    );
    await this.ensureWorkflowColumns(tableName);

    if (tableName === 'employee_attendance') {
      const current = await this.database.query<{ [key: string]: any }>(
        `
          SELECT *
          FROM employee_attendance
          WHERE employee_id = $1 AND check_out IS NULL
          ORDER BY work_date DESC, check_in DESC
          LIMIT 1
        `,
        [employee.id],
      );

      if (!current.rowCount) {
        throw new NotFoundException('Nhân viên chưa chấm công vào');
      }

      const record = current.rows[0];
      const checkOut = new Date();
      const checkInValue = this.toIsoDate(record.check_in);

      if (!checkInValue) {
        throw new BadRequestException('Dữ liệu chấm công không hợp lệ');
      }

      const totalMinutes = this.calculateMinutes(
        new Date(checkInValue),
        checkOut,
      );
      const overtimeMinutes = Math.max(
        0,
        totalMinutes - STANDARD_SHIFT_MINUTES,
      );
      const status = record.status === 'LATE' ? 'LATE' : 'PRESENT';

      await this.database.query(
        `
          UPDATE employee_attendance
          SET check_out = $1,
              hours_worked = $2,
              overtime_minutes = $3,
              status = $4,
              note = COALESCE($5, note),
              updated_at = NOW()
          WHERE id = $6
        `,
        [
          checkOut.toISOString(),
          totalMinutes,
          overtimeMinutes,
          status,
          note?.trim() || record.note || null,
          record.id,
        ],
      );

      return this.getAttendanceById(String(record.id), tableName, scope);
    }

    const current = await this.database.query<{ [key: string]: any }>(
      `
        SELECT *
        FROM attendance
        WHERE employee_id = $1 AND check_out IS NULL
        ORDER BY check_in DESC
        LIMIT 1
      `,
      [employee.id],
    );

    if (!current.rowCount) {
      throw new NotFoundException('Nhân viên chưa chấm công vào');
    }

    const record = current.rows[0];
    const checkOut = new Date();
    const checkInValue = this.toIsoDate(record.check_in);

    if (!checkInValue) {
      throw new BadRequestException('Dữ liệu chấm công không hợp lệ');
    }

    const totalMinutes = this.calculateMinutes(
      new Date(checkInValue),
      checkOut,
    );
    const overtimeMinutes = Math.max(0, totalMinutes - STANDARD_SHIFT_MINUTES);

    await this.database.query(
      `
        UPDATE attendance
        SET check_out = $1,
            total_minutes = $2,
            overtime_minutes = $3,
            status = $4,
            note = COALESCE($5, note),
            updated_at = NOW()
        WHERE id = $6
      `,
      [
        checkOut.toISOString(),
        totalMinutes,
        overtimeMinutes,
        record.status || 'PRESENT',
        note?.trim() || record.note || null,
        record.id,
      ],
    );

    return this.getAttendanceById(String(record.id), tableName, scope);
  }

  async updateAttendance(
    id: string,
    input: UpdateAttendanceInput,
    actor: User,
    scope: BranchScope,
  ) {
    const tableName = await this.resolveTableName(
      'attendance',
      'employee_attendance',
    );
    await this.ensureWorkflowColumns(tableName);

    const current = await this.getAttendanceById(id, tableName, scope);

    const checkInIso =
      input.checkIn !== undefined
        ? parseTimestamp(input.checkIn, 'checkIn')
        : current.checkIn;
    const checkOutIso =
      input.checkOut !== undefined
        ? parseTimestamp(input.checkOut, 'checkOut')
        : current.checkOut;

    if (
      checkInIso &&
      checkOutIso &&
      new Date(checkOutIso).getTime() < new Date(checkInIso).getTime()
    ) {
      throw new BadRequestException('checkOut phải lớn hơn hoặc bằng checkIn');
    }

    let totalMinutes = current.totalMinutes;
    if (input.totalMinutes !== undefined) {
      if (!Number.isInteger(input.totalMinutes) || input.totalMinutes < 0) {
        throw new BadRequestException(
          'totalMinutes phải là số nguyên không âm',
        );
      }
      totalMinutes = input.totalMinutes;
    } else if (input.hoursWorked !== undefined) {
      if (!Number.isFinite(input.hoursWorked) || input.hoursWorked < 0) {
        throw new BadRequestException('hoursWorked phải là số không âm');
      }
      totalMinutes = Math.round(input.hoursWorked * 60);
    } else if (
      (input.checkIn !== undefined || input.checkOut !== undefined) &&
      checkInIso &&
      checkOutIso
    ) {
      totalMinutes = this.calculateMinutes(
        new Date(checkInIso),
        new Date(checkOutIso),
      );
    }

    let overtimeMinutes = current.overtimeMinutes;
    if (input.overtimeMinutes !== undefined) {
      if (
        !Number.isInteger(input.overtimeMinutes) ||
        input.overtimeMinutes < 0
      ) {
        throw new BadRequestException(
          'overtimeMinutes phải là số nguyên không âm',
        );
      }
      overtimeMinutes = input.overtimeMinutes;
    } else if (
      input.totalMinutes !== undefined ||
      input.hoursWorked !== undefined ||
      input.checkIn !== undefined ||
      input.checkOut !== undefined
    ) {
      overtimeMinutes = Math.max(0, totalMinutes - STANDARD_SHIFT_MINUTES);
    }

    const status = input.status ?? current.status;
    if (!['PRESENT', 'LATE', 'ABSENT', 'LEAVE'].includes(status)) {
      throw new BadRequestException(
        'status phải là PRESENT, LATE, ABSENT hoặc LEAVE',
      );
    }

    const approvalStatus: AttendanceApprovalStatus =
      input.approvalStatus ??
      (input.approved === true ? 'APPROVED' : current.approvalStatus);
    if (!['PENDING', 'APPROVED', 'REJECTED'].includes(approvalStatus)) {
      throw new BadRequestException(
        'approvalStatus phải là PENDING, APPROVED hoặc REJECTED',
      );
    }

    const reason =
      input.reason !== undefined
        ? input.reason.trim() || null
        : (current.reason ?? null);
    const note =
      input.note !== undefined
        ? input.note.trim() || null
        : (current.note ?? null);

    const approvedBy =
      approvalStatus === 'PENDING'
        ? null
        : approvalStatus === current.approvalStatus && current.approvedBy
          ? current.approvedBy
          : actor.id;
    const approvedAtSql =
      approvalStatus === 'PENDING'
        ? 'NULL'
        : approvalStatus === current.approvalStatus && current.approvedAt
          ? 'approved_at'
          : 'NOW()';

    if (tableName === 'employee_attendance') {
      await this.database.query(
        `UPDATE employee_attendance
         SET check_in = $2,
             check_out = $3,
             hours_worked = $4,
             overtime_minutes = $5,
             status = $6,
             approval_status = $7,
             adjustment_reason = $8,
             note = $9,
             approved_by = $10,
             approved_at = ${approvedAtSql},
             updated_at = NOW()
         WHERE id = $1`,
        [
          id,
          checkInIso,
          checkOutIso,
          totalMinutes,
          overtimeMinutes,
          status,
          approvalStatus,
          reason,
          note,
          approvedBy,
        ],
      );
    } else {
      await this.database.query(
        `UPDATE attendance
         SET check_in = $2,
             check_out = $3,
             total_minutes = $4,
             overtime_minutes = $5,
             status = $6,
             approval_status = $7,
             adjustment_reason = $8,
             note = $9,
             approved_by = $10,
             approved_at = ${approvedAtSql},
             updated_at = NOW()
         WHERE id = $1`,
        [
          id,
          checkInIso,
          checkOutIso,
          totalMinutes,
          overtimeMinutes,
          status,
          approvalStatus,
          reason,
          note,
          approvedBy,
        ],
      );
    }

    return this.getAttendanceById(id, tableName, scope);
  }

  async approveAttendance(
    id: string,
    input: UpdateAttendanceInput,
    actor: User,
    scope: BranchScope,
  ) {
    const approvalStatus = input.approvalStatus ?? 'APPROVED';
    return this.updateAttendance(
      id,
      {
        ...input,
        approvalStatus,
        approved: approvalStatus === 'APPROVED',
      },
      actor,
      scope,
    );
  }

  async summarizeAttendance(
    filters: {
      employeeId?: string;
      month?: string;
      from?: string;
      to?: string;
    },
    scope: BranchScope,
    actor?: User,
  ) {
    const targetEmployeeId = await this.resolveFilterEmployeeId(
      filters.employeeId,
      scope,
      actor,
    );
    const { fromDate, toDate } = resolveDateWindow(
      filters.month,
      filters.from,
      filters.to,
      true,
    );

    const tableName = await this.resolveTableName(
      'attendance',
      'employee_attendance',
    );
    await this.ensureWorkflowColumns(tableName);

    const result =
      tableName === 'employee_attendance'
        ? await this.database.query<{
            employeeId: string;
            employeeCode: string;
            employeeName: string;
            workingDays: number | string;
            totalMinutes: number | string;
            overtimeMinutes: number | string;
            lateCount: number | string;
            presentCount: number | string;
            absentCount: number | string;
            leaveCount: number | string;
            pendingCount: number | string;
            approvedCount: number | string;
            rejectedCount: number | string;
          }>(
            `SELECT e.id::text AS "employeeId",
                    e.code AS "employeeCode",
                    e.full_name AS "employeeName",
                    COUNT(DISTINCT a.work_date) FILTER (
                      WHERE a.id IS NOT NULL
                        AND COALESCE(a.approval_status, 'PENDING') <> 'REJECTED'
                        AND a.status IN ('PRESENT', 'LATE')
                    )::int AS "workingDays",
                    COALESCE(SUM(a.hours_worked) FILTER (
                      WHERE COALESCE(a.approval_status, 'PENDING') <> 'REJECTED'
                    ), 0)::int AS "totalMinutes",
                    COALESCE(SUM(COALESCE(a.overtime_minutes, 0)) FILTER (
                      WHERE COALESCE(a.approval_status, 'PENDING') <> 'REJECTED'
                    ), 0)::int AS "overtimeMinutes",
                    COUNT(*) FILTER (
                      WHERE a.status = 'LATE'
                        AND COALESCE(a.approval_status, 'PENDING') <> 'REJECTED'
                    )::int AS "lateCount",
                    COUNT(*) FILTER (
                      WHERE a.status = 'PRESENT'
                        AND COALESCE(a.approval_status, 'PENDING') <> 'REJECTED'
                    )::int AS "presentCount",
                    COUNT(*) FILTER (
                      WHERE a.status = 'ABSENT'
                        AND COALESCE(a.approval_status, 'PENDING') <> 'REJECTED'
                    )::int AS "absentCount",
                    COUNT(*) FILTER (
                      WHERE a.status = 'LEAVE'
                        AND COALESCE(a.approval_status, 'PENDING') <> 'REJECTED'
                    )::int AS "leaveCount",
                    COUNT(*) FILTER (
                      WHERE a.id IS NOT NULL
                        AND COALESCE(a.approval_status, 'PENDING') = 'PENDING'
                    )::int AS "pendingCount",
                    COUNT(*) FILTER (
                      WHERE COALESCE(a.approval_status, 'PENDING') = 'APPROVED'
                    )::int AS "approvedCount",
                    COUNT(*) FILTER (
                      WHERE COALESCE(a.approval_status, 'PENDING') = 'REJECTED'
                    )::int AS "rejectedCount"
             FROM employees e
             LEFT JOIN employee_attendance a
               ON a.employee_id::text = e.id::text
              AND ($3::date IS NULL OR a.work_date >= $3::date)
              AND ($4::date IS NULL OR a.work_date <= $4::date)
             WHERE e.branch_id = $1
               AND ($2::text IS NULL OR e.id::text = $2::text)
             GROUP BY e.id, e.code, e.full_name
             ORDER BY e.full_name ASC`,
            [scope.branchId, targetEmployeeId ?? null, fromDate, toDate],
          )
        : await this.database.query<{
            employeeId: string;
            employeeCode: string;
            employeeName: string;
            workingDays: number | string;
            totalMinutes: number | string;
            overtimeMinutes: number | string;
            lateCount: number | string;
            presentCount: number | string;
            absentCount: number | string;
            leaveCount: number | string;
            pendingCount: number | string;
            approvedCount: number | string;
            rejectedCount: number | string;
          }>(
            `SELECT e.id::text AS "employeeId",
                    e.code AS "employeeCode",
                    e.full_name AS "employeeName",
                    COUNT(DISTINCT (a.check_in AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) FILTER (
                      WHERE a.id IS NOT NULL
                        AND COALESCE(a.approval_status, 'PENDING') <> 'REJECTED'
                        AND a.status IN ('PRESENT', 'LATE')
                    )::int AS "workingDays",
                    COALESCE(SUM(a.total_minutes) FILTER (
                      WHERE COALESCE(a.approval_status, 'PENDING') <> 'REJECTED'
                    ), 0)::int AS "totalMinutes",
                    COALESCE(SUM(COALESCE(a.overtime_minutes, 0)) FILTER (
                      WHERE COALESCE(a.approval_status, 'PENDING') <> 'REJECTED'
                    ), 0)::int AS "overtimeMinutes",
                    COUNT(*) FILTER (
                      WHERE a.status = 'LATE'
                        AND COALESCE(a.approval_status, 'PENDING') <> 'REJECTED'
                    )::int AS "lateCount",
                    COUNT(*) FILTER (
                      WHERE a.status = 'PRESENT'
                        AND COALESCE(a.approval_status, 'PENDING') <> 'REJECTED'
                    )::int AS "presentCount",
                    COUNT(*) FILTER (
                      WHERE a.status = 'ABSENT'
                        AND COALESCE(a.approval_status, 'PENDING') <> 'REJECTED'
                    )::int AS "absentCount",
                    COUNT(*) FILTER (
                      WHERE a.status = 'LEAVE'
                        AND COALESCE(a.approval_status, 'PENDING') <> 'REJECTED'
                    )::int AS "leaveCount",
                    COUNT(*) FILTER (
                      WHERE a.id IS NOT NULL
                        AND COALESCE(a.approval_status, 'PENDING') = 'PENDING'
                    )::int AS "pendingCount",
                    COUNT(*) FILTER (
                      WHERE COALESCE(a.approval_status, 'PENDING') = 'APPROVED'
                    )::int AS "approvedCount",
                    COUNT(*) FILTER (
                      WHERE COALESCE(a.approval_status, 'PENDING') = 'REJECTED'
                    )::int AS "rejectedCount"
             FROM employees e
             LEFT JOIN attendance a
               ON a.employee_id::text = e.id::text
              AND ($3::date IS NULL OR a.check_in >= $3::date)
              AND ($4::date IS NULL OR a.check_in < ($4::date + INTERVAL '1 day'))
             WHERE e.branch_id = $1
               AND ($2::text IS NULL OR e.id::text = $2::text)
             GROUP BY e.id, e.code, e.full_name
             ORDER BY e.full_name ASC`,
            [scope.branchId, targetEmployeeId ?? null, fromDate, toDate],
          );

    const byEmployee: AttendanceEmployeeSummary[] = result.rows.map((row) => {
      const totalMinutes = Number(row.totalMinutes ?? 0);
      const overtimeMinutes = Number(row.overtimeMinutes ?? 0);
      return {
        employeeId: row.employeeId,
        employeeCode: row.employeeCode,
        employeeName: row.employeeName,
        workingDays: Number(row.workingDays ?? 0),
        totalMinutes,
        totalHours: toHours(totalMinutes),
        overtimeMinutes,
        overtimeHours: toHours(overtimeMinutes),
        lateCount: Number(row.lateCount ?? 0),
        presentCount: Number(row.presentCount ?? 0),
        absentCount: Number(row.absentCount ?? 0),
        leaveCount: Number(row.leaveCount ?? 0),
        pendingCount: Number(row.pendingCount ?? 0),
        approvedCount: Number(row.approvedCount ?? 0),
        rejectedCount: Number(row.rejectedCount ?? 0),
      };
    });

    const totals = byEmployee.reduce(
      (acc, item) => ({
        workingDays: acc.workingDays + item.workingDays,
        totalMinutes: acc.totalMinutes + item.totalMinutes,
        overtimeMinutes: acc.overtimeMinutes + item.overtimeMinutes,
        lateCount: acc.lateCount + item.lateCount,
        presentCount: acc.presentCount + item.presentCount,
        absentCount: acc.absentCount + item.absentCount,
        leaveCount: acc.leaveCount + item.leaveCount,
        pendingCount: acc.pendingCount + item.pendingCount,
        approvedCount: acc.approvedCount + item.approvedCount,
        rejectedCount: acc.rejectedCount + item.rejectedCount,
      }),
      {
        workingDays: 0,
        totalMinutes: 0,
        overtimeMinutes: 0,
        lateCount: 0,
        presentCount: 0,
        absentCount: 0,
        leaveCount: 0,
        pendingCount: 0,
        approvedCount: 0,
        rejectedCount: 0,
      },
    );

    const revResult = await this.database.query<{
      orderCount: number | string;
      totalRevenue: number | string;
    }>(
      `SELECT COUNT(*)::int AS "orderCount",
              COALESCE(SUM(total), 0)::float8 AS "totalRevenue"
       FROM orders
       WHERE branch_id = $1
         AND status = 'COMPLETED'
         AND ($2::date IS NULL OR (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= $2::date)
         AND ($3::date IS NULL OR (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date <= $3::date)`,
      [scope.branchId, fromDate, toDate],
    );

    return {
      branchId: scope.branchId,
      from: fromDate,
      to: toDate,
      branchRevenue: {
        orderCount: Number(revResult.rows[0]?.orderCount ?? 0),
        totalRevenue:
          Math.round(
            (Number(revResult.rows[0]?.totalRevenue ?? 0) + Number.EPSILON) *
              100,
          ) / 100,
      },
      summary: {
        employeeCount: byEmployee.length,
        ...totals,
        totalHours: toHours(totals.totalMinutes),
        overtimeHours: toHours(totals.overtimeMinutes),
      },
      byEmployee,
    };
  }

  private async getAttendanceById(
    id: string,
    tableName: string,
    scope: BranchScope,
  ): Promise<AttendanceRecord> {
    const query =
      tableName === 'employee_attendance'
        ? `SELECT a.id, a.employee_id AS "employeeId",
                  e.code AS "employeeCode",
                  e.full_name AS "employeeName",
                  a.work_date AS "workDate",
                  a.check_in AS "checkIn",
                  a.check_out AS "checkOut",
                  a.hours_worked AS "totalMinutes",
                  COALESCE(a.overtime_minutes, 0) AS "overtimeMinutes",
                  a.status,
                  COALESCE(a.approval_status, 'PENDING') AS "approvalStatus",
                  a.adjustment_reason AS reason,
                  a.note,
                  a.approved_by AS "approvedBy",
                  a.approved_at AS "approvedAt",
                  a.created_at AS "createdAt",
                  a.updated_at AS "updatedAt"
           FROM employee_attendance a
           JOIN employees e ON e.id::text = a.employee_id::text
           WHERE a.id = $1 AND e.branch_id = $2
           LIMIT 1`
        : `SELECT a.id, a.employee_id AS "employeeId",
                  e.code AS "employeeCode",
                  e.full_name AS "employeeName",
                  a.check_in AS "checkIn",
                  a.check_out AS "checkOut",
                  a.total_minutes AS "totalMinutes",
                  COALESCE(a.overtime_minutes, 0) AS "overtimeMinutes",
                  a.status,
                  COALESCE(a.approval_status, 'PENDING') AS "approvalStatus",
                  a.adjustment_reason AS reason,
                  a.note,
                  a.approved_by AS "approvedBy",
                  a.approved_at AS "approvedAt",
                  a.created_at AS "createdAt",
                  a.updated_at AS "updatedAt"
           FROM attendance a
           JOIN employees e ON e.id::text = a.employee_id::text
           WHERE a.id = $1 AND e.branch_id = $2
           LIMIT 1`;

    const result = await this.database.query<{ [key: string]: any }>(query, [
      id,
      scope.branchId,
    ]);
    if (!result.rowCount) {
      throw new NotFoundException(
        'Không tìm thấy bản ghi chấm công trong chi nhánh này',
      );
    }
    return this.mapAttendance(result.rows[0]);
  }

  private async ensureWorkflowColumns(tableName: string) {
    const check = await this.database.query<{ exists: boolean }>(
      'SELECT to_regclass($1) IS NOT NULL AS exists',
      [tableName],
    );
    if (!check.rows[0]?.exists) return;

    await this.database.query(
      `ALTER TABLE ${tableName}
         ADD COLUMN IF NOT EXISTS overtime_minutes INTEGER NOT NULL DEFAULT 0,
         ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'PENDING',
         ADD COLUMN IF NOT EXISTS adjustment_reason TEXT,
         ADD COLUMN IF NOT EXISTS approved_by TEXT,
         ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ`,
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

  private async resolveFilterEmployeeId(
    employeeId: string | undefined,
    scope: BranchScope,
    actor?: User,
  ): Promise<string | undefined> {
    const normalized = employeeId?.trim() || undefined;
    if (actor?.role === 'STAFF') {
      const own = await this.getEmployeeByUserId(actor.id, scope);
      if (normalized && normalized !== own.id) {
        throw new ForbiddenException(
          'Bạn chỉ có thể xem dữ liệu chấm công của chính mình',
        );
      }
      return own.id;
    }
    return normalized;
  }

  private async resolveTargetEmployee(
    employeeId: string | undefined,
    scope: BranchScope,
    actor?: User,
  ) {
    const normalized = employeeId?.trim() || undefined;
    if (actor?.role === 'STAFF') {
      const own = await this.getEmployeeByUserId(actor.id, scope);
      if (normalized && normalized !== own.id) {
        throw new ForbiddenException('Bạn chỉ có thể chấm công cho chính mình');
      }
      return own;
    }

    if (normalized) {
      return this.getEmployee(normalized, scope);
    }

    if (actor) {
      return this.getEmployeeByUserId(actor.id, scope);
    }

    throw new BadRequestException('employeeId là bắt buộc');
  }

  private async getEmployee(employeeId: string, scope: BranchScope) {
    const result = await this.database.query<{ id: string }>(
      'SELECT id FROM employees WHERE id = $1 AND branch_id = $2',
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

    if (!result.rowCount) {
      throw new ForbiddenException(
        'Tài khoản chưa được liên kết với hồ sơ nhân viên trong chi nhánh này',
      );
    }

    return result.rows[0];
  }

  private getStatus(date: Date): AttendanceStatus {
    // Compare against 08:30 Asia/Ho_Chi_Minh (UTC+7)
    const vnMillis = date.getTime() + 7 * 60 * 60 * 1000;
    const vnDate = new Date(vnMillis);
    const minutesOfDay = vnDate.getUTCHours() * 60 + vnDate.getUTCMinutes();
    return minutesOfDay > 8 * 60 + 30 ? 'LATE' : 'PRESENT';
  }

  private calculateMinutes(checkIn: Date, checkOut: Date) {
    const diffMs = checkOut.getTime() - checkIn.getTime();
    if (Number.isNaN(diffMs) || diffMs <= 0) {
      return 0;
    }
    return Math.round(diffMs / 60000);
  }

  private toStringValue(value: unknown, fallback = ''): string {
    if (typeof value === 'string') {
      return value;
    }

    if (
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value instanceof Date
    ) {
      return String(value);
    }

    return fallback;
  }

  private toIsoDate(value: unknown): string | null {
    if (value === null || value === undefined || value === '') {
      return null;
    }

    const dateValue =
      value instanceof Date
        ? value
        : typeof value === 'string' || typeof value === 'number'
          ? new Date(value)
          : null;

    if (!dateValue || Number.isNaN(dateValue.getTime())) {
      return null;
    }

    return dateValue.toISOString();
  }

  private mapAttendance(row: Record<string, unknown>): AttendanceRecord {
    const note = typeof row.note === 'string' ? row.note : null;
    const reason =
      typeof row.reason === 'string'
        ? row.reason
        : typeof row.adjustment_reason === 'string'
          ? row.adjustment_reason
          : null;
    const totalMinutes = Number(
      this.toStringValue(
        row.totalMinutes ?? row.total_minutes ?? row.hours_worked ?? 0,
        '0',
      ),
    );
    const overtimeMinutes = Number(
      this.toStringValue(row.overtimeMinutes ?? row.overtime_minutes ?? 0, '0'),
    );
    const employeeCode = row.employeeCode ?? row.employee_code;
    const employeeName = row.employeeName ?? row.employee_name;
    const approvedBy = row.approvedBy ?? row.approved_by;

    return {
      id: this.toStringValue(row.id),
      employeeId: this.toStringValue(row.employeeId ?? row.employee_id),
      ...(typeof employeeCode === 'string' && employeeCode
        ? { employeeCode }
        : {}),
      ...(typeof employeeName === 'string' && employeeName
        ? { employeeName }
        : {}),
      ...(row.workDate !== undefined
        ? { workDate: this.toStringValue(row.workDate) || null }
        : {}),
      checkIn: this.toIsoDate(row.checkIn ?? row.check_in),
      checkOut: this.toIsoDate(row.checkOut ?? row.check_out),
      totalMinutes,
      hoursWorked: toHours(totalMinutes),
      overtimeMinutes,
      overtimeHours: toHours(overtimeMinutes),
      status: this.toStringValue(
        row.status ?? 'PRESENT',
        'PRESENT',
      ) as AttendanceStatus,
      approvalStatus: this.toStringValue(
        row.approvalStatus ?? row.approval_status ?? 'PENDING',
        'PENDING',
      ) as AttendanceApprovalStatus,
      reason,
      note,
      approvedBy:
        typeof approvedBy === 'string' && approvedBy ? approvedBy : null,
      approvedAt: this.toIsoDate(row.approvedAt ?? row.approved_at),
      createdAt: this.toIsoDate(row.createdAt ?? row.created_at),
      updatedAt: this.toIsoDate(row.updatedAt ?? row.updated_at),
    };
  }
}

function toHours(minutes: number) {
  return Math.round((minutes / 60 + Number.EPSILON) * 100) / 100;
}

function formatVietnamDate(date: Date) {
  return new Date(date.getTime() + 7 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

function parseTimestamp(value: string, field: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException(`${field} không đúng định dạng ngày giờ`);
  }
  return parsed.toISOString();
}

function resolveDateWindow(
  month: string | undefined,
  from: string | undefined,
  to: string | undefined,
  defaultToCurrentMonth: boolean,
): { fromDate: string | null; toDate: string | null } {
  if (month !== undefined) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new BadRequestException('month phải có định dạng YYYY-MM');
    }
    const year = Number(month.slice(0, 4));
    const mon = Number(month.slice(5, 7));
    const lastDay = new Date(Date.UTC(year, mon, 0)).toISOString().slice(0, 10);
    return { fromDate: `${month}-01`, toDate: lastDay };
  }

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

  if (from || to) {
    return { fromDate: from ?? null, toDate: to ?? null };
  }

  if (!defaultToCurrentMonth) {
    return { fromDate: null, toDate: null };
  }

  const now = new Date();
  const currentMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const lastDay = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0),
  )
    .toISOString()
    .slice(0, 10);
  return { fromDate: `${currentMonth}-01`, toDate: lastDay };
}
