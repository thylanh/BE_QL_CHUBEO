import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';
import { BranchScope } from '../../shared/branch-context';
import { DatabaseService } from '../../shared/database.service';
import { removeDiacritics } from './inventory-ai.parser';

export interface InventoryInput {
  name: string;
  unit: string;
  purchaseUnit?: string;
  conversionRate?: number;
  quantity?: number;
  minQuantity?: number;
  costPrice?: number;
}

export interface InventoryItem {
  id: string;
  branchId?: string;
  name: string;
  unit: string;
  purchaseUnit: string;
  conversionRate: number;
  quantity: number;
  minQuantity: number;
  costPrice: number;
  isLowStock?: boolean;
  updatedAt: string;
}

export type InventoryTransactionType = 'IN' | 'OUT' | 'ADJUSTMENT';

export interface InventoryTransaction {
  id: string;
  branchId?: string;
  inventoryItemId: string;
  type: InventoryTransactionType;
  quantity: number;
  unitCost: number | null;
  totalCost: number | null;
  inputUnit: string | null;
  conversionRate: number | null;
  referenceId: string | null;
  note: string | null;
  createdBy: string | null;
  createdAt: string;
  inventoryItem?: Pick<InventoryItem, 'id' | 'name' | 'unit'>;
}

export interface InventoryTransactionFilters {
  inventoryItemId?: string;
  type?: InventoryTransactionType;
  from?: string;
  to?: string;
}

export interface InventoryMovementInput {
  quantity: number;
  inputUnit?: string;
  unitCost?: number;
  totalCost?: number;
  referenceId?: string;
  note?: string;
}

export interface BatchInventoryMovementItemInput {
  inventoryItemId?: string;
  createIfMissing?: {
    name: string;
    unit: string;
    minQuantity?: number;
    costPrice?: number;
  };
  type: 'IN' | 'OUT';
  quantity: number;
  inputUnit?: string;
  unitCost?: number;
  totalCost?: number;
  referenceId?: string;
  note?: string;
}

export interface BatchInventoryMovementInput {
  referenceId?: string;
  note?: string;
  items: BatchInventoryMovementItemInput[];
}

interface InventoryDatabaseRow {
  id: string;
  branchId?: string;
  name: string;
  unit: string;
  purchaseUnit: string | null;
  conversionRate: number | string | null;
  quantity: number | string;
  minQuantity: number | string;
  costPrice: number | string;
  updatedAt: Date | string;
}

interface InventoryTransactionRow {
  id: string;
  branchId?: string;
  inventoryItemId: string;
  type: InventoryTransactionType;
  quantity: number | string;
  unitCost: number | string | null;
  totalCost: number | string | null;
  inputUnit: string | null;
  conversionRate: number | string | null;
  referenceId: string | null;
  note: string | null;
  createdBy: string | null;
  createdAt: Date | string;
  inventoryItem?: Pick<InventoryItem, 'id' | 'name' | 'unit'>;
}

interface InventoryTransactionSummaryRow {
  transactionCount: number | string;
  stockInCount: number | string;
  stockInQuantity: number | string;
  stockInCost: number | string;
  stockOutCount: number | string;
  stockOutQuantity: number | string;
}

interface InventoryTransactionItemSummaryRow {
  inventoryItemId: string;
  name: string;
  unit: string;
  transactionCount: number | string;
  quantity: number | string;
  stockOutQuantity: number | string;
  totalCost: number | string;
}

@Injectable()
export class InventoryStoreService {
  constructor(private readonly database: DatabaseService) {}

  async listInventory(scope: BranchScope) {
    const result = await this.database.query<InventoryItem>(
      'SELECT id, branch_id AS "branchId", name, unit, purchase_unit AS "purchaseUnit", conversion_rate AS "conversionRate", quantity, min_quantity AS "minQuantity", cost_price AS "costPrice", updated_at AS "updatedAt" FROM inventory WHERE branch_id = $1 ORDER BY name',
      [scope.branchId],
    );
    return result.rows.map(normalizeInventory);
  }

