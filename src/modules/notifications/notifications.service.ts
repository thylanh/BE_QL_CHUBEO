import { Injectable } from '@nestjs/common';
import { BranchScope } from '../../shared/branch-context';
import { DatabaseService } from '../../shared/database.service';
import { User } from '../../shared/store.service';

export type NotificationType =
  'ORDER' | 'LOW_STOCK' | 'PAYROLL_PENDING' | 'ATTENDANCE_PENDING';

export type NotificationSeverity = 'info' | 'warning' | 'danger';

export interface NotificationItem {
  id: string;
  type: NotificationType;
  severity: NotificationSeverity;
  title: string;
  message: string;
  targetId: string;
  createdAt: string;
  data: Record<string, unknown>;
}

@Injectable()
export class NotificationsService {
  constructor(private readonly database: DatabaseService) {}

  async list(scope: BranchScope, actor: User, limit = 30) {
    const [orderNotifs, stockNotifs, payrollNotifs, attendanceNotifs] =
      await Promise.all([
        this.getOrderNotifications(scope.branchId),
        this.getLowStockNotifications(scope.branchId),
        this.getPayrollNotifications(scope.branchId, actor),
        this.getAttendanceNotifications(scope.branchId, actor),
      ]);

    const allItems = [
      ...orderNotifs,
      ...stockNotifs,
      ...payrollNotifs,
      ...attendanceNotifs,
    ].sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );

