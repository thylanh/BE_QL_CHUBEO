import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';
import { BranchScope } from '../../shared/branch-context';
import { DatabaseService } from '../../shared/database.service';

export interface MenuItem {
  id: string;
  branchId?: string;
  name: string;
  price: number;
  created_at: string;
  category: string | null;
  description: string | null;
  image: string | null;
  active: boolean;
}
type MenuRow = Omit<MenuItem, 'created_at'> & {
  created_at: Date | string;
};
export interface MenuInput {
  name: string;
  price: number;
  category?: string | null;
  description?: string | null;
  image?: string | null;
  active?: boolean;
}
const menuQuery = `SELECT m.id, m.branch_id AS "branchId", m.name, m.price::float8 AS price, m.category, m.description, m.image, m.created_at, m.active FROM menu_items m`;

@Injectable()
export class MenuStoreService {
  constructor(private readonly database: DatabaseService) {}

  async listMenuItems(scope: BranchScope, active?: boolean) {
    const result = await this.database.query<MenuRow>(
      `${menuQuery} WHERE m.branch_id = $1 ORDER BY m.name`,
      [scope.branchId],
    );
    const items = result.rows.map(normalizeMenuItem);
    if (active === undefined) return items;
    return items.filter((item) => item.active === active);
  }

  //Lấy danh sách thông tin món ăn theo ID
  async getMenuItem(id: string, scope: BranchScope) {
    const result = await this.database.query<MenuRow>(
      `${menuQuery} WHERE m.id = $1 AND m.branch_id = $2`,
      [id, scope.branchId],
    );
    return result.rows[0] ? normalizeMenuItem(result.rows[0]) : undefined;
  }

  //Tạo món ăn mới
  async createMenuItem(input: MenuInput, scope: BranchScope) {
    const id = randomUUID();
    return this.database.transaction(async (client) => {
      await client.query(
        'INSERT INTO menu_items (id, branch_id, name, price, category, description, image, active) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [
          id,
          scope.branchId,
          input.name,
          input.price,
          input.category ?? null,
          input.description ?? null,
          input.image ?? null,
          input.active ?? true,
        ],
      );
      return getMenuItemWithClient(client, id, scope);
    });
  }

  //Cập nhật thông tin món ăn
  async updateMenuItem(
    id: string,
    input: Partial<MenuInput>,
    scope: BranchScope,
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
        values.push(id, scope.branchId);
        const result = await client.query(
          `UPDATE menu_items SET ${fields.join(', ')} WHERE id = $${values.length - 1} AND branch_id = $${values.length}`,
          values,
        );
        if (!result.rowCount) return undefined;
      } else {
        const result = await client.query(
          'SELECT id FROM menu_items WHERE id = $1 AND branch_id = $2',
          [id, scope.branchId],
        );
        if (!result.rowCount) return undefined;
      }
      return getMenuItemWithClient(client, id, scope);
    });
  }

  //Xóa món ăn
  async deleteMenuItem(id: string, scope: BranchScope) {
    return this.database.transaction(async (client) => {
      const existing = await client.query<{ id: string }>(
        'SELECT id FROM menu_items WHERE id = $1 AND branch_id = $2',
        [id, scope.branchId],
      );
      if (!existing.rowCount) return false;
      const recipeTable = await client.query<{ exists: boolean }>(
        "SELECT to_regclass('menu_item_ingredients') IS NOT NULL AS exists",
      );
      if (recipeTable.rows[0]?.exists) {
        await client.query(
          'DELETE FROM menu_item_ingredients WHERE menu_item_id = $1',
          [id],
        );
      }
      const result = await client.query(
        'DELETE FROM menu_items WHERE id = $1 AND branch_id = $2 RETURNING id',
        [id, scope.branchId],
      );
      return Boolean(result.rowCount);
    });
  }
}

async function getMenuItemWithClient(
  client: PoolClient,
  id: string,
  scope: BranchScope,
) {
  const result = await client.query<MenuRow>(
    `${menuQuery} WHERE m.id = $1 AND m.branch_id = $2`,
    [id, scope.branchId],
  );
  return result.rows[0] ? normalizeMenuItem(result.rows[0]) : undefined;
}

function normalizeMenuItem(row: MenuRow): MenuItem {
  return {
    id: row.id,
    ...(row.branchId ? { branchId: row.branchId } : {}),
    name: row.name,
    price: Number(row.price),
    created_at: new Date(row.created_at).toISOString(),
    category: row.category ?? null,
    description: row.description ?? null,
    image: row.image ?? null,
    active: Boolean(row.active),
  };
}