  async getInventorySummary(scope: BranchScope) {
    const [invResult, revenueResult] = await Promise.all([
      this.database.query<{
        totalItems: number | string;
        lowStockCount: number | string;
        outOfStockCount: number | string;
        totalValue: number | string;
      }>(
        `SELECT COUNT(*)::int AS "totalItems",
                COUNT(*) FILTER (WHERE quantity <= min_quantity)::int AS "lowStockCount",
                COUNT(*) FILTER (WHERE quantity <= 0)::int AS "outOfStockCount",
                COALESCE(SUM(quantity * cost_price), 0)::float8 AS "totalValue"
         FROM inventory
         WHERE branch_id = $1`,
        [scope.branchId],
      ),
      this.database.query<{
        orderCount: number | string;
        totalRevenue: number | string;
        todayRevenue: number | string;
        monthRevenue: number | string;
      }>(
        `SELECT COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS "orderCount",
                COALESCE(SUM(total) FILTER (WHERE status = 'COMPLETED'), 0)::float8 AS "totalRevenue",
                COALESCE(SUM(total) FILTER (
                  WHERE status = 'COMPLETED'
                    AND (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
                ), 0)::float8 AS "todayRevenue",
                COALESCE(SUM(total) FILTER (
                  WHERE status = 'COMPLETED'
                    AND DATE_TRUNC('month', created_at AT TIME ZONE 'Asia/Ho_Chi_Minh') = DATE_TRUNC('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')
                ), 0)::float8 AS "monthRevenue"
         FROM orders
         WHERE branch_id = $1`,
        [scope.branchId],
      ),
    ]);

    const row = invResult.rows[0];
    const rev = revenueResult.rows[0];
    const totalRevenue = roundMoney(Number(rev?.totalRevenue ?? 0));
    const todayRevenue = roundMoney(Number(rev?.todayRevenue ?? 0));
    const monthRevenue = roundMoney(Number(rev?.monthRevenue ?? 0));

    return {
      branchId: scope.branchId,
      totalItems: Number(row?.totalItems ?? 0),
      lowStockCount: Number(row?.lowStockCount ?? 0),
      outOfStockCount: Number(row?.outOfStockCount ?? 0),
      totalValue: Number(row?.totalValue ?? 0),
      totalRevenue,
      todayRevenue,
      monthRevenue,
      revenue: {
        orderCount: Number(rev?.orderCount ?? 0),
        totalRevenue,
        todayRevenue,
        monthRevenue,
      },
    };
  }

  async lowStockInventory(scope: BranchScope) {
    const result = await this.database.query<InventoryItem>(
      'SELECT id, branch_id AS "branchId", name, unit, purchase_unit AS "purchaseUnit", conversion_rate AS "conversionRate", quantity, min_quantity AS "minQuantity", cost_price AS "costPrice", updated_at AS "updatedAt" FROM inventory WHERE branch_id = $1 AND (quantity <= min_quantity OR quantity <= 0) ORDER BY name',
      [scope.branchId],
    );
    return result.rows.map(normalizeInventory);
  }

  async getInventoryItem(id: string, scope: BranchScope) {
    const result = await this.database.query<InventoryItem>(
      'SELECT id, branch_id AS "branchId", name, unit, purchase_unit AS "purchaseUnit", conversion_rate AS "conversionRate", quantity, min_quantity AS "minQuantity", cost_price AS "costPrice", updated_at AS "updatedAt" FROM inventory WHERE id = $1 AND branch_id = $2',
      [id, scope.branchId],
    );
    return result.rows[0] && normalizeInventory(result.rows[0]);
  }

  async createInventoryItem(input: InventoryInput, scope: BranchScope) {
    const id = randomUUID();
    const purchaseUnit = input.purchaseUnit?.trim() || input.unit.trim();
    const unit = input.unit?.trim() || purchaseUnit;
    const conversionRate =
      purchaseUnit === unit ? 1 : Number(input.conversionRate ?? 1);
    const result = await this.database.query<InventoryItem>(
      'INSERT INTO inventory (id, branch_id, name, unit, purchase_unit, conversion_rate, quantity, min_quantity, cost_price, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW()) RETURNING id, branch_id AS "branchId", name, unit, purchase_unit AS "purchaseUnit", conversion_rate AS "conversionRate", quantity, min_quantity AS "minQuantity", cost_price AS "costPrice", updated_at AS "updatedAt"',
      [
        id,
        scope.branchId,
        input.name,
        unit,
        purchaseUnit,
        conversionRate,
        Number(input.quantity ?? 0),
        Number(input.minQuantity ?? 0),
        Number(input.costPrice ?? 0),
      ],
    );
    return result.rows[0] && normalizeInventory(result.rows[0]);
  }

