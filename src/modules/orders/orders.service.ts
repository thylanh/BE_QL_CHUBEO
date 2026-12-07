import {
  ConflictException,
  Logger,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { BranchScope } from '../../shared/branch-context';
import { DatabaseService } from '../../shared/database.service';

export type OrderStatus =
  'PENDING' | 'CONFIRMED' | 'PROCESSING' | 'COMPLETED' | 'CANCELLED';
export type OrderPeriod = 'today' | 'week' | 'month';
export interface OrderIngredient {
  ingredientId: string;
  name: string;
  amount: number;
}
export interface OrderItem {
  menuItemId: string;
  name: string;
  price: number;
  quantity: number;
  total: number;
  ingredients: OrderIngredient[];
}
export interface Order {
  id: string;
  branchId?: string;
  table: string;
  code: string;
  orderType: 'Tại quán' | 'Mang đi' | 'Giao hàng';
  lines: OrderItem[];
  customerCount: number;
  note?: string;
  subtotal: number;
  serviceFee: number;
  total: number;
  status: OrderStatus;
  inventoryDeducted: boolean;
  createdBy: string;
  createdAt: string;
  completedAt?: string;
  cancelledAt?: string;
}
const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PROCESSING', 'CANCELLED'],
  PROCESSING: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

export interface CreateOrderInput {
  table: string;
  orderType: Order['orderType'];
  lines: Array<{
    menuItemId: string;
    quantity: number;
    ingredients?: OrderIngredient[];
  }>;
  customerCount: number;
  note?: string;
  serviceFee: number;
}

export interface OrderReceipt {
  paperWidthMm: 80;
  storeName: string;
  title: string;
  branch?: {
    id: string;
    code: string;
    name: string;
    address: string;
    phone: string;
  };
  order: {
    id: string;
    code: string;
    createdAt: string;
    orderType: Order['orderType'];
    table: string;
    customerCount: number;
    note?: string;
    items: Array<{
      name: string;
      quantity: number;
      unitPrice: number;
      amount: number;
    }>;
    subtotal: number;
    serviceFee: number;
    total: number;
  };
}

type OrderRow = Omit<Order, 'lines'> & { line: OrderItem | null };

const orderQuery = `SELECT o.id, o.branch_id AS "branchId", COALESCE(o.table_name, '') AS "table", COALESCE(o.order_type, 'Tại quán') AS "orderType", o.customer_count AS "customerCount", o.total::float8 - o.service_fee::float8 AS subtotal, o.service_fee::float8 AS "serviceFee", o.total::float8, o.status, o.note, o.inventory_deducted AS "inventoryDeducted", o.created_by AS "createdBy", o.created_at AS "createdAt", o.completed_at AS "completedAt", o.cancelled_at AS "cancelledAt", CASE WHEN oi.menu_item_id IS NULL THEN NULL ELSE json_build_object('menuItemId', oi.menu_item_id, 'name', oi.name, 'quantity', oi.quantity, 'price', oi.price::float8, 'total', oi.total::float8, 'ingredients', COALESCE(oi.ingredients, '[]'::jsonb)) END AS line FROM orders o LEFT JOIN order_items oi ON oi.order_id = o.id`;

@Injectable()
export class OrdersStoreService {
  private readonly logger = new Logger(OrdersStoreService.name);
  private cleanupInterval?: NodeJS.Timeout;
  private cleanupInProgress?: Promise<void>;

  constructor(private readonly database: DatabaseService) {}

  onModuleInit() {
    void this.cleanupExpiredOrders().catch((error: unknown) => {
      this.logCleanupError(error);
    });
    this.cleanupInterval = setInterval(
      () => {
        void this.cleanupExpiredOrders().catch((error: unknown) => {
          this.logCleanupError(error);
        });
      },
      24 * 60 * 60 * 1000,
    );
    this.cleanupInterval.unref();
  }
  onModuleDestroy() {
    if (this.cleanupInterval) clearInterval(this.cleanupInterval);
  }

  //danh sách đơn hàng
  async listOrders(period: OrderPeriod = 'month', scope: BranchScope) {
    await this.cleanupExpiredOrders();
    const periodFilter: Record<OrderPeriod, string> = {
      today:
        "o.created_at >= CURRENT_DATE AND o.created_at < CURRENT_DATE + INTERVAL '1 day'",
      week: "o.created_at >= NOW() - INTERVAL '7 days'",
      month: "o.created_at >= date_trunc('month', CURRENT_DATE)",
    };
    const result = await this.database.query<OrderRow>(
      `${orderQuery} WHERE o.branch_id = $1 AND ${periodFilter[period]}`,
      [scope.branchId],
    );
    return groupOrders(result.rows);
  }

  async getOrder(id: string, scope: BranchScope) {
    const result = await this.database.query<OrderRow>(
      `${orderQuery} WHERE o.id = $1 AND o.branch_id = $2`,
      [id, scope.branchId],
    );
    return groupOrders(result.rows)[0];
  }

  async getOrderReceipt(id: string, scope: BranchScope): Promise<OrderReceipt> {
    const order = await this.getOrder(id, scope);
    if (!order) throw new NotFoundException('Không tìm thấy đơn hàng');

    const branchResult = await this.database.query<{
      id: string;
      code: string;
      name: string;
      address: string;
      phone: string;
    }>(
      'SELECT id, code, name, address, phone FROM branches WHERE id = $1 LIMIT 1',
      [scope.branchId],
    );
    const branch = branchResult.rows[0];

    return {
      paperWidthMm: 80,
      storeName: 'BÚN ĐẬU CHÚ BÉO',
      title: 'HÓA ĐƠN BÁN HÀNG',
      ...(branch ? { branch } : {}),
      order: {
        id: order.id,
        code: order.code,
        createdAt: order.createdAt,
        orderType: order.orderType,
        table: order.table,
        customerCount: order.customerCount,
        ...(order.note ? { note: order.note } : {}),
        items: order.lines.map((line) => ({
          name: line.name,
          quantity: line.quantity,
          unitPrice: line.price,
          amount: line.total,
        })),
        subtotal: order.subtotal,
        serviceFee: order.serviceFee,
        total: order.total,
      },
    };
  }

  private cleanupExpiredOrders(): Promise<void> {
    if (this.cleanupInProgress) return this.cleanupInProgress;
    this.cleanupInProgress = this.database
      .transaction(async (client) => {
        await client.query(
          `DELETE FROM order_items
           WHERE order_id IN (
             SELECT id FROM orders
             WHERE created_at < date_trunc('month', CURRENT_DATE)
           )`,
        );
        await client.query(
          "DELETE FROM orders WHERE created_at < date_trunc('month', CURRENT_DATE)",
        );
      })
      .then(() => undefined)
      .finally(() => {
        this.cleanupInProgress = undefined;
      });
    return this.cleanupInProgress;
  }
  private logCleanupError(error: unknown) {
    this.logger.error(
      'Không thể xóa đơn hàng của tháng trước',
      error instanceof Error ? error.stack : String(error),
    );
  }

  //tạo đơn hàng mới
  async createOrder(
    input: CreateOrderInput,
    createdBy: string,
    scope: BranchScope,
  ) {
    const id = randomUUID();
    const serviceFee = input.serviceFee;
    const menuItemIds = [
      ...new Set(input.lines.map((line) => line.menuItemId)),
    ];
    return this.database.transaction(async (client) => {
      const menuResult = await client.query<{
        id: string;
        name: string;
        price: number;
        active: boolean;
      }>(
        'SELECT id, name, price::float8 AS price, active FROM menu_items WHERE id = ANY($1) AND branch_id = $2 ORDER BY id FOR UPDATE',
        [menuItemIds, scope.branchId],
      );
      const menuItems = new Map(menuResult.rows.map((item) => [item.id, item]));
      if (menuItems.size !== menuItemIds.length)
        throw new NotFoundException(
          'Không tìm thấy món trong đơn hàng của chi nhánh này',
        );
      for (const item of menuItems.values())
        if (!item.active)
          throw new ConflictException(`Món "${item.name}" hiện không khả dụng`);
      const recipeResult = await client.query<{
        menuItemId: string;
        ingredientId: string;
        amount: number;
      }>(
        'SELECT menu_item_id AS "menuItemId", ingredient_id AS "ingredientId", amount::float8 AS amount FROM menu_item_ingredients WHERE menu_item_id = ANY($1)',
        [menuItemIds],
      );
      const recipeByMenuItem = new Map<
        string,
        Array<{ ingredientId: string; amount: number }>
      >();
      for (const row of recipeResult.rows) {
        const list = recipeByMenuItem.get(row.menuItemId) ?? [];
        list.push({
          ingredientId: row.ingredientId,
          amount: Number(row.amount),
        });
        recipeByMenuItem.set(row.menuItemId, list);
      }

      const resolvedLines = input.lines.map((line) => {
        const recipe = recipeByMenuItem.get(line.menuItemId);
        if (recipe && recipe.length > 0) {
          return {
            menuItemId: line.menuItemId,
            quantity: line.quantity,
            ingredients: recipe.map((item) => ({
              ingredientId: item.ingredientId,
              name: '',
              amount: roundQuantity(item.amount * line.quantity),
            })),
          };
        }
        return {
          menuItemId: line.menuItemId,
          quantity: line.quantity,
          ingredients: (line.ingredients ?? []).map((item) => ({
            ingredientId: item.ingredientId,
            name: item.name,
            amount: roundQuantity(item.amount),
          })),
        };
      });

      const ingredientIds = [
        ...new Set(
          resolvedLines.flatMap((line) =>
            line.ingredients.map((ingredient) => ingredient.ingredientId),
          ),
        ),
      ];
      const ingredientInfo = new Map<
        string,
        { name: string; unit: string; quantity: number }
      >();
      if (ingredientIds.length > 0) {
        const ingredientResult = await client.query<{
          id: string;
          name: string;
          unit: string;
          quantity: number;
        }>(
          'SELECT id, name, unit, quantity::float8 AS quantity FROM inventory WHERE id = ANY($1) AND branch_id = $2 ORDER BY id FOR UPDATE',
          [ingredientIds, scope.branchId],
        );
        for (const ingredient of ingredientResult.rows) {
          ingredientInfo.set(ingredient.id, {
            name: ingredient.name,
            unit: ingredient.unit,
            quantity: Number(ingredient.quantity),
          });
        }
        if (ingredientInfo.size !== ingredientIds.length)
          throw new NotFoundException(
            'Không tìm thấy nguyên liệu trong kho của chi nhánh này',
          );
      }

      const ingredientDemand = new Map<string, number>();
      for (const line of resolvedLines)
        for (const ingredient of line.ingredients)
          ingredientDemand.set(
            ingredient.ingredientId,
            roundQuantity(
              (ingredientDemand.get(ingredient.ingredientId) ?? 0) +
                ingredient.amount,
            ),
          );
      for (const [ingredientId, amount] of ingredientDemand) {
        const info = ingredientInfo.get(ingredientId);
        const available = info?.quantity ?? 0;
        if (available < amount)
          throw new ConflictException(
            `Không đủ tồn kho nguyên liệu "${info?.name ?? ingredientId}" tại chi nhánh (cần ${amount} ${info?.unit ?? ''}, còn ${available} ${info?.unit ?? ''})`.trim(),
          );
      }
      const lines: OrderItem[] = resolvedLines.map((line) => {
        const menuItem = menuItems.get(line.menuItemId)!;
        return {
          menuItemId: line.menuItemId,
          name: menuItem.name,
          price: Number(menuItem.price),
          quantity: line.quantity,
          total: Number(menuItem.price) * line.quantity,
          ingredients: line.ingredients.map((ingredient) => ({
            ingredientId: ingredient.ingredientId,
            name:
              ingredientInfo.get(ingredient.ingredientId)?.name ||
              ingredient.name.trim() ||
              ingredient.ingredientId,
            amount: ingredient.amount,
          })),
        };
      });
      const subtotal = lines.reduce(
        (sum, line) => sum + line.price * line.quantity,
        0,
      );
      for (const [ingredientId, amount] of ingredientDemand) {
        const deductResult = await client.query(
          'UPDATE inventory SET quantity = quantity - $2, updated_at = NOW() WHERE id = $1 AND branch_id = $3 AND quantity >= $2',
          [ingredientId, amount, scope.branchId],
        );
        if (!deductResult.rowCount) {
          const info = ingredientInfo.get(ingredientId);
          throw new ConflictException(
            `Không đủ tồn kho nguyên liệu "${info?.name ?? ingredientId}" tại chi nhánh`,
          );
        }
      }

      const code = 'HD' + '-' + id.split('-')[3];
      await client.query(
        'INSERT INTO orders (id, branch_id, code, table_name, order_type, customer_count, total, service_fee, status, note, inventory_deducted, created_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW())',
        [
          id,
          scope.branchId,
          code,
          input.table,
          input.orderType,
          input.customerCount,
          subtotal + serviceFee,
          serviceFee,
          'PENDING',
          input.note ?? null,
          true,
          createdBy,
        ],
      );
      for (const line of lines)
        await client.query(
          'INSERT INTO order_items (order_id, menu_item_id, name, quantity, price, total, ingredients) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)',
          [
            id,
            line.menuItemId,
            line.name,
            line.quantity,
            line.price,
            line.total,
            JSON.stringify(line.ingredients),
          ],
        );

      const created = await client.query<OrderRow>(
        `${orderQuery} WHERE o.id = $1 AND o.branch_id = $2`,
        [id, scope.branchId],
      );
      return groupOrders(created.rows)[0];
    });
  }
  //cập nhật trạng thái đơn hàng
  async updateOrderStatus(id: string, status: OrderStatus, scope: BranchScope) {
    return this.database.transaction(async (client) => {
      const result = await client.query<Order>(
        'SELECT id, status FROM orders WHERE id = $1 AND branch_id = $2 FOR UPDATE',
        [id, scope.branchId],
      );
      const order = result.rows[0];
      if (!order) return undefined;
      if (order.status === 'CANCELLED' || order.status === 'COMPLETED') {
        throw new ConflictException('Không thể thay đổi đơn đã kết thúc');
      }
      const allowedNext = ALLOWED_ORDER_TRANSITIONS[order.status] ?? [];
      if (!allowedNext.includes(status)) {
        throw new ConflictException(
          `Không thể chuyển trạng thái đơn từ "${order.status}" sang "${status}". Quy trình hợp lệ: PENDING -> CONFIRMED -> PROCESSING -> COMPLETED`,
        );
      }
      if (status === 'CANCELLED') {
        const lines = await client.query<{
          menu_item_id: string;
          quantity: number;
          ingredients: OrderIngredient[];
        }>(
          'SELECT menu_item_id, quantity, ingredients FROM order_items WHERE order_id = $1',
          [id],
        );
        for (const line of lines.rows) {
          for (const ingredient of line.ingredients) {
            await client.query(
              'UPDATE inventory SET quantity = quantity + $2, updated_at = NOW() WHERE id = $1 AND branch_id = $3',
              [ingredient.ingredientId, ingredient.amount, scope.branchId],
            );
          }
        }
      }
      await client.query(
        "UPDATE orders SET status = $2, updated_at = NOW(), completed_at = CASE WHEN $2 = 'COMPLETED' THEN NOW() ELSE completed_at END, cancelled_at = CASE WHEN $2 = 'CANCELLED' THEN NOW() ELSE cancelled_at END WHERE id = $1 AND branch_id = $3",
        [id, status, scope.branchId],
      );
      const updated = await client.query<OrderRow>(
        `${orderQuery} WHERE o.id = $1 AND o.branch_id = $2`,
        [id, scope.branchId],
      );
      return groupOrders(updated.rows)[0];
    });
  }
  //cập nhật thống kê doanh thu
  async revenue(
    from: string | undefined,
    to: string | undefined,
    scope: BranchScope,
  ) {
    const result = await this.database.query<OrderRow>(
      `${orderQuery} WHERE o.branch_id = $1 AND o.status = 'COMPLETED' AND ($2::date IS NULL OR o.created_at >= $2::date) AND ($3::date IS NULL OR o.created_at < ($3::date + INTERVAL '1 day'))`,
      [scope.branchId, from ?? null, to ?? null],
    );
    const orders = groupOrders(result.rows);
    return {
      branchId: scope.branchId,
      from: from ?? null,
      to: to ?? null,
      orderCount: orders.length,
      revenue: orders.reduce((sum, order) => sum + order.total, 0),
      orders,
    };
  }

  async bestSelling(
    from: string | undefined,
    to: string | undefined,
    scope: BranchScope,
    limit = 5,
  ) {
    const result = await this.database.query<{
      menuItemId: string;
      name: string;
      category: string | null;
      image: string | null;
      price: number | null;
      quantitySold: number;
      revenue: number;
    }>(
      `SELECT oi.menu_item_id AS "menuItemId",
              MAX(oi.name) AS name,
              MAX(m.category) AS category,
              MAX(m.image) AS image,
              MAX(m.price)::float8 AS price,
              SUM(oi.quantity)::int AS "quantitySold",
              SUM(oi.total)::float8 AS revenue
       FROM orders o
       JOIN order_items oi ON oi.order_id = o.id
       LEFT JOIN menu_items m ON m.id::text = oi.menu_item_id::text AND m.branch_id = o.branch_id
       WHERE o.branch_id = $1
         AND o.status = 'COMPLETED'
         AND oi.menu_item_id IS NOT NULL
         AND ($2::date IS NULL OR (o.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= $2::date)
         AND ($3::date IS NULL OR (o.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date <= $3::date)
       GROUP BY oi.menu_item_id
       ORDER BY SUM(oi.quantity) DESC, SUM(oi.total) DESC, MAX(oi.name) ASC
       LIMIT $4`,
      [scope.branchId, from ?? null, to ?? null, limit],
    );
    const totalSold = result.rows.reduce(
      (sum, row) => sum + Number(row.quantitySold ?? 0),
      0,
    );
    return result.rows.map((row) => ({
      menuItemId: row.menuItemId,
      name: row.name,
      category: row.category ?? null,
      image: row.image ?? null,
      price: row.price === null ? null : Number(row.price),
      quantitySold: Number(row.quantitySold ?? 0),
      revenue: Number(row.revenue ?? 0),
      percentage:
        totalSold > 0
          ? Math.round((Number(row.quantitySold ?? 0) / totalSold) * 10000) /
            100
          : 0,
    }));
  }
}

function groupOrders(rows: OrderRow[]) {
  const orders = new Map<string, Order>();
  for (const row of rows) {
    const order = orders.get(row.id) ?? {
      id: row.id,
      ...(row.branchId ? { branchId: row.branchId } : {}),
      code: 'HD' + '-' + row.id.split('-')[3],
      table: row.table,
      orderType: row.orderType,
      lines: [],
      customerCount: row.customerCount ?? 0,
      note: row.note ?? undefined,
      subtotal: Number(row.subtotal),
      serviceFee: Number(row.serviceFee),
      total: Number(row.total),
      status: row.status,
      inventoryDeducted: row.inventoryDeducted,
      createdBy: row.createdBy,
      createdAt: new Date(row.createdAt).toISOString(),
      completedAt: row.completedAt
        ? new Date(row.completedAt).toISOString()
        : undefined,
      cancelledAt: row.cancelledAt
        ? new Date(row.cancelledAt).toISOString()
        : undefined,
    };
    if (row.line?.menuItemId) order.lines.push(row.line);
    orders.set(row.id, order);
  }
  return [...orders.values()];
}

function roundQuantity(value: number) {
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
}
