import { BadRequestException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../shared/database.service';
import { TenantScope } from '../../shared/tenant-context';

export interface MenuIngredient {
  ingredient_id: string;
  amount: number;
  quantity: number;
}
export interface MenuIngredientInput {
  ingredient_id: string;
  amount: number;
}
export interface MenuItem {
  id: string;
  branchId?: string;
  name: string;
  price: number;
  created_at: string;
  category: string | null;
  description: string | null;
  image: string | null;
  menu_item_ingredients: MenuIngredient[];
  active: boolean;
}
type MenuRow = Omit<MenuItem, 'menu_item_ingredients'> & {
  ingredient_id?: string;
  amount?: number;
  quantity?: number;
};
export interface MenuInput {
  name: string;
  price: number;
  category?: string | null;
  description?: string | null;
  image?: string | null;
  active?: boolean;
  ingredients?: MenuIngredientInput[];
}
const menuQuery = `SELECT m.id, m.branch_id AS "branchId", m.name, m.price::float8, m.category, m.description, m.image, m.created_at, m.active, mi.ingredient_id, mi.amount::float8, COALESCE(i.quantity, 0)::float8 AS quantity FROM menu_items m LEFT JOIN menu_item_ingredients mi ON mi.menu_item_id = m.id LEFT JOIN inventory i ON i.id = mi.ingredient_id AND i.tenant_id = m.tenant_id AND i.branch_id = m.branch_id`;

@Injectable()
export class MenuStoreService {
  constructor(private readonly database: DatabaseService) {}

  async listMenuItems(scope: TenantScope, active?: boolean) {
    const result = await this.database.query<MenuRow>(
      `${menuQuery} WHERE m.tenant_id = $1 AND m.branch_id = $2 ORDER BY m.name`,
      [scope.tenantId, scope.branchId],
    );
    const items = groupMenuItems(result.rows);
    if (active === undefined) return items;
    return items.filter((item) => item.active === active);
  }

  //Lấy danh sách thông tin món ăn theo ID
  async getMenuItem(id: string, scope: TenantScope) {
    const result = await this.database.query<MenuRow>(
      `${menuQuery} WHERE m.id = $1 AND m.tenant_id = $2 AND m.branch_id = $3`,
      [id, scope.tenantId, scope.branchId],
    );
    return groupMenuItems(result.rows)[0];
  }

  //Tạo món ăn mới
  async createMenuItem(input: MenuInput, scope: TenantScope) {
    const id = randomUUID();
    return this.database.transaction(async (client) => {
      await client.query(
        'INSERT INTO menu_items (id, tenant_id, branch_id, name, price, category, description, image, active) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
        [
          id,
          scope.tenantId,
          scope.branchId,
          input.name,
          input.price,
          input.category ?? null,
          input.description ?? null,
          input.image ?? null,
          input.active ?? true,
        ],
      );
      await replaceIngredients(client, id, input.ingredients ?? [], scope);
      return getMenuItemWithClient(client, id, scope);
    });
  }

  //Cập nhật thông tin món ăn
  async updateMenuItem(
    id: string,
    input: Partial<MenuInput>,
    scope: TenantScope,
  ) {
    return this.database.transaction(async (client) => {
      const fields: string[] = [];
      const values: unknown[] = [];
      const setField = (column: string, value: unknown) => {
        fields.push(`${column} = $${values.length + 1}`);
        values.push(value);
      };
      if (input.name !== undefined) setField('name', input.name);
      if (input.price !== undefined) setField('price', input.price);
      if (input.category !== undefined)
        setField('category', input.category ?? null);
      if (input.description !== undefined)
        setField('description', input.description ?? null);
      if (input.image !== undefined) setField('image', input.image ?? null);
      if (input.active !== undefined) setField('active', input.active);
      if (fields.length) {
        values.push(id, scope.tenantId, scope.branchId);
        const result = await client.query(
          `UPDATE menu_items SET ${fields.join(', ')} WHERE id = $${values.length - 2} AND tenant_id = $${values.length - 1} AND branch_id = $${values.length}`,
          values,
        );
        if (!result.rowCount) return undefined;
      } else {
        const result = await client.query(
          'SELECT id FROM menu_items WHERE id = $1 AND tenant_id = $2 AND branch_id = $3',
          [id, scope.tenantId, scope.branchId],
        );
        if (!result.rowCount) return undefined;
      }
      if (input.ingredients !== undefined)
        await replaceIngredients(client, id, input.ingredients, scope);
      return getMenuItemWithClient(client, id, scope);
    });
  }

  //Xóa món ăn
  async deleteMenuItem(id: string, scope: TenantScope) {
    const result = await this.database.query(
      'DELETE FROM menu_items WHERE id = $1 AND tenant_id = $2 AND branch_id = $3 RETURNING id',
      [id, scope.tenantId, scope.branchId],
    );
    return result.rowCount ? true : false;
  }
}

async function getMenuItemWithClient(
  client: PoolClient,
  id: string,
  scope: TenantScope,
) {
  const result = await client.query<MenuRow>(
    `${menuQuery} WHERE m.id = $1 AND m.tenant_id = $2 AND m.branch_id = $3`,
    [id, scope.tenantId, scope.branchId],
  );
  return groupMenuItems(result.rows)[0];
}

async function replaceIngredients(
  client: PoolClient,
  menuItemId: string,
  ingredients: MenuIngredientInput[],
  scope: TenantScope,
) {
  await client.query(
    'DELETE FROM menu_item_ingredients WHERE menu_item_id = $1',
    [menuItemId],
  );
  if (!ingredients.length) return;

  const ingredientIds = [
    ...new Set(ingredients.map((item) => item.ingredient_id)),
  ];
  const inventoryResult = await client.query<{ id: string }>(
    'SELECT id FROM inventory WHERE id = ANY($1) AND tenant_id = $2 AND branch_id = $3',
    [ingredientIds, scope.tenantId, scope.branchId],
  );
  const existingIds = new Set(inventoryResult.rows.map((row) => row.id));
  const missingIds = ingredientIds.filter((id) => !existingIds.has(id));
  if (missingIds.length) {
    throw new BadRequestException(
      `Nguyên liệu không tồn tại trong kho của chi nhánh này (ID: ${missingIds.join(', ')})`,
    );
  }

  for (const ingredient of ingredients)
    await client.query(
      'INSERT INTO menu_item_ingredients (menu_item_id, ingredient_id, amount) VALUES ($1, $2, $3)',
      [menuItemId, ingredient.ingredient_id, ingredient.amount],
    );
}

function groupMenuItems(rows: MenuRow[]) {
  const items = new Map<string, MenuItem>();
  for (const row of rows) {
    const item = items.get(row.id) ?? {
      id: row.id,
      ...(row.branchId ? { branchId: row.branchId } : {}),
      name: row.name,
      price: Number(row.price),
      created_at: new Date(row.created_at).toISOString(),
      category: row.category ?? null,
      description: row.description ?? null,
      image: row.image ?? null,
      menu_item_ingredients: [],
      active: row.active,
    };
    if (row.ingredient_id) {
      item.menu_item_ingredients.push({
        ingredient_id: row.ingredient_id,
        amount: Number(row.amount),
        quantity: Number(row.quantity),
      });
    }
    items.set(row.id, item);
  }
  return [...items.values()].map((item) => {
    item.active =
      item.active &&
      item.menu_item_ingredients.every(
        (ingredient) => ingredient.quantity >= ingredient.amount,
      );
    return item;
  });
}
