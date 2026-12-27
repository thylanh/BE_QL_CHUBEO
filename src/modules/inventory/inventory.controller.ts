import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import {
  type AuthenticatedRequest,
  BranchContextService,
  BranchScope,
} from '../../shared/branch-context';
import { AuthGuard, Roles } from '../auth/auth.guard';
import {
  parseInventoryChatText,
  parseInventoryImageWithGemini,
} from './inventory-ai.parser';
import {
  BatchInventoryMovementInput,
  BatchInventoryMovementItemInput,
  InventoryInput,
  InventoryMovementInput,
  InventoryStoreService,
  InventoryTransactionFilters,
} from './inventory.service';

const ALLOWED_AI_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
]);
const MAX_AI_IMAGE_SIZE_BYTES = 5 * 1024 * 1024;

@Controller('inventory')
@UseGuards(AuthGuard)
export class InventoryController {
  constructor(
    private readonly store: InventoryStoreService,
    private readonly branchContext: BranchContextService,
  ) {}

  @Get()
  async list(
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return (await this.store.listInventory(scope)).map((item) => ({
      ...item,
      lowStock: item.quantity <= item.minQuantity,
    }));
  }

  @Get('summary')
  async summary(
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.getInventorySummary(scope);
  }

  @Get('transactions/summary')
  @Roles('ADMIN', 'MANAGER')
  async summarizeTransactions(
    @Req() request: AuthenticatedRequest,
    @Query('inventoryItemId') inventoryItemId?: string,
    @Query('type') type?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.summarizeTransactions(
      validateTransactionFilters({ inventoryItemId, type, from, to }),
      scope,
    );
  }

  @Get('transactions')
  @Roles('ADMIN', 'MANAGER')
  async listTransactions(
    @Req() request: AuthenticatedRequest,
    @Query('inventoryItemId') inventoryItemId?: string,
    @Query('type') type?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.listTransactions(
      validateTransactionFilters({ inventoryItemId, type, from, to }),
      scope,
    );
  }

  @Post('ai-parse')
  @Roles('ADMIN', 'MANAGER')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_AI_IMAGE_SIZE_BYTES },
      fileFilter: (_request, file, callback) => {
        if (!ALLOWED_AI_IMAGE_MIME_TYPES.has(file.mimetype.toLowerCase())) {
          callback(
            new BadRequestException(
              'Chỉ chấp nhận file ảnh JPEG, PNG, WEBP hoặc GIF',
            ),
            false,
          );
          return;
        }
        callback(null, true);
      },
    }),
  )
  async aiParse(
    @Req() request: AuthenticatedRequest,
    @UploadedFile() file?: Express.Multer.File,
    @Body() body: { text?: string; geminiApiKey?: string } = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    const inventory = await this.store.listInventory(scope);
    const apiKey =
      body?.geminiApiKey?.trim() || process.env.GEMINI_API_KEY?.trim() || '';

    if (file?.buffer && apiKey) {
      return parseInventoryImageWithGemini(
        file.buffer,
        file.mimetype,
        inventory,
        apiKey,
      );
    }

    const rawText = typeof body?.text === 'string' ? body.text : '';
    if (!rawText.trim()) {
      if (file?.buffer && !apiKey) {
        throw new BadRequestException(
          'Máy chủ chưa cấu hình GEMINI_API_KEY; vui lòng gửi kèm văn bản OCR hoặc nhập khóa Gemini AI',
        );
      }
      throw new BadRequestException(
        'Vui lòng tải ảnh hoặc nhập nội dung tin nhắn xuất nhập kho',
      );
    }

    return parseInventoryChatText(rawText, inventory);
  }

  @Post('batch-transactions')
  @Roles('ADMIN', 'MANAGER')
  async batchTransactions(
    @Req() request: AuthenticatedRequest,
    @Body() body: Record<string, unknown> = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    const validated = validateBatchMovement(body ?? {});
    return this.store.executeBatchTransactions(
      validated,
      request.user.id,
      scope,
    );
  }

  @Post()
  @Roles('ADMIN', 'MANAGER')
  async create(
    @Body() body: Partial<InventoryInput> = {},
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    const item = await this.store.createInventoryItem(
      validateInventoryInput(body, false),
      scope,
    );
    return { ...item, lowStock: item.quantity <= item.minQuantity };
  }

  @Get(':id')
  async get(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    const item = await this.store.getInventoryItem(id, scope);
    if (!item) throw new BadRequestException('Không tìm thấy nguyên liệu');
    return { ...item, lowStock: item.quantity <= item.minQuantity };
  }

  @Patch(':id')
  @Roles('ADMIN', 'MANAGER')
  async update(
    @Param('id') id: string,
    @Body() body: Partial<InventoryInput> = {},
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    const item = await this.store.updateInventoryItem(
      id,
      validateInventoryInput(body, true),
      scope,
    );
    if (!item) throw new BadRequestException('Không tìm thấy nguyên liệu');
    return { ...item, lowStock: item.quantity <= item.minQuantity };
  }

  @Delete(':id')
  @Roles('ADMIN', 'MANAGER')
  async remove(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    const item = await this.store.deleteInventoryItem(id, scope);
    if (!item) throw new BadRequestException('Không tìm thấy nguyên liệu');
    return { ...item, lowStock: item.quantity <= item.minQuantity };
  }

  @Post(':id/stock-in')
  @Roles('ADMIN', 'MANAGER')
  async stockIn(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Body() body: Record<string, unknown> = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.moveStock(id, body, 'IN', request.user.id, scope);
  }

  @Post(':id/stock-out')
  @Roles('ADMIN', 'MANAGER')
  async stockOut(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Body() body: Record<string, unknown> = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.moveStock(id, body, 'OUT', request.user.id, scope);
  }

  private async moveStock(
    id: string,
    body: Record<string, unknown> | null,
    type: 'IN' | 'OUT',
    createdBy: string,
    scope: BranchScope,
  ) {
    const input = validateStockMovement(body ?? {}, type === 'IN');
    const result = await this.store.createStockTransaction(
      id,
      type,
      input,
      createdBy,
      scope,
    );

    return {
      ...result.inventory,
      movement: type,
      movedQuantity: input.quantity,
      transaction: result.transaction,
      lowStock: result.inventory.quantity <= result.inventory.minQuantity,
    };
  }
}