  async updateInventoryItem(
    id: string,
    input: Partial<InventoryInput>,
    scope: BranchScope,
  ) {
    const current = await this.getInventoryItem(id, scope);
    if (!current) return undefined;

    const name = input.name?.trim() ?? current.name;
    const purchaseUnit =
      input.purchaseUnit?.trim() ||
      (input.purchaseUnit === undefined
        ? current.purchaseUnit || current.unit
        : input.unit?.trim() || current.unit);
    const unit = input.unit?.trim() ?? current.unit ?? purchaseUnit;
    const conversionRate =
      purchaseUnit === unit
        ? 1
        : Number(input.conversionRate ?? current.conversionRate ?? 1);
    const quantity =
      input.quantity === undefined ? current.quantity : Number(input.quantity);
    const minQuantity =
      input.minQuantity === undefined
        ? current.minQuantity
        : Number(input.minQuantity);
    const costPrice =
      input.costPrice === undefined
        ? current.costPrice
        : Number(input.costPrice);

    const result = await this.database.query<InventoryItem>(
      `UPDATE inventory
       SET name = $3,
           unit = $4,
           purchase_unit = $5,
           conversion_rate = $6,
           quantity = $7,
           min_quantity = $8,
           cost_price = $9,
           updated_at = NOW()
       WHERE id = $1 AND branch_id = $2
       RETURNING id, branch_id AS "branchId", name, unit, purchase_unit AS "purchaseUnit",
                 conversion_rate AS "conversionRate", quantity, min_quantity AS "minQuantity",
                 cost_price AS "costPrice", updated_at AS "updatedAt"`,
      [
        id,
        scope.branchId,
        name,
        unit,
        purchaseUnit,
        conversionRate,
        quantity,
        minQuantity,
        costPrice,
      ],
    );
    return result.rows[0] && normalizeInventory(result.rows[0]);
  }