    const total = allItems.length;
    return {
      branchId: scope.branchId,
      unreadCount: total,
      counts: {
        total,
        orders: orderNotifs.length,
        lowStock: stockNotifs.length,
        payroll: payrollNotifs.length,
        attendance: attendanceNotifs.length,
      },
      items: allItems.slice(0, limit),
    };
  }

  private async getOrderNotifications(
    branchId: string,
  ): Promise<NotificationItem[]> {
    const result = await this.database.query<{
      id: string;
      code: string | null;
      tableName: string | null;
      orderType: string | null;
      status: string;
      total: number | string;
      createdAt: Date | string;
    }>(
      `SELECT id,
              COALESCE(code, 'HD-' || SPLIT_PART(id::text, '-', 4)) AS code,
              table_name AS "tableName",
              COALESCE(order_type, 'Tại quán') AS "orderType",
              status,
              total::float8 AS total,
              created_at AS "createdAt"
       FROM orders
       WHERE branch_id = $1
         AND status IN ('PENDING', 'CONFIRMED', 'PROCESSING')
       ORDER BY created_at DESC
       LIMIT 20`,
      [branchId],
    );

    const statusLabel: Record<string, string> = {
      PENDING: 'Chờ xác nhận',
      CONFIRMED: 'Đã xác nhận',
      PROCESSING: 'Đang chế biến',
    };

    return result.rows.map((row) => {
      const code = row.code ?? row.id.slice(0, 8);
      const total = Number(row.total ?? 0);
      const tableText = row.tableName ? ` • Bàn ${row.tableName}` : '';
      return {
        id: `order:${row.id}`,
        type: 'ORDER',
        severity: row.status === 'PENDING' ? 'info' : 'warning',
        title:
          row.status === 'PENDING'
            ? `Đơn hàng mới ${code}`
            : `Đơn ${code}: ${statusLabel[row.status] ?? row.status}`,
        message: `${row.orderType ?? 'Tại quán'}${tableText} • ${total.toLocaleString('vi-VN')}đ`,
        targetId: row.id,
        createdAt: new Date(row.createdAt).toISOString(),
        data: {
          orderId: row.id,
          code,
          status: row.status,
          table: row.tableName ?? '',
          orderType: row.orderType ?? 'Tại quán',
          total,
        },
      };
    });
  }

  private async getLowStockNotifications(
    branchId: string,
  ): Promise<NotificationItem[]> {
    const result = await this.database.query<{
      id: string;
      name: string;
      unit: string;
      quantity: number | string;
      minQuantity: number | string;
      updatedAt: Date | string;
    }>(
      `SELECT id, name,
              COALESCE(NULLIF(TRIM(purchase_unit), ''), unit) AS unit,
              quantity::float8 AS quantity,
              min_quantity::float8 AS "minQuantity",
              updated_at AS "updatedAt"
       FROM inventory
       WHERE branch_id = $1
         AND (quantity <= min_quantity OR quantity <= 0)
       ORDER BY quantity ASC, updated_at DESC
       LIMIT 20`,
      [branchId],
    );

    return result.rows.map((row) => {
      const quantity = Number(row.quantity ?? 0);
      const minQuantity = Number(row.minQuantity ?? 0);
      const isOut = quantity <= 0;
      return {
        id: `inventory:${row.id}`,
        type: 'LOW_STOCK',
        severity: isOut ? 'danger' : 'warning',
        title: isOut ? `Hết hàng: ${row.name}` : `Sắp hết hàng: ${row.name}`,
        message: `Còn ${quantity} ${row.unit} (ngưỡng tối thiểu ${minQuantity} ${row.unit})`,
        targetId: row.id,
        createdAt: new Date(row.updatedAt).toISOString(),
        data: {
          inventoryItemId: row.id,
          name: row.name,
          unit: row.unit,
          quantity,
          minQuantity,
        },
      };
    });
  }

  private async getPayrollNotifications(
    branchId: string,
    actor: User,
  ): Promise<NotificationItem[]> {
    const tableName = await this.resolveTableName(
      'payroll',
      'employee_payrolls',
    );
    if (!tableName) return [];

    const isStaff = actor.role === 'STAFF';
    const result =
      tableName === 'employee_payrolls'
        ? await this.database.query<{
            id: string;
            employeeId: string;
            employeeName: string;
            month: string;
            netSalary: number | string;
            createdAt: Date | string;
          }>(
            `SELECT p.id, p.employee_id::text AS "employeeId",
                    e.full_name AS "employeeName",
                    TO_CHAR(p.period_end, 'YYYY-MM') AS month,
                    p.total_salary::float8 AS "netSalary",
                    p.created_at AS "createdAt"
             FROM employee_payrolls p
             JOIN employees e ON e.id::text = p.employee_id::text
             WHERE e.branch_id = $1
               AND p.status = 'DRAFT'
               AND ($2::boolean = FALSE OR e.user_id::text = $3::text)
             ORDER BY p.created_at DESC
             LIMIT 20`,
            [branchId, isStaff, actor.id],
          )
        : await this.database.query<{
            id: string;
            employeeId: string;
            employeeName: string;
            month: string;
            netSalary: number | string;
            createdAt: Date | string;
          }>(
            `SELECT p.id, p.employee_id::text AS "employeeId",
                    e.full_name AS "employeeName",
                    p.month::text AS month,
                    p.net_salary::float8 AS "netSalary",
                    p.created_at AS "createdAt"
             FROM payroll p
             JOIN employees e ON e.id::text = p.employee_id::text
             WHERE e.branch_id = $1
               AND p.status = 'DRAFT'
               AND ($2::boolean = FALSE OR e.user_id::text = $3::text)
             ORDER BY p.created_at DESC
             LIMIT 20`,
            [branchId, isStaff, actor.id],
          );

    return result.rows.map((row) => {
      const netSalary = Number(row.netSalary ?? 0);
      return {
        id: `payroll:${row.id}`,
        type: 'PAYROLL_PENDING',
        severity: 'warning',
        title: isStaff
          ? `Bảng lương tháng ${row.month} chờ bạn xác nhận`
          : `Bảng lương chờ xác nhận: ${row.employeeName}`,
        message: `Tháng ${row.month} • Thực nhận ${netSalary.toLocaleString('vi-VN')}đ`,
        targetId: row.id,
        createdAt: new Date(row.createdAt).toISOString(),
        data: {
          payrollId: row.id,
          employeeId: row.employeeId,
          employeeName: row.employeeName,
          month: row.month,
          netSalary,
          status: 'DRAFT',
        },
      };
    });
  }

  private async getAttendanceNotifications(
    branchId: string,
    actor: User,
  ): Promise<NotificationItem[]> {
    if (actor.role === 'STAFF') return [];

    const tableName = await this.resolveTableName(
      'attendance',
      'employee_attendance',
    );
    if (!tableName) return [];

    const colCheck = await this.database.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = $1
           AND column_name = 'approval_status'
       ) AS exists`,
      [tableName],
    );
    if (!colCheck.rows[0]?.exists) return [];

    const result =
      tableName === 'employee_attendance'
        ? await this.database.query<{
            id: string;
            employeeId: string;
            employeeName: string;
            totalMinutes: number | string;
            checkOut: Date | string;
          }>(
            `SELECT a.id, a.employee_id::text AS "employeeId",
                    e.full_name AS "employeeName",
                    a.hours_worked AS "totalMinutes",
                    a.check_out AS "checkOut"
             FROM employee_attendance a
             JOIN employees e ON e.id::text = a.employee_id::text
             WHERE e.branch_id = $1
               AND a.check_out IS NOT NULL
               AND COALESCE(a.approval_status, 'PENDING') = 'PENDING'
             ORDER BY a.check_out DESC
             LIMIT 20`,
            [branchId],
          )
        : await this.database.query<{
            id: string;
            employeeId: string;
            employeeName: string;
            totalMinutes: number | string;
            checkOut: Date | string;
          }>(
            `SELECT a.id, a.employee_id::text AS "employeeId",
                    e.full_name AS "employeeName",
                    a.total_minutes AS "totalMinutes",
                    a.check_out AS "checkOut"
             FROM attendance a
             JOIN employees e ON e.id::text = a.employee_id::text
             WHERE e.branch_id = $1
               AND a.check_out IS NOT NULL
               AND COALESCE(a.approval_status, 'PENDING') = 'PENDING'
             ORDER BY a.check_out DESC
             LIMIT 20`,
            [branchId],
          );

    return result.rows.map((row) => {
      const totalMinutes = Number(row.totalMinutes ?? 0);
      return {
        id: `attendance:${row.id}`,
        type: 'ATTENDANCE_PENDING',
        severity: 'info',
        title: `Chấm công chờ duyệt: ${row.employeeName}`,
        message: `Đã check-out • ${totalMinutes} phút (${(totalMinutes / 60).toFixed(2)} giờ)`,
        targetId: row.id,
        createdAt: new Date(row.checkOut).toISOString(),
        data: {
          attendanceId: row.id,
          employeeId: row.employeeId,
          employeeName: row.employeeName,
          totalMinutes,
        },
      };
    });
  }

  private async resolveTableName(primary: string, fallback: string) {
    const primaryCheck = await this.database.query<{ exists: boolean }>(
      'SELECT to_regclass($1) IS NOT NULL AS exists',
      [primary],
    );
    if (primaryCheck.rows[0]?.exists) return primary;

    const fallbackCheck = await this.database.query<{ exists: boolean }>(
      'SELECT to_regclass($1) IS NOT NULL AS exists',
      [fallback],
    );
    if (fallbackCheck.rows[0]?.exists) return fallback;

    return null;
  }
}
