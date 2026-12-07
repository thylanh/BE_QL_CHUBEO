import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { BranchScope } from '../../shared/branch-context';
import { DatabaseService } from '../../shared/database.service';
import { OrdersStoreService } from '../orders/orders.service';

export type ReportOverviewPeriod = 'month' | 'quarter' | 'year';
export type ReportIndicatorKind = 'EXPENSE' | 'INCOME' | 'INFO';
export type SystemMetricKey =
  | 'REVENUE'
  | 'COGS'
  | 'GROSS_PROFIT'
  | 'PAYROLL'
  | 'CASHBOOK_EXPENSE'
  | 'NET_PROFIT'
  | 'DAILY_MEAL_TARGET'
  | 'DAILY_REVENUE_TARGET';

const SYSTEM_METRIC_KEYS: readonly SystemMetricKey[] = [
  'REVENUE',
  'COGS',
  'GROSS_PROFIT',
  'PAYROLL',
  'CASHBOOK_EXPENSE',
  'NET_PROFIT',
  'DAILY_MEAL_TARGET',
  'DAILY_REVENUE_TARGET',
];

export interface ReportBranchInfo {
  id: string;
  code: string;
  name: string;
  address: string;
  phone: string;
}

export interface OverviewBucketItem {
  key: string;
  label: string;
  revenue: number;
  orderRevenue: number;
  cashbookIncome: number;
  expense: number;
  inventoryCost: number;
  cashbookExpense: number;
  profit: number;
  orderCount: number;
}

export interface CustomReportIndicator {
  id: string;
  branchId: string;
  month: string;
  name: string;
  kind: ReportIndicatorKind;
  actual: number;
  target: number | null;
  completionPercent: number | null;
  difference: number | null;
  note: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface FinancialSummaryRow {
  id: string;
  key: string;
  name: string;
  kind: 'INCOME' | 'EXPENSE' | 'PROFIT' | 'INFO';
  isSystem: boolean;
  supportsTarget: boolean;
  actual: number;
  target: number | null;
  completionPercent: number | null;
  difference: number | null;
  note: string | null;
}

export interface CreateIndicatorInput {
  name: string;
  kind?: ReportIndicatorKind;
  month?: string;
  actual?: number;
  target?: number | null;
  note?: string | null;
  sortOrder?: number;
}

export interface UpdateIndicatorInput {
  name?: string;
  kind?: ReportIndicatorKind;
  actual?: number;
  target?: number | null;
  note?: string | null;
  sortOrder?: number;
}

interface BucketConfig {
  mode: 'day' | 'month' | 'quarter';
  periodLabel: ReportOverviewPeriod | 'custom';
  fromDate: string;
  toDate: string;
  buckets: Array<{ key: string; label: string }>;
}

interface IndicatorDbRow {
  id: string;
  branchId: string;
  month: string;
  name: string;
  kind: ReportIndicatorKind;
  actual: number | string;
  target: number | string | null;
  note: string | null;
  sortOrder: number | string;
  createdAt: Date | string;
  updatedAt: Date | string;
}

@Injectable()
export class ReportsStoreService implements OnModuleInit {
  private readonly logger = new Logger(ReportsStoreService.name);

  constructor(
    private readonly ordersStore: OrdersStoreService,
    private readonly database: DatabaseService,
  ) {}