  async deleteInventoryItem(id: string, scope: BranchScope) {
    try {
      return await this.database.transaction(async (client) => {
        const existing = await client.query<{ id: string }>(
          'SELECT id FROM inventory WHERE id = $1 AND branch_id = $2',
          [id, scope.branchId],
        );
        if (!existing.rowCount) return undefined;
        const recipeTable = await client.query<{ exists: boolean }>(
          "SELECT to_regclass('menu_item_ingredients') IS NOT NULL AS exists",
        );
        if (recipeTable.rows[0]?.exists) {
          await client.query(
            'DELETE FROM menu_item_ingredients WHERE ingredient_id = $1',
            [id],
          );
        }
        const result = await client.query<InventoryItem>(
          'DELETE FROM inventory WHERE id = $1 AND branch_id = $2 RETURNING id, branch_id AS "branchId", name, unit, purchase_unit AS "purchaseUnit", conversion_rate AS "conversionRate", quantity, min_quantity AS "minQuantity", cost_price AS "costPrice", updated_at AS "updatedAt"',
          [id, scope.branchId],
        );
        return result.rows[0] && normalizeInventory(result.rows[0]);
      });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: unknown }).code === '23503'
      ) {
        throw new ConflictException(
          'Không thể xóa nguyên liệu đang có trong lịch sử xuất nhập kho',
        );
      }
      throw error;
    }
  }

  async createStockTransaction(
    id: string,
    type: 'IN' | 'OUT',
    input: InventoryMovementInput,
    createdBy: string,
    scope: BranchScope,
  ) {
    return this.database.transaction(async (client) =>
      this.applyStockTransactionWithClient(
        client,
        id,
        type,
        input,
        createdBy,
        scope,
      ),
    );
  }

  async executeBatchTransactions(
    batch: BatchInventoryMovementInput,
    createdBy: string,
    scope: BranchScope,
  ) {
    return this.database.transaction(async (client) => {
      const createdByKey = new Map<string, InventoryItem>();
      const existingResult = await client.query<InventoryDatabaseRow>(
        `SELECT id, branch_id AS "branchId", name, unit, purchase_unit AS "purchaseUnit",
                conversion_rate AS "conversionRate", quantity, min_quantity AS "minQuantity",
                cost_price AS "costPrice", updated_at AS "updatedAt"
         FROM inventory WHERE branch_id = $1`,
        [scope.branchId],
      );
      for (const row of existingResult.rows) {
        createdByKey.set(removeDiacritics(row.name), normalizeInventory(row));
      }

      const resolvedItems: Array<{
        inventoryItemId: string;
        type: 'IN' | 'OUT';
        movement: InventoryMovementInput;
      }> = [];
      let createdItemsCount = 0;

      for (const entry of batch.items) {
        let targetId = entry.inventoryItemId?.trim() || '';
        if (!targetId && entry.createIfMissing) {
          const cleanName = entry.createIfMissing.name.trim();
          const cleanUnit = entry.createIfMissing.unit.trim() || 'kg';
          const lookupKey = removeDiacritics(cleanName);
          const alreadyExists = createdByKey.get(lookupKey);
          if (alreadyExists) {
            targetId = alreadyExists.id;
          } else {
            const newId = randomUUID();
            const inserted = await client.query<InventoryDatabaseRow>(
              `INSERT INTO inventory (
                 id, branch_id, name, unit, purchase_unit, conversion_rate,
                 quantity, min_quantity, cost_price, updated_at
               )
               VALUES ($1, $2, $3, $4, $5, 1, 0, $6, $7, NOW())
               RETURNING id, branch_id AS "branchId", name, unit, purchase_unit AS "purchaseUnit",
                         conversion_rate AS "conversionRate", quantity, min_quantity AS "minQuantity",
                         cost_price AS "costPrice", updated_at AS "updatedAt"`,
              [
                newId,
                scope.branchId,
                cleanName,
                cleanUnit,
                cleanUnit,
                Number(entry.createIfMissing.minQuantity ?? 0),
                Number(entry.createIfMissing.costPrice ?? 0),
              ],
            );
            const normalizedNew = normalizeInventory(inserted.rows[0]);
            createdByKey.set(lookupKey, normalizedNew);
            targetId = normalizedNew.id;
            createdItemsCount += 1;
          }
        }

        if (!targetId) {
          throw new BadRequestException(
            'Mỗi dòng giao dịch phải chọn nguyên liệu hoặc bật tự tạo nguyên liệu mới',
          );
        }

        resolvedItems.push({
          inventoryItemId: targetId,
          type: entry.type,
          movement: {
            quantity: entry.quantity,
            ...(entry.inputUnit ? { inputUnit: entry.inputUnit } : {}),
            ...(entry.unitCost !== undefined
              ? { unitCost: entry.unitCost }
              : {}),
            ...(entry.totalCost !== undefined
              ? { totalCost: entry.totalCost }
              : {}),
            ...((entry.referenceId ?? batch.referenceId)
              ? { referenceId: entry.referenceId ?? batch.referenceId }
              : {}),
            ...((entry.note ?? batch.note)
              ? { note: entry.note ?? batch.note }
              : {}),
          },
        });
      }

      // Execute IN (nhập kho) before OUT (xuất kho) so same-day restocks cover same-day usage
      const ordered = [
        ...resolvedItems.filter((item) => item.type === 'IN'),
        ...resolvedItems.filter((item) => item.type === 'OUT'),
      ];

      const results: Array<
        Awaited<
          ReturnType<InventoryStoreService['applyStockTransactionWithClient']>
        >
      > = [];
      for (const op of ordered) {
        const res = await this.applyStockTransactionWithClient(
          client,
          op.inventoryItemId,
          op.type,
          op.movement,
          createdBy,
          scope,
        );
        results.push(res);
      }

      return {
        branchId: scope.branchId,
        processedCount: results.length,
        createdItemsCount,
        results,
      };
    });
  }

  private async applyStockTransactionWithClient(
    client: PoolClient,
    id: string,
    type: 'IN' | 'OUT',
    input: InventoryMovementInput,
    createdBy: string,
    scope: BranchScope,
  ) {
    const itemResult = await client.query<InventoryDatabaseRow>(
      `SELECT id, branch_id AS "branchId", name, unit, purchase_unit AS "purchaseUnit",
              conversion_rate AS "conversionRate", quantity, min_quantity AS "minQuantity",
              cost_price AS "costPrice", updated_at AS "updatedAt"
       FROM inventory WHERE id = $1 AND branch_id = $2 FOR UPDATE`,
      [id, scope.branchId],
    );
    const item = itemResult.rows[0];
    if (!item) throw new NotFoundException('Không tìm thấy nguyên liệu');

    const purchaseUnit = (item.purchaseUnit ?? item.unit).trim();
    const baseUnit = (item.unit ?? purchaseUnit).trim();
    const itemConvRate = Number(item.conversionRate ?? 1);
    const rawRequestedUnit = input.inputUnit?.trim() || purchaseUnit;

    const effectiveInputQuantity = input.quantity;
    const inputUnit = rawRequestedUnit;
    let purchaseFactor: number;

    if (inputUnit === purchaseUnit) {
      purchaseFactor = 1;
    } else if (inputUnit === baseUnit) {
      if (!Number.isFinite(itemConvRate) || itemConvRate <= 0) {
        throw new BadRequestException('Tỷ lệ quy đổi đơn vị không hợp lệ');
      }
      purchaseFactor = 1 / itemConvRate;
    } else if (
      inputUnit.toLowerCase() === 'g' &&
      purchaseUnit.toLowerCase() === 'kg'
    ) {
      purchaseFactor = 0.001;
    } else if (
      inputUnit.toLowerCase() === 'kg' &&
      purchaseUnit.toLowerCase() === 'g'
    ) {
      purchaseFactor = 1000;
    } else if (
      inputUnit.toLowerCase() === 'ml' &&
      (purchaseUnit.toLowerCase() === 'lít' ||
        purchaseUnit.toLowerCase() === 'lit')
    ) {
      purchaseFactor = 0.001;
    } else if (
      (inputUnit.toLowerCase() === 'lít' ||
        inputUnit.toLowerCase() === 'lit') &&
      purchaseUnit.toLowerCase() === 'ml'
    ) {
      purchaseFactor = 1000;
    } else {
      throw new BadRequestException(
        `Đơn vị "${inputUnit}" không khớp với nguyên liệu "${item.name}" (chấp nhận "${purchaseUnit}"${baseUnit !== purchaseUnit ? ` hoặc "${baseUnit}"` : ''})`,
      );
    }

    // Tồn kho, tồn tối thiểu và đơn giá nhập đều lưu theo đơn vị mua (purchaseUnit)
    const purchaseQuantity = roundQuantity(
      effectiveInputQuantity * purchaseFactor,
    );
    const currentQuantity = Number(item.quantity);
    if (type === 'OUT' && currentQuantity < purchaseQuantity) {
      throw new BadRequestException(
        `Không đủ tồn kho "${item.name}": yêu cầu xuất ${effectiveInputQuantity} ${inputUnit} (= ${purchaseQuantity} ${purchaseUnit}), hiện còn ${currentQuantity} ${purchaseUnit}`,
      );
    }

    const normalizedInput = {
      ...input,
      quantity: effectiveInputQuantity,
      ...(input.unitCost === undefined
        ? {}
        : { unitCost: roundMoney(input.unitCost) }),
    };
    const totalCost = resolveTotalCost(normalizedInput);
    const unitCost =
      totalCost === null
        ? null
        : (normalizedInput.unitCost ??
          roundMoney(totalCost / effectiveInputQuantity));
    const delta = type === 'IN' ? purchaseQuantity : -purchaseQuantity;
    const updatedResult = await client.query<InventoryDatabaseRow>(
      `UPDATE inventory
       SET quantity = quantity + $2::numeric,
           cost_price = CASE
             WHEN $3::numeric IS NOT NULL AND $2::numeric > 0
                  AND quantity + $2::numeric > 0
             THEN ((quantity * cost_price) + $3::numeric)
                  / (quantity + $2::numeric)
             ELSE cost_price
           END,
           updated_at = NOW()
       WHERE id = $1 AND branch_id = $4 AND ($2::numeric >= 0 OR quantity + $2::numeric >= 0)
       RETURNING id, branch_id AS "branchId", name, unit, purchase_unit AS "purchaseUnit",
                 conversion_rate AS "conversionRate", quantity, min_quantity AS "minQuantity",
                 cost_price AS "costPrice", updated_at AS "updatedAt"`,
      [id, delta, type === 'IN' ? totalCost : null, scope.branchId],
    );
    const updatedItem = updatedResult.rows[0];
    if (!updatedItem) {
      throw new BadRequestException(
        `Không đủ tồn kho "${item.name}" để thực hiện giao dịch`,
      );
    }
    const transactionResult = await client.query<InventoryTransactionRow>(
      `INSERT INTO inventory_transactions (
         id, branch_id, inventory_item_id, type, quantity, unit_cost, total_cost,
         input_unit, conversion_rate, reference_id, note, created_by
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id, branch_id AS "branchId", inventory_item_id AS "inventoryItemId", type,
                 quantity::float8 AS quantity, unit_cost::float8 AS "unitCost",
                 total_cost::float8 AS "totalCost", input_unit AS "inputUnit",
                 conversion_rate::float8 AS "conversionRate",
                 reference_id AS "referenceId", note, created_by AS "createdBy",
                 created_at AS "createdAt"`,
      [
        randomUUID(),
        scope.branchId,
        id,
        type,
        effectiveInputQuantity,
        unitCost,
        type === 'IN' ? totalCost : null,
        inputUnit,
        purchaseFactor,
        input.referenceId ?? null,
        input.note ?? null,
        createdBy,
      ],
    );

    return {
      inventory: normalizeInventory(updatedItem),
      transaction: mapTransaction({
        ...transactionResult.rows[0],
        inventoryItem: {
          id: updatedItem.id,
          name: updatedItem.name,
          unit: updatedItem.purchaseUnit ?? updatedItem.unit,
        },
      }),
    };
  }

  async listTransactions(
    filters: InventoryTransactionFilters = {},
    scope: BranchScope,
  ) {
    validateDateRange(filters.from, filters.to);
    const result = await this.database.query<InventoryTransactionRow>(
      `${transactionSelect}
       WHERE t.branch_id = $1
         AND ($2::text IS NULL OR t.inventory_item_id = $2)
         AND ($3::text IS NULL OR t.type = $3)
         AND ($4::date IS NULL OR t.created_at >= $4::date)
         AND ($5::date IS NULL OR t.created_at < ($5::date + INTERVAL '1 day'))
       ORDER BY t.created_at DESC, t.id DESC`,
      [
        scope.branchId,
        filters.inventoryItemId ?? null,
        filters.type ?? null,
        filters.from ?? null,
        filters.to ?? null,
      ],
    );
    const summary = await this.getTransactionSummary(filters, scope);
    return {
      branchId: scope.branchId,
      transactions: result.rows.map(mapTransaction),
      summary,
    };
  }

  async summarizeTransactions(
    filters: InventoryTransactionFilters = {},
    scope: BranchScope,
  ) {
    validateDateRange(filters.from, filters.to);
    const summary = await this.getTransactionSummary(filters, scope);
    const items = await this.database.query<InventoryTransactionItemSummaryRow>(
      `SELECT t.inventory_item_id AS "inventoryItemId", i.name,
              COALESCE(NULLIF(TRIM(i.purchase_unit), ''), i.unit) AS unit,
              COUNT(*) FILTER (WHERE t.type = 'IN')::int AS "transactionCount",
              COALESCE(SUM(t.quantity * t.conversion_rate)
                FILTER (WHERE t.type = 'IN'), 0)::float8 AS quantity,
              COALESCE(SUM(t.quantity * t.conversion_rate)
                FILTER (WHERE t.type = 'OUT'), 0)::float8 AS "stockOutQuantity",
              COALESCE(SUM(t.total_cost)
                FILTER (WHERE t.type = 'IN'), 0)::float8 AS "totalCost"
       FROM inventory_transactions t
       JOIN inventory i ON i.id = t.inventory_item_id
       WHERE t.branch_id = $1
         AND ($2::text IS NULL OR t.inventory_item_id = $2)
         AND ($3::text IS NULL OR t.type = $3)
         AND ($4::date IS NULL OR t.created_at >= $4::date)
         AND ($5::date IS NULL OR t.created_at < ($5::date + INTERVAL '1 day'))
       GROUP BY t.inventory_item_id, i.name, COALESCE(NULLIF(TRIM(i.purchase_unit), ''), i.unit)
       HAVING COUNT(*) FILTER (WHERE t.type IN ('IN', 'OUT')) > 0
       ORDER BY quantity DESC, i.name`,
      [
        scope.branchId,
        filters.inventoryItemId ?? null,
        filters.type ?? null,
        filters.from ?? null,
        filters.to ?? null,
      ],
    );
    return {
      branchId: scope.branchId,
      summary,
      byItem: items.rows.map((row) => ({
        inventoryItemId: row.inventoryItemId,
        name: row.name,
        unit: row.unit,
        transactionCount: Number(row.transactionCount),
        quantity: Number(row.quantity),
        stockInQuantity: Number(row.quantity),
        stockOutQuantity: Number(row.stockOutQuantity),
        totalCost: Number(row.totalCost),
      })),
    };
  }

  private async getTransactionSummary(
    filters: InventoryTransactionFilters,
    scope: BranchScope,
  ) {
    const result = await this.database.query<InventoryTransactionSummaryRow>(
      `SELECT COUNT(*)::int AS "transactionCount",
              COUNT(*) FILTER (WHERE type = 'IN')::int AS "stockInCount",
              COALESCE(SUM(quantity * conversion_rate)
                FILTER (WHERE type = 'IN'), 0)::float8 AS "stockInQuantity",
              COALESCE(SUM(total_cost)
                FILTER (WHERE type = 'IN'), 0)::float8 AS "stockInCost",
              COUNT(*) FILTER (WHERE type = 'OUT')::int AS "stockOutCount",
              COALESCE(SUM(quantity * conversion_rate)
                FILTER (WHERE type = 'OUT'), 0)::float8 AS "stockOutQuantity"
       FROM inventory_transactions
       WHERE branch_id = $1
         AND ($2::text IS NULL OR inventory_item_id = $2)
         AND ($3::text IS NULL OR type = $3)
         AND ($4::date IS NULL OR created_at >= $4::date)
         AND ($5::date IS NULL OR created_at < ($5::date + INTERVAL '1 day'))`,
      [
        scope.branchId,
        filters.inventoryItemId ?? null,
        filters.type ?? null,
        filters.from ?? null,
        filters.to ?? null,
      ],
    );
    const row = result.rows[0];
    return {
      transactionCount: Number(row.transactionCount),
      stockInCount: Number(row.stockInCount),
      stockInQuantity: Number(row.stockInQuantity),
      stockInCost: Number(row.stockInCost),
      stockOutCount: Number(row.stockOutCount),
      stockOutQuantity: Number(row.stockOutQuantity),
    };
  }
}

