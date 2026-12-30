import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { PoolClient } from 'pg';
import { BranchScope } from '../../shared/branch-context';
import { DatabaseService } from '../../shared/database.service';
import { OrdersStoreService } from '../orders/orders.service';
import {
  BranchMenuLookupItem,
  matchGrabDishToMenu,
  ParsedGrabWebhookPayload,
  parseGrabWebhookPayload,
  removeDiacritics,
} from './grabfood.parser';

export type GrabFoodDefaultStatus = 'CONFIRMED' | 'PENDING';

export interface GrabFoodBranchConfig {
  branchId: string;
  enabled: boolean;
  merchantId: string | null;
  clientId: string | null;
  hasClientSecret: boolean;
  webhookToken: string;
  defaultStatus: GrabFoodDefaultStatus;
  autoSyncMenu: boolean;
  totalSyncedOrders: number;
  lastOrderAt: string | null;
  updatedAt: string;
}

export interface UpdateGrabFoodConfigInput {
  enabled?: boolean;
  merchantId?: string | null;
  clientId?: string | null;
  clientSecret?: string | null;
  defaultStatus?: GrabFoodDefaultStatus;
  autoSyncMenu?: boolean;
}

export interface GrabFoodWebhookLogItem {
  id: string;
  branchId: string;
  externalOrderId: string;
  orderId: string | null;
  orderCode: string | null;
  source: string;
  status: string;
  errorMessage: string | null;
  createdAt: string;
}

export interface SimulateGrabOrderInput {
  customerName?: string;
  note?: string;
  rawNotificationText?: string;
  items?: Array<{
    name: string;
    quantity: number;
    price?: number;
  }>;
}

interface GrabConfigDbRow {
  branchId: string;
  enabled: boolean;
  merchantId: string | null;
  clientId: string | null;
  clientSecret: string | null;
  webhookToken: string;
  defaultStatus: GrabFoodDefaultStatus;
  autoSyncMenu: boolean;
  updatedAt: Date | string;
}

function generateWebhookToken(): string {
  return `gf_${randomBytes(16).toString('hex')}`;
}

@Injectable()
export class GrabFoodService implements OnModuleInit {
  private readonly logger = new Logger(GrabFoodService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly ordersStore: OrdersStoreService,
  ) {}