function validateTransactionFilters(
  input: Record<string, string | undefined>,
): InventoryTransactionFilters {
  const type = input.type;
  if (
    type !== undefined &&
    type !== 'IN' &&
    type !== 'OUT' &&
    type !== 'ADJUSTMENT'
  ) {
    throw new BadRequestException('type phải là IN, OUT hoặc ADJUSTMENT');
  }
  const inventoryItemId = input.inventoryItemId?.trim();
  if (input.inventoryItemId !== undefined && !inventoryItemId) {
    throw new BadRequestException('inventoryItemId không được để trống');
  }
  return {
    ...(inventoryItemId ? { inventoryItemId } : {}),
    ...(type ? { type: type } : {}),
    ...(input.from === undefined ? {} : { from: input.from }),
    ...(input.to === undefined ? {} : { to: input.to }),
  };
}

function validateStockMovement(
  body: Record<string, unknown>,
  allowCost: boolean,
): InventoryMovementInput {
  const quantity = Number(body.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new BadRequestException('quantity phải là số lớn hơn 0');
  }

  const inputUnit = optionalText(body, 'inputUnit');
  const note = optionalText(body, 'note');
  const referenceId = optionalText(body, 'referenceId');
  const unitCost = allowCost
    ? optionalNonNegativeNumber(body, 'unitCost')
    : undefined;
  const totalCost = allowCost
    ? optionalNonNegativeNumber(body, 'totalCost')
    : undefined;

  return {
    quantity,
    ...(inputUnit === undefined ? {} : { inputUnit }),
    ...(unitCost === undefined ? {} : { unitCost }),
    ...(totalCost === undefined ? {} : { totalCost }),
    ...(referenceId === undefined ? {} : { referenceId }),
    ...(note === undefined ? {} : { note }),
  };
}

