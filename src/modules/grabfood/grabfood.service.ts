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
  DeliveryPlatform,
  matchGrabDishToMenu,
  normalizeDeliveryCode,
  ParsedGrabWebhookPayload,
  parseDeliveryScreenshotWithGemini,
  parseGrabWebhookPayload,
} from './grabfood.parser';

export type GrabFoodDefaultStatus = 'CONFIRMED' | 'PENDING';

export interface GrabFoodBranchConfig {
  branchId: string;
  // GrabFood
  enabled: boolean;
  merchantId: string | null;
  clientId: string | null;
  hasClientSecret: boolean;
  webhookToken: string;
  commissionRate: number;
  taxRate: number;
  // ShopeeFood
  shopeeEnabled: boolean;
  shopeeMerchantId: string | null;
  shopeeWebhookToken: string;
  shopeeCommissionRate: number;
  shopeeTaxRate: number;
  // Shared
  defaultStatus: GrabFoodDefaultStatus;
  autoSyncMenu: boolean;
  totalSyncedOrders: number;
  grabSyncedOrders: number;
  shopeeSyncedOrders: number;
  lastOrderAt: string | null;
  updatedAt: string;
}

export interface UpdateGrabFoodConfigInput {
  enabled?: boolean;
  merchantId?: string | null;
  clientId?: string | null;
  clientSecret?: string | null;
  commissionRate?: number;
  taxRate?: number;
  shopeeEnabled?: boolean;
  shopeeMerchantId?: string | null;
  shopeeCommissionRate?: number;
  shopeeTaxRate?: number;
  defaultStatus?: GrabFoodDefaultStatus;
}

export interface GrabFoodWebhookLogItem {
  id: string;
  branchId: string;
  platform: DeliveryPlatform;
  externalOrderId: string;
  orderId: string | null;
  orderCode: string | null;
  source: string;
  status: string;
  grossTotal: number | null;
  netTotal: number | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface SimulateGrabOrderInput {
  platform?: DeliveryPlatform;
  customerName?: string;
  note?: string;
  rawNotificationText?: string;
  merchantDiscount?: number;
  reportedTotal?: number;
  items?: Array<{
    name: string;
    quantity: number;
    price?: number;
  }>;
}

export interface AiParseDeliveryOrderInput {
  platform?: DeliveryPlatform;
  imageBase64?: string;
  mimeType?: string;
  ocrText?: string;
  geminiApiKey?: string;
}

export interface CreatePreviewDeliveryOrderInput {
  platform: DeliveryPlatform;
  shortCode?: string;
  externalOrderId?: string;
  grossSubtotal?: number;
  merchantDiscount?: number;
  grossAfterDiscount: number;
  commissionRate?: number;
  taxRate?: number;
  note?: string;
  items: Array<{
    name: string;
    quantity: number;
    price: number;
  }>;
}

interface GrabConfigDbRow {
  branchId: string;
  enabled: boolean;
  merchantId: string | null;
  clientId: string | null;
  clientSecret: string | null;
  webhookToken: string;
  commissionRate: number | string;
  taxRate: number | string;
  shopeeEnabled: boolean;
  shopeeMerchantId: string | null;
  shopeeWebhookToken: string | null;
  shopeeCommissionRate: number | string;
  shopeeTaxRate: number | string;
  defaultStatus: GrabFoodDefaultStatus;
  updatedAt: Date | string;
}

function generateWebhookToken(prefix: 'gf' | 'spf' = 'gf'): string {
  return `${prefix}_${randomBytes(16).toString('hex')}`;
}

function clampPercent(value: unknown, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.round(Math.min(95, Math.max(0, num)) * 100) / 100;
}

function formatVnd(amount: number): string {
  return `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 }).format(Math.round(amount))}đ`;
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
        `Không thể khởi tạo bảng tích hợp GrabFood/ShopeeFood: ${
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
        commission_rate NUMERIC NOT NULL DEFAULT 25,
        tax_rate NUMERIC NOT NULL DEFAULT 2,
        shopee_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        shopee_merchant_id TEXT,
        shopee_webhook_token TEXT,
        shopee_commission_rate NUMERIC NOT NULL DEFAULT 25,
        shopee_tax_rate NUMERIC NOT NULL DEFAULT 2,
        default_status TEXT NOT NULL DEFAULT 'CONFIRMED' CHECK (default_status IN ('CONFIRMED', 'PENDING')),
        auto_sync_menu BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await this.database.query(`
      ALTER TABLE grabfood_configs
        ADD COLUMN IF NOT EXISTS commission_rate NUMERIC NOT NULL DEFAULT 25,
        ADD COLUMN IF NOT EXISTS tax_rate NUMERIC NOT NULL DEFAULT 2,
        ADD COLUMN IF NOT EXISTS shopee_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        ADD COLUMN IF NOT EXISTS shopee_merchant_id TEXT,
        ADD COLUMN IF NOT EXISTS shopee_webhook_token TEXT,
        ADD COLUMN IF NOT EXISTS shopee_commission_rate NUMERIC NOT NULL DEFAULT 25,
        ADD COLUMN IF NOT EXISTS shopee_tax_rate NUMERIC NOT NULL DEFAULT 2
    `);
    await this.database.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS grabfood_configs_webhook_token_idx
        ON grabfood_configs (webhook_token)
    `);
    await this.database.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS grabfood_configs_shopee_token_idx
        ON grabfood_configs (shopee_webhook_token)
        WHERE shopee_webhook_token IS NOT NULL
    `);

    await this.database.query(`
      CREATE TABLE IF NOT EXISTS grabfood_webhook_logs (
        id TEXT PRIMARY KEY,
        branch_id TEXT NOT NULL,
        platform TEXT NOT NULL DEFAULT 'GRABFOOD',
        external_order_id TEXT NOT NULL,
        order_id TEXT,
        order_code TEXT,
        source TEXT NOT NULL DEFAULT 'partner_api',
        raw_payload JSONB,
        status TEXT NOT NULL,
        gross_total NUMERIC,
        net_total NUMERIC,
        error_message TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await this.database.query(`
      ALTER TABLE grabfood_webhook_logs
        ADD COLUMN IF NOT EXISTS platform TEXT NOT NULL DEFAULT 'GRABFOOD',
        ADD COLUMN IF NOT EXISTS gross_total NUMERIC,
        ADD COLUMN IF NOT EXISTS net_total NUMERIC
    `);
    await this.database.query(`
      CREATE INDEX IF NOT EXISTS grabfood_webhook_logs_branch_created_idx
        ON grabfood_webhook_logs (branch_id, created_at DESC)
    `);

    // Allow custom app dishes on order_items without ever touching menu_items
    await this.database.query(`
      DO $$
      BEGIN
        ALTER TABLE order_items ALTER COLUMN menu_item_id DROP NOT NULL;
      EXCEPTION
        WHEN OTHERS THEN NULL;
      END $$;
    `);
  }