  async onModuleInit() {
    try {
      await this.ensureTables();
    } catch (error) {
      this.logger.warn(
        `Không thể khởi tạo bảng tích hợp GrabFood: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async ensureTables() {
    await this.database.query(`
      CREATE TABLE IF NOT EXISTS grabfood_configs (
        branch_id TEXT PRIMARY KEY,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        merchant_id TEXT,
        client_id TEXT,
        client_secret TEXT,
        webhook_token TEXT NOT NULL,
        default_status TEXT NOT NULL DEFAULT 'CONFIRMED' CHECK (default_status IN ('CONFIRMED', 'PENDING')),
        auto_sync_menu BOOLEAN NOT NULL DEFAULT TRUE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await this.database.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS grabfood_configs_webhook_token_idx
        ON grabfood_configs (webhook_token)
    `);
    await this.database.query(`
      CREATE TABLE IF NOT EXISTS grabfood_webhook_logs (
        id TEXT PRIMARY KEY,
        branch_id TEXT NOT NULL,
        external_order_id TEXT NOT NULL,
        order_id TEXT,
        order_code TEXT,
        source TEXT NOT NULL DEFAULT 'partner_api',
        raw_payload JSONB,
        status TEXT NOT NULL,
        error_message TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await this.database.query(`
      CREATE INDEX IF NOT EXISTS grabfood_webhook_logs_branch_created_idx
        ON grabfood_webhook_logs (branch_id, created_at DESC)
    `);
  }

  private async getOrCreateConfigRow(
    branchId: string,
  ): Promise<GrabConfigDbRow> {
    await this.ensureTables();
    const existing = await this.database.query<GrabConfigDbRow>(
      `SELECT branch_id AS "branchId",
              enabled,
              merchant_id AS "merchantId",
              client_id AS "clientId",
              client_secret AS "clientSecret",
              webhook_token AS "webhookToken",
              default_status AS "defaultStatus",
              auto_sync_menu AS "autoSyncMenu",
              updated_at AS "updatedAt"
       FROM grabfood_configs
       WHERE branch_id = $1
       LIMIT 1`,
      [branchId],
    );
    if (existing.rows[0]) return existing.rows[0];

    const token = generateWebhookToken();
    const inserted = await this.database.query<GrabConfigDbRow>(
      `INSERT INTO grabfood_configs (
         branch_id, enabled, webhook_token, default_status, auto_sync_menu, updated_at
       )
       VALUES ($1, TRUE, $2, 'CONFIRMED', TRUE, NOW())
       ON CONFLICT (branch_id) DO UPDATE SET branch_id = EXCLUDED.branch_id
       RETURNING branch_id AS "branchId",
                 enabled,
                 merchant_id AS "merchantId",
                 client_id AS "clientId",
                 client_secret AS "clientSecret",
                 webhook_token AS "webhookToken",
                 default_status AS "defaultStatus",
                 auto_sync_menu AS "autoSyncMenu",
                 updated_at AS "updatedAt"`,
      [branchId, token],
    );
    return inserted.rows[0];
  }

  async getConfig(scope: BranchScope): Promise<GrabFoodBranchConfig> {
    const row = await this.getOrCreateConfigRow(scope.branchId);
    const statsRes = await this.database.query<{
      totalSyncedOrders: number | string;
      lastOrderAt: Date | string | null;
    }>(
      `SELECT COUNT(*) FILTER (WHERE status = 'CREATED')::int AS "totalSyncedOrders",
              MAX(created_at) FILTER (WHERE status = 'CREATED') AS "lastOrderAt"
       FROM grabfood_webhook_logs
       WHERE branch_id = $1`,
      [scope.branchId],
    );
    const stats = statsRes.rows[0];
    return {
      branchId: row.branchId,
      enabled: Boolean(row.enabled),
      merchantId: row.merchantId ?? null,
      clientId: row.clientId ?? null,
      hasClientSecret: Boolean(row.clientSecret && row.clientSecret.trim()),
      webhookToken: row.webhookToken,
      defaultStatus: row.defaultStatus || 'CONFIRMED',
      autoSyncMenu: Boolean(row.autoSyncMenu),
      totalSyncedOrders: Number(stats?.totalSyncedOrders ?? 0),
      lastOrderAt: stats?.lastOrderAt
        ? new Date(stats.lastOrderAt).toISOString()
        : null,
      updatedAt: new Date(row.updatedAt).toISOString(),
    };
  }

  async updateConfig(
    input: UpdateGrabFoodConfigInput,
    scope: BranchScope,
  ): Promise<GrabFoodBranchConfig> {
    const current = await this.getOrCreateConfigRow(scope.branchId);

    const enabled =
      input.enabled === undefined ? current.enabled : Boolean(input.enabled);
    const merchantId =
      input.merchantId === undefined
        ? current.merchantId
        : input.merchantId?.trim() || null;
    const clientId =
      input.clientId === undefined
        ? current.clientId
        : input.clientId?.trim() || null;
    const clientSecret =
      input.clientSecret === undefined
        ? current.clientSecret
        : input.clientSecret === ''
          ? null
          : input.clientSecret?.trim() || null;
    const defaultStatus: GrabFoodDefaultStatus =
      input.defaultStatus === 'PENDING' || input.defaultStatus === 'CONFIRMED'
        ? input.defaultStatus
        : current.defaultStatus;
    const autoSyncMenu =
      input.autoSyncMenu === undefined
        ? current.autoSyncMenu
        : Boolean(input.autoSyncMenu);

    if (merchantId) {
      const conflict = await this.database.query<{ branchId: string }>(
        `SELECT branch_id AS "branchId"
         FROM grabfood_configs
         WHERE merchant_id = $1 AND branch_id <> $2
         LIMIT 1`,
        [merchantId, scope.branchId],
      );
      if (conflict.rows[0]) {
        throw new ConflictException(
          `Merchant ID "${merchantId}" đã được gán cho một chi nhánh khác`,
        );
      }
    }

    await this.database.query(
      `UPDATE grabfood_configs
       SET enabled = $2,
           merchant_id = $3,
           client_id = $4,
           client_secret = $5,
           default_status = $6,
           auto_sync_menu = $7,
           updated_at = NOW()
       WHERE branch_id = $1`,
      [
        scope.branchId,
        enabled,
        merchantId,
        clientId,
        clientSecret,
        defaultStatus,
        autoSyncMenu,
      ],
    );

    return this.getConfig(scope);
  }

  async regenerateWebhookToken(
    scope: BranchScope,
  ): Promise<GrabFoodBranchConfig> {
    await this.getOrCreateConfigRow(scope.branchId);
    const nextToken = generateWebhookToken();
    await this.database.query(
      `UPDATE grabfood_configs
       SET webhook_token = $2, updated_at = NOW()
       WHERE branch_id = $1`,
      [scope.branchId, nextToken],
    );
    return this.getConfig(scope);
  }

  async listLogs(
    scope: BranchScope,
    limit = 25,
  ): Promise<GrabFoodWebhookLogItem[]> {
    await this.ensureTables();
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 25));
    const result = await this.database.query<GrabFoodWebhookLogItem>(
      `SELECT id,
              branch_id AS "branchId",
              external_order_id AS "externalOrderId",
              order_id AS "orderId",
              order_code AS "orderCode",
              source,
              status,
              error_message AS "errorMessage",
              created_at AS "createdAt"
       FROM grabfood_webhook_logs
       WHERE branch_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [scope.branchId, safeLimit],
    );
    return result.rows.map((row) => ({
      ...row,
      createdAt: new Date(row.createdAt).toISOString(),
    }));
  }

  async handleIncomingWebhook(options: {
    webhookToken?: string;
    signatureHeader?: string;
    rawBody: Record<string, unknown>;
    explicitBranchId?: string;
    explicitSource?: ParsedGrabWebhookPayload['source'];
    actorUserId?: string;
  }) {
    await this.ensureTables();
    const parsed = parseGrabWebhookPayload(
      options.rawBody,
      options.explicitSource,
    );

    // 1. Resolve target branch config by webhookToken -> explicitBranchId -> merchantID
    let configRow: GrabConfigDbRow | undefined;

    if (options.webhookToken) {
      const byToken = await this.database.query<GrabConfigDbRow>(
        `SELECT branch_id AS "branchId", enabled, merchant_id AS "merchantId",
                client_id AS "clientId", client_secret AS "clientSecret",
                webhook_token AS "webhookToken", default_status AS "defaultStatus",
                auto_sync_menu AS "autoSyncMenu", updated_at AS "updatedAt"
         FROM grabfood_configs
         WHERE webhook_token = $1
         LIMIT 1`,
        [options.webhookToken.trim()],
      );
      configRow = byToken.rows[0];
      if (!configRow) {
        throw new ForbiddenException('Webhook token GrabFood không hợp lệ');
      }
    } else if (options.explicitBranchId) {
      configRow = await this.getOrCreateConfigRow(options.explicitBranchId);
    } else if (parsed.merchantId) {
      const byMerchant = await this.database.query<GrabConfigDbRow>(
        `SELECT branch_id AS "branchId", enabled, merchant_id AS "merchantId",
                client_id AS "clientId", client_secret AS "clientSecret",
                webhook_token AS "webhookToken", default_status AS "defaultStatus",
                auto_sync_menu AS "autoSyncMenu", updated_at AS "updatedAt"
         FROM grabfood_configs
         WHERE merchant_id = $1
         LIMIT 1`,
        [parsed.merchantId],
      );
      configRow = byMerchant.rows[0];
    }

    if (!configRow) {
      // Fallback to headquarters branch if single-merchant webhook has not mapped merchantId yet
      const hqBranch = await this.database.query<{ id: string }>(
        `SELECT id FROM branches WHERE status = 'ACTIVE' ORDER BY is_headquarters DESC, created_at ASC LIMIT 1`,
      );
      if (!hqBranch.rows[0]) {
        throw new NotFoundException(
          'Không tìm thấy chi nhánh khớp với đơn GrabFood',
        );
      }
      configRow = await this.getOrCreateConfigRow(hqBranch.rows[0].id);
    }

    if (!configRow.enabled && options.explicitSource !== 'simulator') {
      throw new ConflictException(
        'Tích hợp tự động nhận đơn GrabFood đang tạm tắt cho chi nhánh này',
      );
    }

    // 2. Verify HMAC signature if both clientSecret & X-Grab-Signature are present
    if (
      configRow.clientSecret &&
      options.signatureHeader &&
      !options.webhookToken &&
      options.explicitSource !== 'simulator'
    ) {
      const expected = createHmac('sha256', configRow.clientSecret)
        .update(JSON.stringify(options.rawBody))
        .digest('hex');
      const provided = options.signatureHeader.replace(/^sha256=/i, '').trim();
      const expBuf = Buffer.from(expected);
      const provBuf = Buffer.from(provided);
      if (
        expBuf.length !== provBuf.length ||
        !timingSafeEqual(expBuf, provBuf)
      ) {
        throw new ForbiddenException('Chữ ký X-Grab-Signature không hợp lệ');
      }
    }

    const branchId = configRow.branchId;
    const scope: BranchScope = { branchId };

    try {
      return await this.processParsedGrabOrder(
        parsed,
        configRow,
        options.rawBody,
        scope,
        options.actorUserId,
      );
    } catch (error) {
      await this.database.query(
        `INSERT INTO grabfood_webhook_logs (
           id, branch_id, external_order_id, source, raw_payload, status, error_message, created_at
         ) VALUES ($1, $2, $3, $4, $5::jsonb, 'ERROR', $6, NOW())`,
        [
          randomUUID(),
          branchId,
          parsed.externalOrderId,
          parsed.source,
          JSON.stringify(options.rawBody),
          error instanceof Error ? error.message : String(error),
        ],
      );
      throw error;
    }
  }

  private async resolveOrderCreatorUserId(
    client: PoolClient,
    branchId: string,
    actorUserId?: string,
  ): Promise<string> {
    if (actorUserId?.trim()) {
      const direct = await client.query<{ id: string }>(
        `SELECT id FROM users WHERE id = $1 LIMIT 1`,
        [actorUserId.trim()],
      );
      if (direct.rows[0]?.id) {
        return direct.rows[0].id;
      }
    }

    const fallback = await client.query<{ id: string }>(
      `SELECT id
       FROM users
       ORDER BY
         CASE
           WHEN branch_id::text = $1::text AND active = TRUE THEN 0
           WHEN active = TRUE AND role = 'ADMIN' THEN 1
           WHEN branch_id::text = $1::text THEN 2
           WHEN active = TRUE THEN 3
           ELSE 4
         END,
         CASE role
           WHEN 'MANAGER' THEN 0
           WHEN 'ADMIN' THEN 1
           ELSE 2
         END,
         created_at ASC
       LIMIT 1`,
      [branchId],
    );

    if (!fallback.rows[0]?.id) {
      throw new BadRequestException(
        'Hệ thống chưa có tài khoản nhân sự hợp lệ để gán người nhận đơn GrabFood',
      );
    }

    return fallback.rows[0].id;
  }

  private async resolveUniqueGrabOrderCode(
    client: PoolClient,
    preferredCode: string,
    orderId: string,
  ): Promise<string> {
    const baseCode =
      preferredCode.trim() || `GF-${orderId.slice(0, 4).toUpperCase()}`;
    const existing = await client.query<{ code: string }>(
      `SELECT code FROM orders WHERE code = $1 LIMIT 1`,
      [baseCode],
    );
    if (!existing.rows[0]) {
      return baseCode;
    }
    return `${baseCode}-${orderId.replace(/-/g, '').slice(0, 4).toUpperCase()}`;
  }

  private async processParsedGrabOrder(
    parsed: ParsedGrabWebhookPayload,
    config: GrabConfigDbRow,
    rawBody: Record<string, unknown>,
    scope: BranchScope,
    actorUserId?: string,
  ) {
    const branchId = scope.branchId;

    // Check existing order by externalOrderId (idempotency & state updates)
    const existingLog = await this.database.query<{
      orderId: string | null;
      orderCode: string | null;
    }>(
      `SELECT order_id AS "orderId", order_code AS "orderCode"
       FROM grabfood_webhook_logs
       WHERE branch_id = $1
         AND external_order_id = $2
         AND status = 'CREATED'
         AND order_id IS NOT NULL
         AND ($3::boolean = FALSE OR created_at >= NOW() - INTERVAL '18 hours')
       ORDER BY created_at DESC
       LIMIT 1`,
      [
        branchId,
        parsed.externalOrderId,
        parsed.source === 'notification_bridge',
      ],
    );

    if (existingLog.rows[0]?.orderId) {
      const existingOrderId = existingLog.rows[0].orderId;
      if (
        parsed.orderState === 'CANCELLED' ||
        parsed.orderState === 'COMPLETED'
      ) {
        const targetStatus = parsed.orderState;
        await this.database.query(
          `UPDATE orders
           SET status = $2,
               updated_at = NOW(),
               completed_at = CASE WHEN $2 = 'COMPLETED' THEN NOW() ELSE completed_at END,
               cancelled_at = CASE WHEN $2 = 'CANCELLED' THEN NOW() ELSE cancelled_at END
           WHERE id = $1 AND branch_id = $3 AND status NOT IN ('COMPLETED', 'CANCELLED')`,
          [existingOrderId, targetStatus, branchId],
        );
        await this.database.query(
          `INSERT INTO grabfood_webhook_logs (
             id, branch_id, external_order_id, order_id, order_code, source, raw_payload, status, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 'UPDATED', NOW())`,
          [
            randomUUID(),
            branchId,
            parsed.externalOrderId,
            existingOrderId,
            existingLog.rows[0].orderCode,
            parsed.source,
            JSON.stringify(rawBody),
          ],
        );
        const updatedOrder = await this.ordersStore.getOrder(
          existingOrderId,
          scope,
        );
        return {
          status: 'UPDATED',
          duplicate: false,
          order: updatedOrder,
        };
      }

      await this.database.query(
        `INSERT INTO grabfood_webhook_logs (
           id, branch_id, external_order_id, order_id, order_code, source, raw_payload, status, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 'DUPLICATE', NOW())`,
        [
          randomUUID(),
          branchId,
          parsed.externalOrderId,
          existingOrderId,
          existingLog.rows[0].orderCode,
          parsed.source,
          JSON.stringify(rawBody),
        ],
      );
      const existingOrder = await this.ordersStore.getOrder(
        existingOrderId,
        scope,
      );
      return {
        status: 'DUPLICATE',
        duplicate: true,
        order: existingOrder,
      };
    }

    if (parsed.eventType === 'ORDER_STATE' && parsed.items.length === 0) {
      return {
        status: 'IGNORED',
        duplicate: false,
        message: 'Không tìm thấy đơn GrabFood tương ứng để cập nhật trạng thái',
      };
    }

    // Create new GrabFood Order inside transaction
    const createdOrderId = await this.database.transaction(
      async (client: PoolClient) => {
        const menuRes = await client.query<BranchMenuLookupItem>(
          `SELECT id, name, price::float8 AS price, active
           FROM menu_items
           WHERE branch_id = $1
           ORDER BY active DESC, name ASC`,
          [branchId],
        );
        const menuList = [...menuRes.rows];
        const createdMenuByPlain = new Map<string, BranchMenuLookupItem>();

        const orderLines: Array<{
          menuItemId: string;
          name: string;
          quantity: number;
          price: number;
          total: number;
        }> = [];
        const unmatchedDishNames: string[] = [];

        for (const grabItem of parsed.items) {
          const modifierExtraPerUnit = grabItem.modifiers.reduce(
            (sum, m) => sum + m.price * m.quantity,
            0,
          );

          let matched = matchGrabDishToMenu(grabItem.name, menuList);
          if (!matched) {
            const plainKey = removeDiacritics(grabItem.name);
            matched = createdMenuByPlain.get(plainKey) ?? null;
          }

          if (!matched && !config.autoSyncMenu) {
            unmatchedDishNames.push(grabItem.name);
            continue;
          }

          let finalMenuItemId: string;
          let finalDisplayName: string;
          let baseUnitPrice: number;

          if (matched) {
            finalMenuItemId = matched.id;
            finalDisplayName = matched.name;
            baseUnitPrice =
              grabItem.unitPrice !== null && grabItem.unitPrice > 0
                ? grabItem.unitPrice
                : Number(matched.price);
          } else {
            // Auto-sync new GrabFood item into menu_items so order_items FK & analytics work seamlessly
            const fallbackPrice =
              grabItem.unitPrice !== null && grabItem.unitPrice > 0
                ? grabItem.unitPrice
                : parsed.reportedTotal && parsed.items.length === 1
                  ? Math.round(parsed.reportedTotal / grabItem.quantity)
                  : 0;
            const newMenuId = randomUUID();
            await client.query(
              `INSERT INTO menu_items (id, branch_id, name, price, category, description, image, active)
               VALUES ($1, $2, $3, $4, 'Món chính', 'Đồng bộ tự động từ GrabFood', NULL, TRUE)`,
              [newMenuId, branchId, grabItem.name, fallbackPrice],
            );
            const syncedItem: BranchMenuLookupItem = {
              id: newMenuId,
              name: grabItem.name,
              price: fallbackPrice,
              active: true,
            };
            menuList.push(syncedItem);
            createdMenuByPlain.set(removeDiacritics(grabItem.name), syncedItem);

            finalMenuItemId = newMenuId;
            finalDisplayName = grabItem.name;
            baseUnitPrice = fallbackPrice;
          }

          const effectiveUnitPrice = baseUnitPrice + modifierExtraPerUnit;
          const displayNameWithModifiers =
            grabItem.modifiers.length > 0
              ? `${finalDisplayName} (${grabItem.modifiers.map((m) => `+${m.name}`).join(', ')})`
              : finalDisplayName;

          orderLines.push({
            menuItemId: finalMenuItemId,
            name: displayNameWithModifiers,
            quantity: grabItem.quantity,
            price: effectiveUnitPrice,
            total: effectiveUnitPrice * grabItem.quantity,
          });
        }

        if (unmatchedDishNames.length > 0) {
          throw new BadRequestException(
            `Món trên GrabFood chưa khớp với Menu chi nhánh: ${unmatchedDishNames.join(', ')}`,
          );
        }

        const subtotal = orderLines.reduce((sum, l) => sum + l.total, 0);
        const total =
          subtotal > 0
            ? subtotal + parsed.serviceFee
            : (parsed.reportedTotal ?? 0);

        const orderId = randomUUID();
        const initialStatus = config.defaultStatus || 'CONFIRMED';
        const finalOrderCode = await this.resolveUniqueGrabOrderCode(
          client,
          parsed.shortCode,
          orderId,
        );
        const createdByUserId = await this.resolveOrderCreatorUserId(
          client,
          branchId,
          actorUserId,
        );
        const tableLabel = `GrabFood #${parsed.shortCode}`;

        await client.query(
          `INSERT INTO orders (
             id, branch_id, code, table_name, order_type, customer_count,
             total, service_fee, status, note, inventory_deducted, created_by, created_at, updated_at
           )
           VALUES ($1, $2, $3, $4, $5, 1, $6, $7, $8, $9, FALSE, $10, NOW(), NOW())`,
          [
            orderId,
            branchId,
            finalOrderCode,
            tableLabel,
            parsed.orderType,
            total,
            parsed.serviceFee,
            initialStatus,
            parsed.note ?? `Đơn tự động từ GrabFood (${parsed.shortCode})`,
            createdByUserId,
          ],
        );

        for (const line of orderLines) {
          await client.query(
            `INSERT INTO order_items (order_id, menu_item_id, name, quantity, price, total, ingredients)
             VALUES ($1, $2, $3, $4, $5, $6, '[]'::jsonb)`,
            [
              orderId,
              line.menuItemId,
              line.name,
              line.quantity,
              line.price,
              line.total,
            ],
          );
        }

        await client.query(
          `INSERT INTO grabfood_webhook_logs (
             id, branch_id, external_order_id, order_id, order_code, source, raw_payload, status, created_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 'CREATED', NOW())`,
          [
            randomUUID(),
            branchId,
            parsed.externalOrderId,
            orderId,
            finalOrderCode,
            parsed.source,
            JSON.stringify(rawBody),
          ],
        );

        return orderId;
      },
    );

    const createdOrder = await this.ordersStore.getOrder(createdOrderId, scope);
    return {
      status: 'CREATED',
      duplicate: false,
      order: createdOrder,
    };
  }

  async simulateIncomingOrder(
    input: SimulateGrabOrderInput,
    scope: BranchScope,
    actorUserId?: string,
  ) {
    if (input.rawNotificationText?.trim()) {
      const simNotifSuffix = Math.floor(100 + Math.random() * 900);
      return this.handleIncomingWebhook({
        rawBody: {
          orderID: `SIM-NOTIF-${Date.now()}-${simNotifSuffix}`,
          title: 'Đơn hàng GrabFood mới',
          text: input.rawNotificationText.trim(),
        },
        explicitBranchId: scope.branchId,
        explicitSource: 'simulator',
        actorUserId,
      });
    }

    let simItems = input.items?.filter(
      (i) => i && typeof i.name === 'string' && i.name.trim() && i.quantity > 0,
    );

    if (!simItems || simItems.length === 0) {
      const branchMenu = await this.database.query<{
        name: string;
        price: number;
      }>(
        `SELECT name, price::float8 AS price
         FROM menu_items
         WHERE branch_id = $1 AND active = TRUE
         ORDER BY RANDOM()
         LIMIT 2`,
        [scope.branchId],
      );
      if (branchMenu.rows.length > 0) {
        simItems = branchMenu.rows.map((m, idx) => ({
          name: m.name,
          quantity: idx === 0 ? 2 : 1,
          price: Number(m.price),
        }));
      } else {
        simItems = [
          { name: 'Mẹt Bún Đậu Đặc Biệt', quantity: 2, price: 65000 },
          { name: 'Trà Tắc Khổng Lồ', quantity: 2, price: 15000 },
        ];
      }
    }

    const randomNum = Math.floor(100 + Math.random() * 900);
    const shortOrderNumber = `GF-${randomNum}`;
    const simulatedPartnerPayload: Record<string, unknown> = {
      orderID: `SIM-${Date.now()}-${randomNum}`,
      shortOrderNumber,
      state: 'ACCEPTED',
      receiver: {
        name: input.customerName?.trim() || 'Khách GrabFood',
      },
      featureFlags: {
        orderType: 'DeliveredByGrab',
      },
      note:
        input.note?.trim() ||
        'Tài xế Grab đang đến lấy đơn — mắm tôm để riêng giúp khách',
      items: simItems.map((item, i) => ({
        id: `GF-ITEM-${i + 1}`,
        name: item.name.trim(),
        quantity: Math.max(1, Math.round(Number(item.quantity))),
        ...(item.price !== undefined ? { price: Number(item.price) } : {}),
      })),
    };

    return this.handleIncomingWebhook({
      rawBody: simulatedPartnerPayload,
      explicitBranchId: scope.branchId,
      explicitSource: 'simulator',
      actorUserId,
    });
  }
}