  async onModuleInit() {
    try {
      await this.ensureReportTables();
    } catch (error) {
      this.logger.warn(
        `Không thể khởi tạo bảng chỉ tiêu báo cáo: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  revenue(
    from: string | undefined,
    to: string | undefined,
    scope: BranchScope,
  ) {
    validateDateRange(from, to);
    return this.ordersStore.revenue(from, to, scope);
  }

  bestSelling(
    from: string | undefined,
    to: string | undefined,
    scope: BranchScope,
    limit = 5,
  ) {
    validateDateRange(from, to);
    return this.ordersStore.bestSelling(from, to, scope, limit);
  }

  async topDishes(
    input: { from?: string; to?: string; limit?: number },
    scope: BranchScope,
  ) {
    const limit = validateLimit(input.limit ?? 5);
    validateDateRange(input.from, input.to);

    const [branch, items] = await Promise.all([
      this.getBranchInfo(scope.branchId),
      this.ordersStore.bestSelling(input.from, input.to, scope, limit),
    ]);

    const totalSold = items.reduce((sum, item) => sum + item.quantitySold, 0);
    const totalRevenue = items.reduce((sum, item) => sum + item.revenue, 0);

    return {
      branchId: scope.branchId,
      branch,
      from: input.from ?? null,
      to: input.to ?? null,
      totalSold,
      totalRevenue: roundMoney(totalRevenue),
      items,
    };
  }

  async monthlySales(yearInput: number | undefined, scope: BranchScope) {
    const year = validateYear(yearInput ?? currentVietnamDate().year);
    const fromDate = `${year}-01-01`;
    const toDate = `${year}-12-31`;

    const [branch, rows] = await Promise.all([
      this.getBranchInfo(scope.branchId),
      this.database.query<{
        month: number | string;
        revenue: number | string;
        orderCount: number | string;
      }>(
        `SELECT EXTRACT(MONTH FROM (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh'))::int AS month,
                COALESCE(SUM(total), 0)::float8 AS revenue,
                COUNT(*)::int AS "orderCount"
         FROM orders
         WHERE branch_id = $1
           AND status = 'COMPLETED'
           AND (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= $2::date
           AND (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date <= $3::date
         GROUP BY 1
         ORDER BY 1 ASC`,
        [scope.branchId, fromDate, toDate],
      ),
    ]);

    const byMonth = new Map<number, { revenue: number; orderCount: number }>();
    for (const row of rows.rows) {
      byMonth.set(Number(row.month), {
        revenue: roundMoney(Number(row.revenue ?? 0)),
        orderCount: Number(row.orderCount ?? 0),
      });
    }

    const items = Array.from({ length: 12 }, (_, index) => {
      const month = index + 1;
      const stats = byMonth.get(month) ?? { revenue: 0, orderCount: 0 };
      return {
        month,
        label: `Thg ${month}`,
        revenue: stats.revenue,
        orderCount: stats.orderCount,
      };
    });

    return {
      branchId: scope.branchId,
      branch,
      year,
      totalRevenue: roundMoney(
        items.reduce((sum, item) => sum + item.revenue, 0),
      ),
      totalOrders: items.reduce((sum, item) => sum + item.orderCount, 0),
      categories: items.map((item) => item.label),
      data: items.map((item) => item.revenue),
      items,
    };
  }

  async overview(
    input: {
      period?: ReportOverviewPeriod;
      year?: number;
      month?: string;
      quarter?: number;
      from?: string;
      to?: string;
    },
    scope: BranchScope,
  ) {
    const config = buildOverviewBuckets(input);
    const bucketFormat =
      config.mode === 'day'
        ? 'YYYY-MM-DD'
        : config.mode === 'month'
          ? 'YYYY-MM'
          : 'YYYY-"Q"Q';

    const [branch, orderRows, cashbookRows, inventoryRows] = await Promise.all([
      this.getBranchInfo(scope.branchId),
      this.database.query<{
        bucket: string;
        orderRevenue: number | string;
        orderCount: number | string;
      }>(
        `SELECT TO_CHAR(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', $4) AS bucket,
                COALESCE(SUM(total), 0)::float8 AS "orderRevenue",
                COUNT(*)::int AS "orderCount"
         FROM orders
         WHERE branch_id = $1
           AND status = 'COMPLETED'
           AND (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= $2::date
           AND (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date <= $3::date
         GROUP BY 1`,
        [scope.branchId, config.fromDate, config.toDate, bucketFormat],
      ),
      this.database.query<{
        bucket: string;
        cashbookIncome: number | string;
        cashbookExpense: number | string;
      }>(
        `SELECT TO_CHAR(occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', $4) AS bucket,
                COALESCE(SUM(amount) FILTER (WHERE type = 'INCOME'), 0)::float8 AS "cashbookIncome",
                COALESCE(SUM(amount) FILTER (WHERE type = 'EXPENSE'), 0)::float8 AS "cashbookExpense"
         FROM shop_cashbook_entries
         WHERE branch_id = $1
           AND (occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= $2::date
           AND (occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date <= $3::date
         GROUP BY 1`,
        [scope.branchId, config.fromDate, config.toDate, bucketFormat],
      ),
      this.database.query<{
        bucket: string;
        inventoryCost: number | string;
      }>(
        `SELECT TO_CHAR(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', $4) AS bucket,
                COALESCE(SUM(total_cost), 0)::float8 AS "inventoryCost"
         FROM inventory_transactions
         WHERE branch_id = $1
           AND type = 'IN'
           AND (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= $2::date
           AND (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date <= $3::date
         GROUP BY 1`,
        [scope.branchId, config.fromDate, config.toDate, bucketFormat],
      ),
    ]);

    const orderMap = new Map(
      orderRows.rows.map((row) => [
        row.bucket,
        {
          orderRevenue: roundMoney(Number(row.orderRevenue ?? 0)),
          orderCount: Number(row.orderCount ?? 0),
        },
      ]),
    );
    const cashbookMap = new Map(
      cashbookRows.rows.map((row) => [
        row.bucket,
        {
          cashbookIncome: roundMoney(Number(row.cashbookIncome ?? 0)),
          cashbookExpense: roundMoney(Number(row.cashbookExpense ?? 0)),
        },
      ]),
    );
    const inventoryMap = new Map(
      inventoryRows.rows.map((row) => [
        row.bucket,
        roundMoney(Number(row.inventoryCost ?? 0)),
      ]),
    );

    const items: OverviewBucketItem[] = config.buckets.map((bucket) => {
      const ord = orderMap.get(bucket.key) ?? {
        orderRevenue: 0,
        orderCount: 0,
      };
      const cb = cashbookMap.get(bucket.key) ?? {
        cashbookIncome: 0,
        cashbookExpense: 0,
      };
      const inventoryCost = inventoryMap.get(bucket.key) ?? 0;
      const revenue = roundMoney(ord.orderRevenue + cb.cashbookIncome);
      const expense = roundMoney(inventoryCost + cb.cashbookExpense);
      return {
        key: bucket.key,
        label: bucket.label,
        revenue,
        orderRevenue: ord.orderRevenue,
        cashbookIncome: cb.cashbookIncome,
        expense,
        inventoryCost,
        cashbookExpense: cb.cashbookExpense,
        profit: roundMoney(revenue - expense),
        orderCount: ord.orderCount,
      };
    });

    const summary = items.reduce(
      (acc, item) => ({
        totalRevenue: roundMoney(acc.totalRevenue + item.revenue),
        orderRevenue: roundMoney(acc.orderRevenue + item.orderRevenue),
        cashbookIncome: roundMoney(acc.cashbookIncome + item.cashbookIncome),
        totalExpense: roundMoney(acc.totalExpense + item.expense),
        inventoryCost: roundMoney(acc.inventoryCost + item.inventoryCost),
        cashbookExpense: roundMoney(acc.cashbookExpense + item.cashbookExpense),
        totalProfit: roundMoney(acc.totalProfit + item.profit),
        orderCount: acc.orderCount + item.orderCount,
      }),
      {
        totalRevenue: 0,
        orderRevenue: 0,
        cashbookIncome: 0,
        totalExpense: 0,
        inventoryCost: 0,
        cashbookExpense: 0,
        totalProfit: 0,
        orderCount: 0,
      },
    );

    return {
      branchId: scope.branchId,
      branch,
      period: config.periodLabel,
      from: config.fromDate,
      to: config.toDate,
      summary,
      categories: items.map((item) => item.label),
      series: [
        {
          name: 'Doanh thu',
          key: 'revenue',
          data: items.map((item) => item.revenue),
        },
        {
          name: 'Chi phí',
          key: 'expense',
          data: items.map((item) => item.expense),
        },
      ],
      items,
    };
  }

  async dashboard(
    input: {
      period?: ReportOverviewPeriod;
      year?: number;
      month?: string;
      quarter?: number;
      from?: string;
      to?: string;
      limit?: number;
    },
    scope: BranchScope,
  ) {
    await this.ensureReportTables();
    const now = currentVietnamDate();
    const targetMonth = input.month
      ? resolveYearMonth(input.month, input.year ?? now.year, now.month)
      : { targetYear: now.year, targetMonth: now.month };
    const monthKey = `${targetMonth.targetYear}-${String(targetMonth.targetMonth).padStart(2, '0')}`;

    const [overview, bestSelling, monthlySales, targetsMap, todayMetrics] =
      await Promise.all([
        this.overview(input, scope),
        this.topDishes(
          { from: input.from, to: input.to, limit: input.limit },
          scope,
        ),
        this.monthlySales(input.year, scope),
        this.getSystemTargets(scope.branchId, monthKey),
        this.getTodayDailyMetrics(scope.branchId, now.isoDate),
      ]);

    const targets = Object.fromEntries(targetsMap);
    const dailyMealTarget = targetsMap.get('DAILY_MEAL_TARGET') ?? null;
    const dailyRevenueTarget = targetsMap.get('DAILY_REVENUE_TARGET') ?? null;

    return {
      branchId: scope.branchId,
      branch: overview.branch,
      month: monthKey,
      targets,
      dailyTargets: {
        date: now.isoDate,
        dailyMealTarget,
        dailyRevenueTarget,
        todayMealCount: todayMetrics.mealCount,
        todayRevenue: todayMetrics.revenue,
        todayOrderCount: todayMetrics.orderCount,
        mealCompletionPercent:
          dailyMealTarget && dailyMealTarget > 0
            ? roundMoney((todayMetrics.mealCount / dailyMealTarget) * 100)
            : null,
        revenueCompletionPercent:
          dailyRevenueTarget && dailyRevenueTarget > 0
            ? roundMoney((todayMetrics.revenue / dailyRevenueTarget) * 100)
            : null,
      },
      overview,
      bestSelling,
      monthlySales,
    };
  }

  async getTargets(month: string | undefined, scope: BranchScope) {
    await this.ensureReportTables();
    const targetMonth = normalizeMonth(month ?? currentVietnamDate().monthKey);
    const saved = await this.getSystemTargets(scope.branchId, targetMonth);
    return {
      branchId: scope.branchId,
      month: targetMonth,
      targets: Object.fromEntries(saved),
    };
  }

  private async getTodayDailyMetrics(branchId: string, todayIso: string) {
    const [mealResult, revResult] = await Promise.all([
      this.database.query<{ mealCount: number | string }>(
        `SELECT COALESCE(SUM(oi.quantity), 0)::int AS "mealCount"
         FROM orders o
         JOIN order_items oi ON oi.order_id = o.id
         WHERE o.branch_id = $1
           AND o.status = 'COMPLETED'
           AND (o.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = $2::date`,
        [branchId, todayIso],
      ),
      this.database.query<{
        orderCount: number | string;
        revenue: number | string;
      }>(
        `SELECT COUNT(*)::int AS "orderCount",
                COALESCE(SUM(total), 0)::float8 AS revenue
         FROM orders
         WHERE branch_id = $1
           AND status = 'COMPLETED'
           AND (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = $2::date`,
        [branchId, todayIso],
      ),
    ]);
    return {
      orderCount: Number(revResult.rows[0]?.orderCount ?? 0),
      revenue: roundMoney(Number(revResult.rows[0]?.revenue ?? 0)),
      mealCount: Number(mealResult.rows[0]?.mealCount ?? 0),
    };
  }

  async financialSummary(
    input: { month?: string; from?: string; to?: string },
    scope: BranchScope,
  ) {
    await this.ensureReportTables();
    const { monthKey, fromDate, toDate } = resolveSummaryWindow(
      input.month,
      input.from,
      input.to,
    );
    const months = enumerateMonths(fromDate.slice(0, 7), toDate.slice(0, 7));

    const [
      branch,
      orderMetrics,
      cashbookMetrics,
      payrollTotal,
      inventoryValue,
      customIndicators,
      systemTargets,
    ] = await Promise.all([
      this.getBranchInfo(scope.branchId),
      this.getOrderAndCogsMetrics(scope.branchId, fromDate, toDate),
      this.getCashbookMetrics(scope.branchId, fromDate, toDate),
      this.getPayrollMetrics(scope.branchId, fromDate, toDate, months),
      this.getInventoryValue(scope.branchId),
      this.listCustomIndicatorsByMonths(scope.branchId, months),
      this.getSystemTargets(scope.branchId, monthKey),
    ]);

    const revenue = orderMetrics.revenue;
    const cogs = orderMetrics.cogs;
    const grossProfit = roundMoney(revenue - cogs);
    const cashbookIncome = cashbookMetrics.income;
    const cashbookExpense = cashbookMetrics.expense;

    const customIncome = roundMoney(
      customIndicators
        .filter((item) => item.kind === 'INCOME')
        .reduce((sum, item) => sum + item.actual, 0),
    );
    const customExpense = roundMoney(
      customIndicators
        .filter((item) => item.kind === 'EXPENSE')
        .reduce((sum, item) => sum + item.actual, 0),
    );

    const netProfit = roundMoney(
      grossProfit +
        cashbookIncome +
        customIncome -
        payrollTotal -
        cashbookExpense -
        customExpense,
    );

    const customRows: FinancialSummaryRow[] = customIndicators.map((item) => ({
      id: item.id,
      key: item.id,
      name: item.name,
      kind: item.kind,
      isSystem: false,
      supportsTarget: true,
      actual: item.actual,
      target: item.target,
      completionPercent: item.completionPercent,
      difference: item.difference,
      note: item.note,
    }));

    const rows: FinancialSummaryRow[] = [
      buildSystemRow(
        'REVENUE',
        'Doanh thu',
        'INCOME',
        revenue,
        systemTargets.get('REVENUE') ?? null,
        true,
      ),
      buildSystemRow(
        'COGS',
        'Giá vốn',
        'EXPENSE',
        cogs,
        systemTargets.get('COGS') ?? null,
        true,
      ),
      buildSystemRow(
        'GROSS_PROFIT',
        'Lãi gộp',
        'PROFIT',
        grossProfit,
        systemTargets.get('GROSS_PROFIT') ?? null,
        true,
      ),
      buildSystemRow(
        'PAYROLL',
        'Lương nhân viên',
        'EXPENSE',
        payrollTotal,
        systemTargets.get('PAYROLL') ?? null,
        true,
      ),
      buildSystemRow(
        'CASHBOOK_EXPENSE',
        'Tổng chi phí sổ thu chi',
        'EXPENSE',
        cashbookExpense,
        systemTargets.get('CASHBOOK_EXPENSE') ?? null,
        true,
      ),
      ...customRows,
      buildSystemRow(
        'NET_PROFIT',
        'Lợi nhuận',
        'PROFIT',
        netProfit,
        systemTargets.get('NET_PROFIT') ?? null,
        true,
        'Thu khác trong sổ và các chỉ tiêu thêm được tính vào lợi nhuận.',
      ),
      buildSystemRow(
        'INVENTORY',
        'Tồn kho',
        'INFO',
        inventoryValue,
        null,
        false,
      ),
    ];

    return {
      branchId: scope.branchId,
      branch,
      month: monthKey,
      from: fromDate,
      to: toDate,
      summary: {
        revenue,
        cogs,
        grossProfit,
        payroll: payrollTotal,
        cashbookIncome,
        cashbookExpense,
        customIncome,
        customExpense,
        netProfit,
        inventoryValue,
      },
      rows,
      customIndicators,
    };
  }

  async listIndicators(month: string | undefined, scope: BranchScope) {
    await this.ensureReportTables();
    const targetMonth = normalizeMonth(month ?? currentVietnamDate().monthKey);
    const [customIndicators, systemTargets] = await Promise.all([
      this.listCustomIndicatorsByMonths(scope.branchId, [targetMonth]),
      this.getSystemTargets(scope.branchId, targetMonth),
    ]);

    return {
      branchId: scope.branchId,
      month: targetMonth,
      targets: Object.fromEntries(systemTargets),
      indicators: customIndicators,
    };
  }

  async createIndicator(
    input: CreateIndicatorInput,
    userId: string,
    scope: BranchScope,
  ): Promise<CustomReportIndicator> {
    await this.ensureReportTables();
    const name = input.name?.trim();
    if (!name) {
      throw new BadRequestException('Tên chỉ tiêu là bắt buộc');
    }

    const kind = input.kind ?? 'EXPENSE';
    if (!['EXPENSE', 'INCOME', 'INFO'].includes(kind)) {
      throw new BadRequestException('kind phải là EXPENSE, INCOME hoặc INFO');
    }

    const month = normalizeMonth(input.month ?? currentVietnamDate().monthKey);
    const actual = validateNonNegativeNumber(input.actual ?? 0, 'actual');
    const target =
      input.target === undefined || input.target === null
        ? null
        : validateNonNegativeNumber(input.target, 'target');
    const sortOrder = validateSortOrder(input.sortOrder ?? 0);
    const note = input.note?.trim() || null;

    const id = randomUUID();
    try {
      const result = await this.database.query<IndicatorDbRow>(
        `INSERT INTO report_indicators (
           id, branch_id, month, name, kind, actual, target, note, sort_order, created_by, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW(), NOW())
         RETURNING id, branch_id AS "branchId", month, name, kind,
                   actual::float8 AS actual, target::float8 AS target,
                   note, sort_order AS "sortOrder",
                   created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          id,
          scope.branchId,
          month,
          name,
          kind,
          actual,
          target,
          note,
          sortOrder,
          userId,
        ],
      );
      return mapIndicatorRow(result.rows[0]);
    } catch (error) {
      if (isPostgresUniqueError(error)) {
        throw new ConflictException(
          `Chỉ tiêu "${name}" đã tồn tại trong tháng ${month} của chi nhánh này`,
        );
      }
      throw error;
    }
  }

  async updateIndicator(
    id: string,
    input: UpdateIndicatorInput,
    scope: BranchScope,
  ): Promise<CustomReportIndicator> {
    await this.ensureReportTables();
    const existing = await this.database.query<IndicatorDbRow>(
      `SELECT id, branch_id AS "branchId", month, name, kind,
              actual::float8 AS actual, target::float8 AS target,
              note, sort_order AS "sortOrder",
              created_at AS "createdAt", updated_at AS "updatedAt"
       FROM report_indicators
       WHERE id = $1 AND branch_id = $2
       LIMIT 1`,
      [id, scope.branchId],
    );
    const current = existing.rows[0];
    if (!current) {
      throw new NotFoundException(
        'Không tìm thấy chỉ tiêu trong chi nhánh này',
      );
    }

    const name = input.name === undefined ? current.name : input.name.trim();
    if (!name) {
      throw new BadRequestException('Tên chỉ tiêu không được để trống');
    }

    const kind = input.kind ?? current.kind;
    if (!['EXPENSE', 'INCOME', 'INFO'].includes(kind)) {
      throw new BadRequestException('kind phải là EXPENSE, INCOME hoặc INFO');
    }

    const actual =
      input.actual === undefined
        ? Number(current.actual)
        : validateNonNegativeNumber(input.actual, 'actual');
    const target =
      input.target === undefined
        ? current.target === null
          ? null
          : Number(current.target)
        : input.target === null
          ? null
          : validateNonNegativeNumber(input.target, 'target');
    const note =
      input.note === undefined ? current.note : input.note?.trim() || null;
    const sortOrder =
      input.sortOrder === undefined
        ? Number(current.sortOrder ?? 0)
        : validateSortOrder(input.sortOrder);

    try {
      const result = await this.database.query<IndicatorDbRow>(
        `UPDATE report_indicators
         SET name = $3,
             kind = $4,
             actual = $5,
             target = $6,
             note = $7,
             sort_order = $8,
             updated_at = NOW()
         WHERE id = $1 AND branch_id = $2
         RETURNING id, branch_id AS "branchId", month, name, kind,
                   actual::float8 AS actual, target::float8 AS target,
                   note, sort_order AS "sortOrder",
                   created_at AS "createdAt", updated_at AS "updatedAt"`,
        [id, scope.branchId, name, kind, actual, target, note, sortOrder],
      );
      return mapIndicatorRow(result.rows[0]);
    } catch (error) {
      if (isPostgresUniqueError(error)) {
        throw new ConflictException(
          `Chỉ tiêu "${name}" đã tồn tại trong tháng ${current.month} của chi nhánh này`,
        );
      }
      throw error;
    }
  }

  async deleteIndicator(id: string, scope: BranchScope) {
    await this.ensureReportTables();
    const result = await this.database.query<{ id: string }>(
      'DELETE FROM report_indicators WHERE id = $1 AND branch_id = $2 RETURNING id',
      [id, scope.branchId],
    );
    if (!result.rowCount) {
      throw new NotFoundException(
        'Không tìm thấy chỉ tiêu trong chi nhánh này',
      );
    }
    return { id, message: 'Đã xóa chỉ tiêu' };
  }

  async saveTargets(
    input: {
      month?: string;
      targets?: Record<string, number | null>;
      items?: Array<{ key: string; target: number | null }>;
    },
    scope: BranchScope,
  ) {
    await this.ensureReportTables();
    const month = normalizeMonth(input.month ?? currentVietnamDate().monthKey);
    const entries: Array<{ key: SystemMetricKey; target: number | null }> = [];

    if (input.targets) {
      for (const [key, target] of Object.entries(input.targets)) {
        if (!SYSTEM_METRIC_KEYS.includes(key as SystemMetricKey)) {
          throw new BadRequestException(
            `key "${key}" không hợp lệ (chấp nhận: ${SYSTEM_METRIC_KEYS.join(', ')})`,
          );
        }
        entries.push({
          key: key as SystemMetricKey,
          target:
            target === null
              ? null
              : validateNonNegativeNumber(target, `targets.${key}`),
        });
      }
    }

    if (input.items) {
      for (const item of input.items) {
        if (!SYSTEM_METRIC_KEYS.includes(item.key as SystemMetricKey)) {
          throw new BadRequestException(
            `key "${item.key}" không hợp lệ (chấp nhận: ${SYSTEM_METRIC_KEYS.join(', ')})`,
          );
        }
        entries.push({
          key: item.key as SystemMetricKey,
          target:
            item.target === null
              ? null
              : validateNonNegativeNumber(item.target, `items.${item.key}`),
        });
      }
    }

    await this.database.transaction(async (client) => {
      for (const entry of entries) {
        if (entry.target === null) {
          await client.query(
            'DELETE FROM report_system_targets WHERE branch_id = $1 AND month = $2 AND metric_key = $3',
            [scope.branchId, month, entry.key],
          );
        } else {
          await client.query(
            `INSERT INTO report_system_targets (branch_id, month, metric_key, target, updated_at)
             VALUES ($1, $2, $3, $4, NOW())
             ON CONFLICT (branch_id, month, metric_key)
             DO UPDATE SET target = EXCLUDED.target, updated_at = NOW()`,
            [scope.branchId, month, entry.key, entry.target],
          );
        }
      }
    });

    const saved = await this.getSystemTargets(scope.branchId, month);
    return {
      branchId: scope.branchId,
      month,
      targets: Object.fromEntries(saved),
    };
  }

  private async ensureReportTables() {
    await this.database.query(`
      CREATE TABLE IF NOT EXISTS report_indicators (
        id TEXT PRIMARY KEY,
        branch_id TEXT NOT NULL,
        month TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'EXPENSE' CHECK (kind IN ('EXPENSE', 'INCOME', 'INFO')),
        actual NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (actual >= 0),
        target NUMERIC(14, 2) CHECK (target IS NULL OR target >= 0),
        note TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await this.database.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS report_indicators_branch_month_name_unique
        ON report_indicators (branch_id, month, LOWER(name))
    `);
    await this.database.query(`
      CREATE TABLE IF NOT EXISTS report_system_targets (
        branch_id TEXT NOT NULL,
        month TEXT NOT NULL,
        metric_key TEXT NOT NULL,
        target NUMERIC(14, 2) NOT NULL CHECK (target >= 0),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (branch_id, month, metric_key)
      )
    `);
  }

  private async getOrderAndCogsMetrics(
    branchId: string,
    fromDate: string,
    toDate: string,
  ) {
    const [revenueRes, cogsRes] = await Promise.all([
      this.database.query<{ revenue: number | string }>(
        `SELECT COALESCE(SUM(total), 0)::float8 AS revenue
         FROM orders
         WHERE branch_id = $1
           AND status = 'COMPLETED'
           AND (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= $2::date
           AND (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date <= $3::date`,
        [branchId, fromDate, toDate],
      ),
      this.database.query<{ cogs: number | string }>(
        `SELECT COALESCE(SUM(
                  COALESCE((ing->>'amount')::float8, 0) * COALESCE(i.cost_price, 0)::float8
                ), 0)::float8 AS cogs
         FROM orders o
         JOIN order_items oi ON oi.order_id = o.id
         CROSS JOIN LATERAL jsonb_array_elements(COALESCE(oi.ingredients, '[]'::jsonb)) AS ing
         LEFT JOIN inventory i
           ON i.id::text = (ing->>'ingredientId')
          AND i.branch_id = o.branch_id
         WHERE o.branch_id = $1
           AND o.status = 'COMPLETED'
           AND (o.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= $2::date
           AND (o.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date <= $3::date`,
        [branchId, fromDate, toDate],
      ),
    ]);

    return {
      revenue: roundMoney(Number(revenueRes.rows[0]?.revenue ?? 0)),
      cogs: roundMoney(Number(cogsRes.rows[0]?.cogs ?? 0)),
    };
  }

  private async getCashbookMetrics(
    branchId: string,
    fromDate: string,
    toDate: string,
  ) {
    const tableCheck = await this.database.query<{ exists: boolean }>(
      "SELECT to_regclass('shop_cashbook_entries') IS NOT NULL AS exists",
    );
    if (!tableCheck.rows[0]?.exists) {
      return { income: 0, expense: 0 };
    }

    const result = await this.database.query<{
      income: number | string;
      expense: number | string;
    }>(
      `SELECT COALESCE(SUM(amount) FILTER (WHERE type = 'INCOME'), 0)::float8 AS income,
              COALESCE(SUM(amount) FILTER (WHERE type = 'EXPENSE'), 0)::float8 AS expense
       FROM shop_cashbook_entries
       WHERE branch_id = $1
         AND (occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= $2::date
         AND (occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date <= $3::date`,
      [branchId, fromDate, toDate],
    );
    return {
      income: roundMoney(Number(result.rows[0]?.income ?? 0)),
      expense: roundMoney(Number(result.rows[0]?.expense ?? 0)),
    };
  }

  private async getPayrollMetrics(
    branchId: string,
    fromDate: string,
    toDate: string,
    months: string[],
  ) {
    const payrollCheck = await this.database.query<{ exists: boolean }>(
      "SELECT to_regclass('payroll') IS NOT NULL AS exists",
    );
    if (payrollCheck.rows[0]?.exists) {
      const result = await this.database.query<{ total: number | string }>(
        `SELECT COALESCE(SUM(p.net_salary), 0)::float8 AS total
         FROM payroll p
         JOIN employees e ON e.id::text = p.employee_id::text
         WHERE e.branch_id = $1
           AND p.month::text = ANY($2::text[])`,
        [branchId, months],
      );
      return roundMoney(Number(result.rows[0]?.total ?? 0));
    }

    const empPayrollCheck = await this.database.query<{ exists: boolean }>(
      "SELECT to_regclass('employee_payrolls') IS NOT NULL AS exists",
    );
    if (empPayrollCheck.rows[0]?.exists) {
      const result = await this.database.query<{ total: number | string }>(
        `SELECT COALESCE(SUM(p.total_salary), 0)::float8 AS total
         FROM employee_payrolls p
         JOIN employees e ON e.id::text = p.employee_id::text
         WHERE e.branch_id = $1
           AND p.period_end >= $2::date
           AND p.period_end <= $3::date`,
        [branchId, fromDate, toDate],
      );
      return roundMoney(Number(result.rows[0]?.total ?? 0));
    }

    return 0;
  }

  private async getInventoryValue(branchId: string) {
    const result = await this.database.query<{ totalValue: number | string }>(
      `SELECT COALESCE(SUM(quantity * cost_price), 0)::float8 AS "totalValue"
       FROM inventory
       WHERE branch_id = $1`,
      [branchId],
    );
    return roundMoney(Number(result.rows[0]?.totalValue ?? 0));
  }

  private async listCustomIndicatorsByMonths(
    branchId: string,
    months: string[],
  ): Promise<CustomReportIndicator[]> {
    const result = await this.database.query<IndicatorDbRow>(
      `SELECT id, branch_id AS "branchId", month, name, kind,
              actual::float8 AS actual, target::float8 AS target,
              note, sort_order AS "sortOrder",
              created_at AS "createdAt", updated_at AS "updatedAt"
       FROM report_indicators
       WHERE branch_id = $1 AND month = ANY($2::text[])
       ORDER BY sort_order ASC, created_at ASC, name ASC`,
      [branchId, months],
    );
    return result.rows.map(mapIndicatorRow);
  }

  private async getSystemTargets(branchId: string, month: string) {
    const result = await this.database.query<{
      metricKey: string;
      target: number | string;
    }>(
      `SELECT metric_key AS "metricKey", target::float8 AS target
       FROM report_system_targets
       WHERE branch_id = $1 AND month = $2`,
      [branchId, month],
    );
    const map = new Map<SystemMetricKey, number>();
    for (const row of result.rows) {
      if (SYSTEM_METRIC_KEYS.includes(row.metricKey as SystemMetricKey)) {
        map.set(row.metricKey as SystemMetricKey, Number(row.target));
      }
    }
    return map;
  }

  private async getBranchInfo(
    branchId: string,
  ): Promise<ReportBranchInfo | null> {
    const result = await this.database.query<ReportBranchInfo>(
      'SELECT id, code, name, address, phone FROM branches WHERE id = $1 LIMIT 1',
      [branchId],
    );
    return result.rows[0] ?? null;
  }
}

function buildSystemRow(
  key: string,
  name: string,
  kind: 'INCOME' | 'EXPENSE' | 'PROFIT' | 'INFO',
  actual: number,
  target: number | null,
  supportsTarget: boolean,
  note: string | null = null,
): FinancialSummaryRow {
  const completionPercent =
    supportsTarget && target !== null && target > 0
      ? roundMoney((actual / target) * 100)
      : null;
  const difference =
    supportsTarget && target !== null ? roundMoney(actual - target) : null;

  return {
    id: key,
    key,
    name,
    kind,
    isSystem: true,
    supportsTarget,
    actual: roundMoney(actual),
    target,
    completionPercent,
    difference,
    note,
  };
}

function mapIndicatorRow(row: IndicatorDbRow): CustomReportIndicator {
  const actual = roundMoney(Number(row.actual ?? 0));
  const target = row.target === null ? null : roundMoney(Number(row.target));
  const completionPercent =
    target !== null && target > 0 ? roundMoney((actual / target) * 100) : null;
  const difference = target !== null ? roundMoney(actual - target) : null;

  return {
    id: row.id,
    branchId: row.branchId,
    month: row.month,
    name: row.name,
    kind: row.kind,
    actual,
    target,
    completionPercent,
    difference,
    note: row.note ?? null,
    sortOrder: Number(row.sortOrder ?? 0),
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

function resolveSummaryWindow(
  month: string | undefined,
  from: string | undefined,
  to: string | undefined,
): { monthKey: string; fromDate: string; toDate: string } {
  validateDateRange(from, to);

  if (month !== undefined) {
    const normalized = normalizeMonth(month);
    const year = Number(normalized.slice(0, 4));
    const mon = Number(normalized.slice(5, 7));
    const lastDay = new Date(Date.UTC(year, mon, 0)).toISOString().slice(0, 10);
    return {
      monthKey: normalized,
      fromDate: `${normalized}-01`,
      toDate: lastDay,
    };
  }

  if (from || to) {
    const today = currentVietnamDate().isoDate;
    const toDate = to ?? today;
    const fromDate = from ?? `${toDate.slice(0, 7)}-01`;
    if (fromDate > toDate) {
      throw new BadRequestException('from phải nhỏ hơn hoặc bằng to');
    }
    return {
      monthKey: fromDate.slice(0, 7),
      fromDate,
      toDate,
    };
  }

  const now = currentVietnamDate();
  const lastDay = new Date(Date.UTC(now.year, now.month, 0))
    .toISOString()
    .slice(0, 10);
  return {
    monthKey: now.monthKey,
    fromDate: `${now.monthKey}-01`,
    toDate: lastDay,
  };
}

function enumerateMonths(fromMonth: string, toMonth: string): string[] {
  const months: string[] = [];
  let year = Number(fromMonth.slice(0, 4));
  let month = Number(fromMonth.slice(5, 7));
  const endYear = Number(toMonth.slice(0, 4));
  const endMonth = Number(toMonth.slice(5, 7));

  while (year < endYear || (year === endYear && month <= endMonth)) {
    months.push(`${year}-${String(month).padStart(2, '0')}`);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
    if (months.length > 36) break;
  }
  return months;
}

function normalizeMonth(month: string): string {
  const trimmed = month.trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(trimmed)) {
    throw new BadRequestException('month phải có định dạng YYYY-MM');
  }
  return trimmed;
}

function validateNonNegativeNumber(value: unknown, field: string): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new BadRequestException(`${field} phải là số không âm`);
  }
  return roundMoney(num);
}

function validateSortOrder(value: unknown): number {
  const num = Number(value);
  if (!Number.isInteger(num) || num < 0) {
    throw new BadRequestException('sortOrder phải là số nguyên không âm');
  }
  return num;
}

function isPostgresUniqueError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

function buildOverviewBuckets(input: {
  period?: ReportOverviewPeriod;
  year?: number;
  month?: string;
  quarter?: number;
  from?: string;
  to?: string;
}): BucketConfig {
  validateDateRange(input.from, input.to);

  if (input.from || input.to) {
    const today = currentVietnamDate().isoDate;
    const toDate = input.to ?? today;
    const fromDate = input.from ?? shiftIsoDate(toDate, -6);
    if (fromDate > toDate) {
      throw new BadRequestException('from phải nhỏ hơn hoặc bằng to');
    }

    const days = enumerateDays(fromDate, toDate);
    if (days.length > 366) {
      throw new BadRequestException(
        'Khoảng ngày thống kê không được vượt quá 366 ngày',
      );
    }

    return {
      mode: 'day',
      periodLabel: 'custom',
      fromDate,
      toDate,
      buckets: days.map((date) => ({
        key: date,
        label: `${date.slice(8, 10)}/${date.slice(5, 7)}`,
      })),
    };
  }

  const period = input.period ?? 'year';
  const now = currentVietnamDate();
  const year = validateYear(input.year ?? now.year);

  if (period === 'year') {
    return {
      mode: 'month',
      periodLabel: 'year',
      fromDate: `${year}-01-01`,
      toDate: `${year}-12-31`,
      buckets: Array.from({ length: 12 }, (_, index) => {
        const month = index + 1;
        return {
          key: `${year}-${String(month).padStart(2, '0')}`,
          label: `Thg ${month}`,
        };
      }),
    };
  }

  if (period === 'quarter') {
    if (input.quarter !== undefined) {
      if (
        !Number.isInteger(input.quarter) ||
        input.quarter < 1 ||
        input.quarter > 4
      ) {
        throw new BadRequestException('quarter phải từ 1 đến 4');
      }
      const startMonth = (input.quarter - 1) * 3 + 1;
      const endMonth = startMonth + 2;
      const lastDay = new Date(Date.UTC(year, endMonth, 0))
        .toISOString()
        .slice(0, 10);
      return {
        mode: 'month',
        periodLabel: 'quarter',
        fromDate: `${year}-${String(startMonth).padStart(2, '0')}-01`,
        toDate: lastDay,
        buckets: [0, 1, 2].map((offset) => {
          const m = startMonth + offset;
          return {
            key: `${year}-${String(m).padStart(2, '0')}`,
            label: `Thg ${m}`,
          };
        }),
      };
    }

    return {
      mode: 'quarter',
      periodLabel: 'quarter',
      fromDate: `${year}-01-01`,
      toDate: `${year}-12-31`,
      buckets: [1, 2, 3, 4].map((q) => ({
        key: `${year}-Q${q}`,
        label: `Quý ${q}`,
      })),
    };
  }

  const { targetYear, targetMonth } = resolveYearMonth(
    input.month,
    year,
    now.month,
  );
  const monthPrefix = `${targetYear}-${String(targetMonth).padStart(2, '0')}`;
  const fromDate = `${monthPrefix}-01`;
  const toDate = new Date(Date.UTC(targetYear, targetMonth, 0))
    .toISOString()
    .slice(0, 10);
  const days = enumerateDays(fromDate, toDate);

  return {
    mode: 'day',
    periodLabel: 'month',
    fromDate,
    toDate,
    buckets: days.map((date) => ({
      key: date,
      label: date.slice(8, 10),
    })),
  };
}

function resolveYearMonth(
  monthInput: string | undefined,
  fallbackYear: number,
  fallbackMonth: number,
) {
  if (!monthInput) {
    return { targetYear: fallbackYear, targetMonth: fallbackMonth };
  }
  const trimmed = monthInput.trim();
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(trimmed)) {
    return {
      targetYear: Number(trimmed.slice(0, 4)),
      targetMonth: Number(trimmed.slice(5, 7)),
    };
  }
  const numeric = Number(trimmed);
  if (Number.isInteger(numeric) && numeric >= 1 && numeric <= 12) {
    return { targetYear: fallbackYear, targetMonth: numeric };
  }
  throw new BadRequestException(
    'month phải có định dạng YYYY-MM hoặc số từ 1 đến 12',
  );
}

function currentVietnamDate() {
  const vnNow = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const isoDate = vnNow.toISOString().slice(0, 10);
  const year = vnNow.getUTCFullYear();
  const month = vnNow.getUTCMonth() + 1;
  return {
    isoDate,
    year,
    month,
    monthKey: `${year}-${String(month).padStart(2, '0')}`,
  };
}

function enumerateDays(fromDate: string, toDate: string): string[] {
  const days: string[] = [];
  let current = new Date(`${fromDate}T00:00:00.000Z`);
  const end = new Date(`${toDate}T00:00:00.000Z`);
  while (current <= end) {
    days.push(current.toISOString().slice(0, 10));
    current = new Date(current.getTime() + 24 * 60 * 60 * 1000);
  }
  return days;
}

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  return new Date(date.getTime() + deltaDays * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

function validateYear(year: number): number {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new BadRequestException('year phải là số nguyên từ 2000 đến 2100');
  }
  return year;
}

function validateLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new BadRequestException('limit phải là số nguyên từ 1 đến 20');
  }
  return limit;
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

function roundMoney(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