  private readonly selectConfigColumns = `
    branch_id AS "branchId",
    enabled,
    merchant_id AS "merchantId",
    client_id AS "clientId",
    client_secret AS "clientSecret",
    webhook_token AS "webhookToken",
    COALESCE(commission_rate, 25)::float8 AS "commissionRate",
    COALESCE(tax_rate, 2)::float8 AS "taxRate",
    COALESCE(shopee_enabled, TRUE) AS "shopeeEnabled",
    shopee_merchant_id AS "shopeeMerchantId",
    shopee_webhook_token AS "shopeeWebhookToken",
    COALESCE(shopee_commission_rate, 25)::float8 AS "shopeeCommissionRate",
    COALESCE(shopee_tax_rate, 2)::float8 AS "shopeeTaxRate",
    default_status AS "defaultStatus",
    updated_at AS "updatedAt"
  `;

  private async getOrCreateConfigRow(
    branchId: string,
  ): Promise<GrabConfigDbRow> {
    await this.ensureTables();
    const existing = await this.database.query<GrabConfigDbRow>(
      `SELECT ${this.selectConfigColumns}
       FROM grabfood_configs
       WHERE branch_id = $1
       LIMIT 1`,
      [branchId],
    );

    if (existing.rows[0]) {
      const row = existing.rows[0];
      if (!row.shopeeWebhookToken) {
        const spfToken = generateWebhookToken('spf');
        const updated = await this.database.query<GrabConfigDbRow>(
          `UPDATE grabfood_configs
           SET shopee_webhook_token = $2, auto_sync_menu = FALSE
           WHERE branch_id = $1
           RETURNING ${this.selectConfigColumns}`,
          [branchId, spfToken],
        );
        return updated.rows[0];
      }
      return row;
    }

    const gfToken = generateWebhookToken('gf');
    const spfToken = generateWebhookToken('spf');
    const inserted = await this.database.query<GrabConfigDbRow>(
      `INSERT INTO grabfood_configs (
         branch_id, enabled, webhook_token, commission_rate, tax_rate,
         shopee_enabled, shopee_webhook_token, shopee_commission_rate, shopee_tax_rate,
         default_status, auto_sync_menu, updated_at
       )
       VALUES ($1, TRUE, $2, 25, 2, TRUE, $3, 25, 2, 'CONFIRMED', FALSE, NOW())
       ON CONFLICT (branch_id) DO UPDATE SET branch_id = EXCLUDED.branch_id
       RETURNING ${this.selectConfigColumns}`,
      [branchId, gfToken, spfToken],
    );
    return inserted.rows[0];
  }