const transactionSelect = `
  SELECT t.id, t.branch_id AS "branchId", t.inventory_item_id AS "inventoryItemId", t.type,
         t.quantity::float8 AS quantity, t.unit_cost::float8 AS "unitCost",
         t.total_cost::float8 AS "totalCost", t.input_unit AS "inputUnit",
         t.conversion_rate::float8 AS "conversionRate",
         t.reference_id AS "referenceId", t.note, t.created_by AS "createdBy",
         t.created_at AS "createdAt",
         json_build_object('id', i.id, 'name', i.name, 'unit', COALESCE(NULLIF(TRIM(i.purchase_unit), ''), i.unit)) AS "inventoryItem"
  FROM inventory_transactions t
  JOIN inventory i ON i.id = t.inventory_item_id`;

function mapTransaction(row: InventoryTransactionRow): InventoryTransaction {
  return {
    ...row,
    quantity: Number(row.quantity),
    unitCost: row.unitCost === null ? null : Number(row.unitCost),
    totalCost: row.totalCost === null ? null : Number(row.totalCost),
    conversionRate:
      row.conversionRate === null ? null : Number(row.conversionRate),
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

function normalizeInventory(item: InventoryItem | InventoryDatabaseRow) {
  const quantity = Number(item.quantity);
  const minQuantity = Number(item.minQuantity);
  const conversionRate = Number(item.conversionRate ?? 1);
  return {
    ...item,
    purchaseUnit: item.purchaseUnit ?? item.unit,
    conversionRate,
    quantity,
    minQuantity,
    costPrice: Number(item.costPrice),
    isLowStock: quantity <= minQuantity,
    updatedAt: new Date(item.updatedAt).toISOString(),
  };
}

function resolveTotalCost(input: InventoryMovementInput) {
  if (input.totalCost !== undefined) {
    if (
      input.unitCost !== undefined &&
      Math.abs(roundMoney(input.quantity * input.unitCost) - input.totalCost) >
        0.01
    ) {
      throw new BadRequestException(
        'totalCost không khớp với quantity và unitCost',
      );
    }
    return roundMoney(input.totalCost);
  }
  return input.unitCost === undefined
    ? null
    : roundMoney(input.quantity * input.unitCost);
}

function roundMoney(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function roundQuantity(value: number) {
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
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
