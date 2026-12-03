import { BadRequestException, Injectable } from '@nestjs/common';
import { BranchScope } from '../../shared/branch-context';
import { DatabaseService } from '../../shared/database.service';
import { OrdersStoreService } from '../orders/orders.service';

export type ReportOverviewPeriod = 'month' | 'quarter' | 'year';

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

interface BucketConfig {
  mode: 'day' | 'month' | 'quarter';
  periodLabel: ReportOverviewPeriod | 'custom';
  fromDate: string;
  toDate: string;
  buckets: Array<{ key: string; label: string }>;
}

@Injectable()
export class ReportsStoreService {
  constructor(
    private readonly ordersStore: OrdersStoreService,
    private readonly database: DatabaseService,
  ) {}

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
    const [overview, bestSelling, monthlySales] = await Promise.all([
      this.overview(input, scope),
      this.topDishes(
        { from: input.from, to: input.to, limit: input.limit },
        scope,
      ),
      this.monthlySales(input.year, scope),
    ]);

    return {
      branchId: scope.branchId,
      branch: overview.branch,
      overview,
      bestSelling,
      monthlySales,
    };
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

  // period === 'month'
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
  return {
    isoDate,
    year: vnNow.getUTCFullYear(),
    month: vnNow.getUTCMonth() + 1,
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