function validateBatchMovement(
  body: Record<string, unknown>,
): BatchInventoryMovementInput {
  if (!Array.isArray(body.items) || body.items.length === 0) {
    throw new BadRequestException('Danh sách giao dịch không được để trống');
  }
  if (body.items.length > 100) {
    throw new BadRequestException(
      'Tối đa 100 dòng giao dịch trong một lần thực hiện',
    );
  }

  const referenceId = optionalText(body, 'referenceId');
  const note = optionalText(body, 'note');

  const items: BatchInventoryMovementItemInput[] = body.items.map(
    (rawItem, index) => {
      if (!rawItem || typeof rawItem !== 'object') {
        throw new BadRequestException(`Dòng ${index + 1} không hợp lệ`);
      }
      const row = rawItem as Record<string, unknown>;
      const type = row.type;
      if (type !== 'IN' && type !== 'OUT') {
        throw new BadRequestException(
          `Dòng ${index + 1}: type phải là IN hoặc OUT`,
        );
      }

      const movement = validateStockMovement(row, type === 'IN');
      const inventoryItemId = optionalText(row, 'inventoryItemId');

      let createIfMissing: BatchInventoryMovementItemInput['createIfMissing'];
      if (row.createIfMissing && typeof row.createIfMissing === 'object') {
        const rawCreate = row.createIfMissing as Record<string, unknown>;
        const createName = optionalText(rawCreate, 'name');
        const createUnit = optionalText(rawCreate, 'unit');
        if (!createName || !createUnit) {
          throw new BadRequestException(
            `Dòng ${index + 1}: thông tin tạo nguyên liệu mới cần tên và đơn vị`,
          );
        }
        const minQuantity = optionalNonNegativeNumber(rawCreate, 'minQuantity');
        const costPrice = optionalNonNegativeNumber(rawCreate, 'costPrice');
        createIfMissing = {
          name: createName,
          unit: createUnit,
          ...(minQuantity === undefined ? {} : { minQuantity }),
          ...(costPrice === undefined ? {} : { costPrice }),
        };
      }

      if (!inventoryItemId && !createIfMissing) {
        throw new BadRequestException(
          `Dòng ${index + 1}: cần chọn nguyên liệu trong kho hoặc bật tự tạo nguyên liệu mới`,
        );
      }

      return {
        ...(inventoryItemId ? { inventoryItemId } : {}),
        ...(createIfMissing ? { createIfMissing } : {}),
        type,
        ...movement,
      };
    },
  );

  return {
    ...(referenceId ? { referenceId } : {}),
    ...(note ? { note } : {}),
    items,
  };
}

function optionalText(body: Record<string, unknown>, key: string) {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim()) {
    throw new BadRequestException(`${key} phải là chuỗi không được để trống`);
  }
  return value.trim();
}

function optionalNonNegativeNumber(body: Record<string, unknown>, key: string) {
  const value = body[key];
  if (value === undefined) return undefined;
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    (typeof value === 'string' && !value.trim())
  ) {
    throw new BadRequestException(`${key} phải là số không âm`);
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    throw new BadRequestException(`${key} phải là số không âm`);
  }
  return number;
}

function validateInventoryInput(
  body: Partial<InventoryInput>,
  partial: boolean,
): InventoryInput {
  const name = body.name?.trim();
  if (!partial && !name)
    throw new BadRequestException('Tên nguyên liệu là bắt buộc');
  if (name !== undefined && !name)
    throw new BadRequestException('Tên nguyên liệu không được để trống');

  const rawUnit = body.unit?.trim();
  const rawPurchaseUnit = body.purchaseUnit?.trim();
  if (!partial && !rawUnit && !rawPurchaseUnit)
    throw new BadRequestException('Đơn vị mua là bắt buộc');
  if (body.unit !== undefined && !rawUnit)
    throw new BadRequestException('Đơn vị không được để trống');
  if (body.purchaseUnit !== undefined && !rawPurchaseUnit)
    throw new BadRequestException('Đơn vị mua vào không được để trống');

  const purchaseUnit = rawPurchaseUnit ?? (partial ? undefined : rawUnit);
  const unit = rawUnit ?? (partial ? undefined : purchaseUnit);

  const quantity =
    body.quantity === undefined ? undefined : Number(body.quantity);
  if (quantity !== undefined && (!Number.isFinite(quantity) || quantity < 0))
    throw new BadRequestException('Số lượng tồn phải là số không âm');

  const minQuantity =
    body.minQuantity === undefined ? undefined : Number(body.minQuantity);
  if (
    minQuantity !== undefined &&
    (!Number.isFinite(minQuantity) || minQuantity < 0)
  )
    throw new BadRequestException('Mức cảnh báo phải là số không âm');

  const costPrice =
    body.costPrice === undefined ? undefined : Number(body.costPrice);
  if (costPrice !== undefined && (!Number.isFinite(costPrice) || costPrice < 0))
    throw new BadRequestException('Giá vốn phải là số không âm');

  const conversionRate =
    body.conversionRate === undefined ? undefined : Number(body.conversionRate);
  if (
    conversionRate !== undefined &&
    (!Number.isFinite(conversionRate) || conversionRate <= 0)
  )
    throw new BadRequestException('Tỷ lệ quy đổi phải là số lớn hơn 0');

  return {
    ...body,
    ...(name === undefined ? {} : { name }),
    ...(unit === undefined ? {} : { unit }),
    ...(purchaseUnit === undefined ? {} : { purchaseUnit }),
    ...(conversionRate === undefined ? {} : { conversionRate }),
    ...(quantity === undefined ? {} : { quantity }),
    ...(minQuantity === undefined ? {} : { minQuantity }),
    ...(costPrice === undefined ? {} : { costPrice }),
  } as InventoryInput;
}