  async getConfig(scope: BranchScope): Promise<GrabFoodBranchConfig> {
    const row = await this.getOrCreateConfigRow(scope.branchId);
    const statsRes = await this.database.query<{
      totalSyncedOrders: number | string;
      grabSyncedOrders: number | string;
      shopeeSyncedOrders: number | string;
      lastOrderAt: Date | string | null;
    }>(
      `SELECT COUNT(*) FILTER (WHERE status = 'CREATED')::int AS "totalSyncedOrders",
              COUNT(*) FILTER (WHERE status = 'CREATED' AND COALESCE(platform, 'GRABFOOD') = 'GRABFOOD')::int AS "grabSyncedOrders",
              COUNT(*) FILTER (WHERE status = 'CREATED' AND platform = 'SHOPEEFOOD')::int AS "shopeeSyncedOrders",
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
      commissionRate: clampPercent(row.commissionRate, 25),
      taxRate: clampPercent(row.taxRate, 2),
      shopeeEnabled: Boolean(row.shopeeEnabled),
      shopeeMerchantId: row.shopeeMerchantId ?? null,
      shopeeWebhookToken: row.shopeeWebhookToken ?? generateWebhookToken('spf'),
      shopeeCommissionRate: clampPercent(row.shopeeCommissionRate, 25),
      shopeeTaxRate: clampPercent(row.shopeeTaxRate, 2),
      defaultStatus: row.defaultStatus || 'CONFIRMED',
      autoSyncMenu: false,
      totalSyncedOrders: Number(stats?.totalSyncedOrders ?? 0),
      grabSyncedOrders: Number(stats?.grabSyncedOrders ?? 0),
      shopeeSyncedOrders: Number(stats?.shopeeSyncedOrders ?? 0),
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
    const commissionRate =
      input.commissionRate === undefined
        ? clampPercent(current.commissionRate, 25)
        : clampPercent(input.commissionRate, 25);
    const taxRate =
      input.taxRate === undefined
        ? clampPercent(current.taxRate, 2)
        : clampPercent(input.taxRate, 2);

    const shopeeEnabled =
      input.shopeeEnabled === undefined
        ? current.shopeeEnabled
        : Boolean(input.shopeeEnabled);
    const shopeeMerchantId =
      input.shopeeMerchantId === undefined
        ? current.shopeeMerchantId
        : input.shopeeMerchantId?.trim() || null;
    const shopeeCommissionRate =
      input.shopeeCommissionRate === undefined
        ? clampPercent(current.shopeeCommissionRate, 25)
        : clampPercent(input.shopeeCommissionRate, 25);
    const shopeeTaxRate =
      input.shopeeTaxRate === undefined
        ? clampPercent(current.shopeeTaxRate, 2)
        : clampPercent(input.shopeeTaxRate, 2);

    const defaultStatus: GrabFoodDefaultStatus =
      input.defaultStatus === 'PENDING' || input.defaultStatus === 'CONFIRMED'
        ? input.defaultStatus
        : current.defaultStatus;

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
          `Grab Merchant ID "${merchantId}" đã được gán cho một chi nhánh khác`,
        );
      }
    }

    if (shopeeMerchantId) {
      const spfConflict = await this.database.query<{ branchId: string }>(
        `SELECT branch_id AS "branchId"
         FROM grabfood_configs
         WHERE shopee_merchant_id = $1 AND branch_id <> $2
         LIMIT 1`,
        [shopeeMerchantId, scope.branchId],
      );
      if (spfConflict.rows[0]) {
        throw new ConflictException(
          `ShopeeFood Store ID "${shopeeMerchantId}" đã được gán cho một chi nhánh khác`,
        );
      }
    }

    await this.database.query(
      `UPDATE grabfood_configs
       SET enabled = $2,
           merchant_id = $3,
           client_id = $4,
           client_secret = $5,
           commission_rate = $6,
           tax_rate = $7,
           shopee_enabled = $8,
           shopee_merchant_id = $9,
           shopee_commission_rate = $10,
           shopee_tax_rate = $11,
           default_status = $12,
           auto_sync_menu = FALSE,
           updated_at = NOW()
       WHERE branch_id = $1`,
      [
        scope.branchId,
        enabled,
        merchantId,
        clientId,
        clientSecret,
        commissionRate,
        taxRate,
        shopeeEnabled,
        shopeeMerchantId,
        shopeeCommissionRate,
        shopeeTaxRate,
        defaultStatus,
      ],
    );

    return this.getConfig(scope);
  }

  async regenerateWebhookToken(
    scope: BranchScope,
    platform: DeliveryPlatform = 'GRABFOOD',
  ): Promise<GrabFoodBranchConfig> {
    await this.getOrCreateConfigRow(scope.branchId);
    if (platform === 'SHOPEEFOOD') {
      const nextToken = generateWebhookToken('spf');
      await this.database.query(
        `UPDATE grabfood_configs
         SET shopee_webhook_token = $2, updated_at = NOW()
         WHERE branch_id = $1`,
        [scope.branchId, nextToken],
      );
    } else {
      const nextToken = generateWebhookToken('gf');
      await this.database.query(
        `UPDATE grabfood_configs
         SET webhook_token = $2, updated_at = NOW()
         WHERE branch_id = $1`,
        [scope.branchId, nextToken],
      );
    }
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
              COALESCE(platform, 'GRABFOOD') AS platform,
              external_order_id AS "externalOrderId",
              order_id AS "orderId",
              order_code AS "orderCode",
              source,
              status,
              gross_total::float8 AS "grossTotal",
              net_total::float8 AS "netTotal",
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
      grossTotal: row.grossTotal === null ? null : Number(row.grossTotal),
      netTotal: row.netTotal === null ? null : Number(row.netTotal),
      createdAt: new Date(row.createdAt).toISOString(),
    }));
  }

  async handleIncomingWebhook(options: {
    webhookToken?: string;
    signatureHeader?: string;
    rawBody: Record<string, unknown>;
    explicitBranchId?: string;
    explicitSource?: ParsedGrabWebhookPayload['source'];
    explicitPlatform?: DeliveryPlatform;
    overrideCommissionRate?: number;
    overrideTaxRate?: number;
    actorUserId?: string;
  }) {
    await this.ensureTables();

    // 1. Resolve target branch config & token-implied platform
    let configRow: GrabConfigDbRow | undefined;
    let tokenPlatform: DeliveryPlatform | undefined = options.explicitPlatform;

    if (options.webhookToken) {
      const cleanToken = options.webhookToken.trim();
      const byToken = await this.database.query<GrabConfigDbRow>(
        `SELECT ${this.selectConfigColumns}
         FROM grabfood_configs
         WHERE webhook_token = $1 OR shopee_webhook_token = $1
         LIMIT 1`,
        [cleanToken],
      );
      configRow = byToken.rows[0];
      if (!configRow) {
        throw new ForbiddenException(
          'Webhook token GrabFood / ShopeeFood không hợp lệ',
        );
      }
      if (!tokenPlatform) {
        if (configRow.shopeeWebhookToken === cleanToken) {
          tokenPlatform = 'SHOPEEFOOD';
        }
      }
    }

    if (!configRow && options.explicitBranchId) {
      configRow = await this.getOrCreateConfigRow(options.explicitBranchId);
    }

    let parsed: ParsedGrabWebhookPayload;
    try {
      parsed = parseGrabWebhookPayload(
        options.rawBody,
        options.explicitSource,
        tokenPlatform,
      );
    } catch (parseError) {
      if (configRow) {
        await this.database.query(
          `INSERT INTO grabfood_webhook_logs (
             id, branch_id, platform, external_order_id, source, raw_payload, status, error_message, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'ERROR', $7, NOW())`,
          [
            randomUUID(),
            configRow.branchId,
            tokenPlatform ?? 'GRABFOOD',
            `parse-err-${Date.now()}`,
            options.explicitSource ?? 'notification_bridge',
            JSON.stringify(options.rawBody ?? {}),
            parseError instanceof Error
              ? parseError.message
              : String(parseError),
          ],
        );
      }
      throw parseError;
    }

    if (!configRow && parsed.merchantId) {
      const byMerchant = await this.database.query<GrabConfigDbRow>(
        `SELECT ${this.selectConfigColumns}
         FROM grabfood_configs
         WHERE merchant_id = $1 OR shopee_merchant_id = $1
         LIMIT 1`,
        [parsed.merchantId],
      );
      configRow = byMerchant.rows[0];
    }

    if (!configRow) {
      const hqBranch = await this.database.query<{ id: string }>(
        `SELECT id FROM branches WHERE status = 'ACTIVE' ORDER BY is_headquarters DESC, created_at ASC LIMIT 1`,
      );
      if (!hqBranch.rows[0]) {
        throw new NotFoundException(
          'Không tìm thấy chi nhánh khớp với đơn hàng App',
        );
      }
      configRow = await this.getOrCreateConfigRow(hqBranch.rows[0].id);
    }

    const isPlatformEnabled =
      parsed.platform === 'SHOPEEFOOD'
        ? Boolean(configRow.shopeeEnabled)
        : Boolean(configRow.enabled);

    if (
      !isPlatformEnabled &&
      options.explicitSource !== 'simulator' &&
      options.explicitSource !== 'ocr_vision'
    ) {
      const appName =
        parsed.platform === 'SHOPEEFOOD' ? 'ShopeeFood' : 'GrabFood';
      throw new ConflictException(
        `Tích hợp tự động nhận đơn ${appName} đang tạm tắt cho chi nhánh này`,
      );
    }

    // 2. Verify HMAC signature for GrabFood Partner API if configured
    if (
      parsed.platform === 'GRABFOOD' &&
      configRow.clientSecret &&
      options.signatureHeader &&
      !options.webhookToken &&
      options.explicitSource !== 'simulator' &&
      options.explicitSource !== 'ocr_vision'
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
        options.overrideCommissionRate,
        options.overrideTaxRate,
      );
    } catch (error) {
      await this.database.query(
        `INSERT INTO grabfood_webhook_logs (
           id, branch_id, platform, external_order_id, source, raw_payload, status, error_message, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'ERROR', $7, NOW())`,
        [
          randomUUID(),
          branchId,
          parsed.platform,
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
        'Hệ thống chưa có tài khoản nhân sự hợp lệ để gán người nhận đơn',
      );
    }

    return fallback.rows[0].id;
  }

  private async resolveUniqueGrabOrderCode(
    client: PoolClient,
    preferredCode: string,
    platform: DeliveryPlatform,
    orderId: string,
  ): Promise<string> {
    const prefix = platform === 'SHOPEEFOOD' ? 'SPF' : 'GF';
    const baseCode =
      preferredCode.trim() ||
      `${prefix}-${orderId.replace(/-/g, '').slice(0, 4).toUpperCase()}`;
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
    overrideCommissionRate?: number,
    overrideTaxRate?: number,
  ) {
    const branchId = scope.branchId;
    const platformLabel =
      parsed.platform === 'SHOPEEFOOD' ? 'ShopeeFood' : 'GrabFood';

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
             id, branch_id, platform, external_order_id, order_id, order_code, source, raw_payload, status, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 'UPDATED', NOW())`,
          [
            randomUUID(),
            branchId,
            parsed.platform,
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
          platform: parsed.platform,
          order: updatedOrder,
        };
      }

      await this.database.query(
        `INSERT INTO grabfood_webhook_logs (
           id, branch_id, platform, external_order_id, order_id, order_code, source, raw_payload, status, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 'DUPLICATE', NOW())`,
        [
          randomUUID(),
          branchId,
          parsed.platform,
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
        platform: parsed.platform,
        order: existingOrder,
      };
    }

    if (parsed.eventType === 'NON_ORDER_IGNORED') {
      await this.database.query(
        `INSERT INTO grabfood_webhook_logs (
           id, branch_id, platform, external_order_id, order_code, source, raw_payload, status, error_message, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 'IGNORED', $8, NOW())`,
        [
          randomUUID(),
          branchId,
          parsed.platform,
          parsed.externalOrderId,
          parsed.shortCode,
          parsed.source,
          JSON.stringify(rawBody),
          parsed.note
            ? `Bỏ qua thông báo không phải đơn mới: ${parsed.note}`
            : 'Bỏ qua thông báo không phải đơn hàng mới',
        ],
      );
      return {
        status: 'IGNORED',
        duplicate: false,
        platform: parsed.platform,
        message: 'Đã nhận tín hiệu nhưng không phải thông báo đơn hàng mới',
      };
    }

    if (parsed.eventType === 'ORDER_STATE' && parsed.items.length === 0) {
      return {
        status: 'IGNORED',
        duplicate: false,
        platform: parsed.platform,
        message: `Không tìm thấy đơn ${platformLabel} tương ứng để cập nhật trạng thái`,
      };
    }

    const commissionRate =
      overrideCommissionRate !== undefined
        ? clampPercent(overrideCommissionRate, 25)
        : parsed.platform === 'SHOPEEFOOD'
          ? clampPercent(config.shopeeCommissionRate, 25)
          : clampPercent(config.commissionRate, 25);

    const taxRate =
      overrideTaxRate !== undefined
        ? clampPercent(overrideTaxRate, 2)
        : parsed.platform === 'SHOPEEFOOD'
          ? clampPercent(config.shopeeTaxRate, 2)
          : clampPercent(config.taxRate, 2);

    const totalDeductionPercent = Math.min(
      95,
      Math.max(0, Math.round((commissionRate + taxRate) * 100) / 100),
    );
    const payoutMultiplier = (100 - totalDeductionPercent) / 100;

    // Create new Order inside transaction WITHOUT ever inserting/modifying menu_items
    const { createdOrderId, grossAfterDiscount, netTotal } =
      await this.database.transaction(async (client: PoolClient) => {
        const menuRes = await client.query<BranchMenuLookupItem>(
          `SELECT id, name, price::float8 AS price, active
           FROM menu_items
           WHERE branch_id = $1
           ORDER BY active DESC, name ASC`,
          [branchId],
        );
        const menuList = menuRes.rows;

        // 1. Match dishes read-only against menu_items (NEVER insert into menu_items!)
        const rawLines: Array<{
          menuItemId: string | null;
          name: string;
          quantity: number;
          basisUnitPrice: number;
          basisLineTotal: number;
        }> = [];

        for (const grabItem of parsed.items) {
          const modifierExtraPerUnit = grabItem.modifiers.reduce(
            (sum, m) => sum + m.price * m.quantity,
            0,
          );
          const matched = matchGrabDishToMenu(grabItem.name, menuList);
          const finalMenuItemId = matched ? matched.id : null;

          // Display name preserves exact dish & topping clarity
          const displayName =
            grabItem.modifiers.length > 0
              ? `${grabItem.name} (${grabItem.modifiers.map((m) => `+${m.name}`).join(', ')})`
              : grabItem.name;

          let basisUnitPrice = 0;
          if (grabItem.unitPrice !== null && grabItem.unitPrice > 0) {
            basisUnitPrice = grabItem.unitPrice + modifierExtraPerUnit;
          } else if (
            parsed.reportedTotal &&
            parsed.reportedTotal > 0 &&
            parsed.items.length === 1
          ) {
            basisUnitPrice = Math.round(
              parsed.reportedTotal / grabItem.quantity,
            );
          } else if (matched) {
            // Bare notification without app prices -> fall back to in-store menu price
            basisUnitPrice = Number(matched.price) + modifierExtraPerUnit;
          }

          rawLines.push({
            menuItemId: finalMenuItemId,
            name: displayName,
            quantity: grabItem.quantity,
            basisUnitPrice,
            basisLineTotal: basisUnitPrice * grabItem.quantity,
          });
        }

        const rawLinesSum = rawLines.reduce(
          (sum, l) => sum + l.basisLineTotal,
          0,
        );
        const grossBeforeDiscount =
          parsed.grossSubtotal && parsed.grossSubtotal > 0
            ? parsed.grossSubtotal
            : rawLinesSum;

        const discountAmount =
          parsed.merchantDiscount && parsed.merchantDiscount > 0
            ? parsed.merchantDiscount
            : parsed.reportedTotal !== undefined &&
                grossBeforeDiscount > parsed.reportedTotal
              ? grossBeforeDiscount - parsed.reportedTotal
              : 0;

        const computedGrossAfterDiscount =
          parsed.reportedTotal !== undefined && parsed.reportedTotal > 0
            ? parsed.reportedTotal
            : Math.max(0, grossBeforeDiscount - discountAmount);

        // Apply (1 - (commissionRate + taxRate)/100) whenever pricing came from the delivery app
        const computedNetTotal = parsed.hasAppPricing
          ? Math.round(computedGrossAfterDiscount * payoutMultiplier)
          : computedGrossAfterDiscount;

        // Proportionally distribute computedNetTotal across order lines so SUM(line.total) === computedNetTotal
        const finalOrderLines: Array<{
          menuItemId: string | null;
          name: string;
          quantity: number;
          price: number;
          total: number;
        }> = [];

        let allocatedNetSoFar = 0;
        const totalQty = rawLines.reduce((sum, l) => sum + l.quantity, 0) || 1;

        rawLines.forEach((line, idx) => {
          const isLast = idx === rawLines.length - 1;
          let lineNetTotal: number;
          if (isLast) {
            lineNetTotal = Math.max(0, computedNetTotal - allocatedNetSoFar);
          } else if (rawLinesSum > 0) {
            lineNetTotal = Math.round(
              (computedNetTotal * line.basisLineTotal) / rawLinesSum,
            );
          } else {
            lineNetTotal = Math.round(
              (computedNetTotal * line.quantity) / totalQty,
            );
          }
          allocatedNetSoFar += lineNetTotal;

          finalOrderLines.push({
            menuItemId: line.menuItemId,
            name: line.name,
            quantity: line.quantity,
            price: Math.max(0, Math.round(lineNetTotal / line.quantity)),
            total: lineNetTotal,
          });
        });

        const orderId = randomUUID();
        const initialStatus = config.defaultStatus || 'CONFIRMED';
        const finalOrderCode = await this.resolveUniqueGrabOrderCode(
          client,
          parsed.shortCode,
          parsed.platform,
          orderId,
        );
        const createdByUserId = await this.resolveOrderCreatorUserId(
          client,
          branchId,
          actorUserId,
        );
        const tableLabel = `${platformLabel} #${parsed.shortCode}`;

        // Transparent payout breakdown note
        const pricingBreakdown = parsed.hasAppPricing
          ? discountAmount > 0
            ? `[${platformLabel}: Giá app ${formatVnd(grossBeforeDiscount)} - KM ${formatVnd(discountAmount)} = ${formatVnd(computedGrossAfterDiscount)} • Trừ ${totalDeductionPercent}% (${commissionRate}% phí + ${taxRate}% thuế) → Nhận về ${formatVnd(computedNetTotal)}]`
            : `[${platformLabel}: Tổng app ${formatVnd(computedGrossAfterDiscount)} • Trừ ${totalDeductionPercent}% (${commissionRate}% phí + ${taxRate}% thuế) → Nhận về ${formatVnd(computedNetTotal)}]`
          : `[${platformLabel}: Tạm tính theo giá tại quán ${formatVnd(computedNetTotal)}]`;

        const combinedNote = parsed.note
          ? `${pricingBreakdown} • ${parsed.note}`
          : pricingBreakdown;

        await client.query(
          `INSERT INTO orders (
             id, branch_id, code, table_name, order_type, customer_count,
             total, service_fee, status, note, inventory_deducted, created_by, created_at, updated_at
           )
           VALUES ($1, $2, $3, $4, $5, 1, $6, 0, $7, $8, FALSE, $9, NOW(), NOW())`,
          [
            orderId,
            branchId,
            finalOrderCode,
            tableLabel,
            parsed.orderType,
            computedNetTotal,
            initialStatus,
            combinedNote,
            createdByUserId,
          ],
        );

        for (const line of finalOrderLines) {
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
             id, branch_id, platform, external_order_id, order_id, order_code,
             source, raw_payload, status, gross_total, net_total, created_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 'CREATED', $9, $10, NOW())`,
          [
            randomUUID(),
            branchId,
            parsed.platform,
            parsed.externalOrderId,
            orderId,
            finalOrderCode,
            parsed.source,
            JSON.stringify(rawBody),
            computedGrossAfterDiscount,
            computedNetTotal,
          ],
        );

        return {
          createdOrderId: orderId,
          grossAfterDiscount: computedGrossAfterDiscount,
          netTotal: computedNetTotal,
        };
      });

    const createdOrder = await this.ordersStore.getOrder(createdOrderId, scope);
    return {
      status: 'CREATED',
      duplicate: false,
      platform: parsed.platform,
      grossTotal: grossAfterDiscount,
      netTotal,
      commissionRate,
      taxRate,
      totalDeductionPercent,
      order: createdOrder,
    };
  }

  async aiParseOrderScreenshot(
    input: AiParseDeliveryOrderInput,
    scope: BranchScope,
  ) {
    const config = await this.getConfig(scope);
    let parsed: ParsedGrabWebhookPayload | null = null;
    let engine: 'gemini' | 'ocr-parser' = 'ocr-parser';

    if (input.imageBase64 || input.geminiApiKey || process.env.GEMINI_API_KEY) {
      const geminiResult = await parseDeliveryScreenshotWithGemini({
        imageBase64: input.imageBase64,
        mimeType: input.mimeType,
        ocrText: input.ocrText,
        platformHint: input.platform,
        geminiApiKey: input.geminiApiKey,
      });
      if (geminiResult && geminiResult.items.length > 0) {
        parsed = geminiResult;
        engine = 'gemini';
      }
    }

    if (!parsed) {
      if (!input.ocrText?.trim()) {
        throw new BadRequestException(
          'Không đọc được chữ từ ảnh đơn hàng. Vui lòng thử ảnh rõ nét hơn.',
        );
      }
      parsed = parseGrabWebhookPayload(
        { text: input.ocrText.trim() },
        'ocr_vision',
        input.platform,
      );
      engine = 'ocr-parser';
    }

    const platform = input.platform ?? parsed.platform;
    const commissionRate =
      platform === 'SHOPEEFOOD'
        ? config.shopeeCommissionRate
        : config.commissionRate;
    const taxRate =
      platform === 'SHOPEEFOOD' ? config.shopeeTaxRate : config.taxRate;
    const totalDeductionPercent = Math.min(
      95,
      Math.max(0, Math.round((commissionRate + taxRate) * 100) / 100),
    );

    const itemsSum = parsed.items.reduce(
      (sum, it) => sum + (it.unitPrice ?? 0) * it.quantity,
      0,
    );
    const grossSubtotal = parsed.grossSubtotal ?? itemsSum;
    const merchantDiscount =
      parsed.merchantDiscount ??
      (parsed.reportedTotal && grossSubtotal > parsed.reportedTotal
        ? grossSubtotal - parsed.reportedTotal
        : 0);
    const grossAfterDiscount =
      parsed.reportedTotal !== undefined && parsed.reportedTotal > 0
        ? parsed.reportedTotal
        : Math.max(0, grossSubtotal - merchantDiscount);
    const netPayout = Math.round(
      grossAfterDiscount * ((100 - totalDeductionPercent) / 100),
    );

    return {
      engine,
      platform,
      shortCode: normalizeDeliveryCode(parsed.shortCode, platform),
      externalOrderId: parsed.externalOrderId,
      grossSubtotal,
      merchantDiscount,
      grossAfterDiscount,
      commissionRate,
      taxRate,
      totalDeductionPercent,
      netPayout,
      note: parsed.note ?? '',
      items: parsed.items.map((it) => ({
        name: it.name,
        quantity: it.quantity,
        price: it.unitPrice ?? 0,
      })),
    };
  }

  async createOrderFromPreview(
    input: CreatePreviewDeliveryOrderInput,
    scope: BranchScope,
    actorUserId?: string,
  ) {
    const platform: DeliveryPlatform =
      input.platform === 'SHOPEEFOOD' ? 'SHOPEEFOOD' : 'GRABFOOD';
    const validItems = (input.items ?? []).filter(
      (i) => i && typeof i.name === 'string' && i.name.trim() && i.quantity > 0,
    );
    if (validItems.length === 0) {
      throw new BadRequestException('Đơn hàng phải có ít nhất 1 món');
    }

    const randomNum = Math.floor(100 + Math.random() * 900);
    const shortCode = normalizeDeliveryCode(
      input.shortCode,
      platform,
      String(randomNum),
    );
    const externalOrderId =
      input.externalOrderId?.trim() ||
      `OCR-${platform}-${Date.now()}-${randomNum}`;

    return this.handleIncomingWebhook({
      rawBody: {
        platform,
        orderID: externalOrderId,
        shortOrderNumber: shortCode,
        state: 'ACCEPTED',
        grossSubtotal: input.grossSubtotal,
        merchantDiscount: input.merchantDiscount ?? 0,
        reportedTotal: input.grossAfterDiscount,
        note: input.note?.trim() || undefined,
        items: validItems.map((it, idx) => ({
          id: `ITEM-${idx + 1}`,
          name: it.name.trim(),
          quantity: Math.max(1, Math.round(Number(it.quantity))),
          price: Math.max(0, Math.round(Number(it.price ?? 0))),
        })),
      },
      explicitBranchId: scope.branchId,
      explicitSource: 'ocr_vision',
      explicitPlatform: platform,
      overrideCommissionRate: input.commissionRate,
      overrideTaxRate: input.taxRate,
      actorUserId,
    });
  }

  async simulateIncomingOrder(
    input: SimulateGrabOrderInput,
    scope: BranchScope,
    actorUserId?: string,
  ) {
    const platform: DeliveryPlatform =
      input.platform === 'SHOPEEFOOD' ? 'SHOPEEFOOD' : 'GRABFOOD';
    const prefix = platform === 'SHOPEEFOOD' ? 'SPF' : 'GF';
    const appLabel = platform === 'SHOPEEFOOD' ? 'ShopeeFood' : 'GrabFood';

    if (input.rawNotificationText?.trim()) {
      const simNotifSuffix = Math.floor(100 + Math.random() * 900);
      return this.handleIncomingWebhook({
        rawBody: {
          platform,
          orderID: `SIM-NOTIF-${platform}-${Date.now()}-${simNotifSuffix}`,
          title: `Đơn hàng ${appLabel} mới`,
          text: input.rawNotificationText.trim(),
        },
        explicitBranchId: scope.branchId,
        explicitSource: 'simulator',
        explicitPlatform: platform,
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
         ORDER BY CASE WHEN name ILIKE '%Đặc Biệt%' THEN 0 ELSE 1 END, RANDOM()
         LIMIT 1`,
        [scope.branchId],
      );
      if (branchMenu.rows.length > 0) {
        // Simulate realistic app markup price (e.g. 50.000đ in-store -> 78.000đ on app with -10.000đ voucher = 68.000đ)
        const baseMenu = branchMenu.rows[0];
        const appListedPrice =
          Math.round((Number(baseMenu.price) * 1.56) / 1000) * 1000;
        simItems = [
          {
            name: `Mẹt ${baseMenu.name}`,
            quantity: 1,
            price: appListedPrice > 0 ? appListedPrice : 78000,
          },
        ];
      } else {
        simItems = [
          { name: 'Mẹt Đặc Biệt "Một" Người', quantity: 1, price: 78000 },
        ];
      }
    }

    const itemsGross = simItems.reduce(
      (sum, it) => sum + Number(it.price ?? 78000) * Number(it.quantity),
      0,
    );
    const simDiscount =
      input.merchantDiscount !== undefined
        ? Math.max(0, Number(input.merchantDiscount))
        : itemsGross >= 40000
          ? 10000
          : 0;
    const simReportedTotal =
      input.reportedTotal !== undefined
        ? Math.max(0, Number(input.reportedTotal))
        : Math.max(0, itemsGross - simDiscount);

    const randomNum = Math.floor(100 + Math.random() * 900);
    const shortOrderNumber = `${prefix}-${randomNum}`;
    const simulatedPartnerPayload: Record<string, unknown> = {
      platform,
      orderID: `SIM-${platform}-${Date.now()}-${randomNum}`,
      shortOrderNumber,
      state: 'ACCEPTED',
      grossSubtotal: itemsGross,
      merchantDiscount: simDiscount,
      reportedTotal: simReportedTotal,
      receiver: {
        name: input.customerName?.trim() || `Khách ${appLabel}`,
      },
      featureFlags: {
        orderType: 'DeliveredByApp',
      },
      note:
        input.note?.trim() ||
        'Không cần dụng cụ ăn uống • mắm tôm để riêng giúp khách',
      items: simItems.map((item, i) => ({
        id: `${prefix}-ITEM-${i + 1}`,
        name: item.name.trim(),
        quantity: Math.max(1, Math.round(Number(item.quantity))),
        ...(item.price !== undefined ? { price: Number(item.price) } : {}),
      })),
    };

    return this.handleIncomingWebhook({
      rawBody: simulatedPartnerPayload,
      explicitBranchId: scope.branchId,
      explicitSource: 'simulator',
      explicitPlatform: platform,
      actorUserId,
    });
  }
}
