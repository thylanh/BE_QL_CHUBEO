import {
  BadRequestException,
  Body,
  Controller,
  Get,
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
} from '../../shared/branch-context';
import { AuthGuard, Roles } from '../auth/auth.guard';
import {
  parseCashbookImageWithGemini,
  parseCashbookText,
} from './cashbook-ai.parser';
import {
  CashbookCategory,
  CashbookService,
  CashbookType,
} from './cashbook.service';

const ALLOWED_CASHBOOK_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
]);
const MAX_CASHBOOK_IMAGE_SIZE_BYTES = 5 * 1024 * 1024;

@Controller('cashbook')
@UseGuards(AuthGuard)
export class CashbookController {
  constructor(
    private readonly cashbook: CashbookService,
    private readonly branchContext: BranchContextService,
  ) {}

  @Get()
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async list(
    @Req() request: AuthenticatedRequest,
    @Query('type') type?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
  ) {
    if (type !== undefined && type !== 'INCOME' && type !== 'EXPENSE') {
      throw new BadRequestException('type phải là INCOME hoặc EXPENSE');
    }
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.cashbook.list(
      {
        type,
        from,
        to,
      },
      scope,
    );
  }

  @Post('ai-parse')
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_CASHBOOK_IMAGE_SIZE_BYTES },
      fileFilter: (_request, file, callback) => {
        if (
          !ALLOWED_CASHBOOK_IMAGE_MIME_TYPES.has(file.mimetype.toLowerCase())
        ) {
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
    await this.branchContext.resolveScope(request, branchId);
    const apiKey =
      body?.geminiApiKey?.trim() || process.env.GEMINI_API_KEY?.trim() || '';

    if (file?.buffer && apiKey) {
      return parseCashbookImageWithGemini(file.buffer, file.mimetype, apiKey);
    }

    const rawText = typeof body?.text === 'string' ? body.text : '';
    if (!rawText.trim()) {
      if (file?.buffer && !apiKey) {
        throw new BadRequestException(
          'Máy chủ chưa cấu hình GEMINI_API_KEY; vui lòng gửi kèm văn bản OCR hoặc nhập khóa Gemini AI',
        );
      }
      throw new BadRequestException(
        'Vui lòng tải ảnh biên lai hoặc nhập nội dung thu chi',
      );
    }

    return parseCashbookText(rawText);
  }

  @Post('batch')
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async createBatch(
    @Body() body: { items?: unknown[] } = {},
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    if (!Array.isArray(body?.items) || body.items.length === 0) {
      throw new BadRequestException(
        'Danh sách khoản thu chi không được để trống',
      );
    }
    if (body.items.length > 100) {
      throw new BadRequestException(
        'Tối đa 100 khoản thu chi trong một lần lưu',
      );
    }

    const validatedItems = body.items.map((raw, idx) =>
      validateSingleCashbookEntry(
        (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>,
        `Dòng ${idx + 1}: `,
      ),
    );

    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.cashbook.createBatch(validatedItems, request.user.id, scope);
  }

  @Post()
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async create(
    @Body() body: Record<string, unknown> = {},
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const validated = validateSingleCashbookEntry(body ?? '');
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.cashbook.create(validated, request.user.id, scope);
  }
}

function validateSingleCashbookEntry(
  body: Record<string, unknown> | '',
  prefix = '',
): {
  type: CashbookType;
  category: CashbookCategory;
  description: string;
  amount: number;
  occurredAt?: string;
  note?: string;
} {
  const record = typeof body === 'object' && body !== null ? body : {};
  const type = record.type;
  if (type !== 'INCOME' && type !== 'EXPENSE') {
    throw new BadRequestException(`${prefix}type phải là INCOME hoặc EXPENSE`);
  }

  const category = record.category;
  if (
    category !== 'MISC_PURCHASE' &&
    category !== 'SCRAP_SALE' &&
    category !== 'OTHER'
  ) {
    throw new BadRequestException(
      `${prefix}category phải là MISC_PURCHASE, SCRAP_SALE hoặc OTHER`,
    );
  }
  if (
    (category === 'MISC_PURCHASE' && type !== 'EXPENSE') ||
    (category === 'SCRAP_SALE' && type !== 'INCOME')
  ) {
    throw new BadRequestException(
      `${prefix}category không phù hợp với loại thu hoặc chi`,
    );
  }

  const description =
    typeof record.description === 'string' ? record.description.trim() : '';
  if (!description) {
    throw new BadRequestException(`${prefix}description là bắt buộc`);
  }

  const amount = record.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    throw new BadRequestException(`${prefix}amount phải là số lớn hơn 0`);
  }

  if (
    record.occurredAt !== undefined &&
    typeof record.occurredAt !== 'string'
  ) {
    throw new BadRequestException(`${prefix}occurredAt phải là chuỗi ngày giờ`);
  }
  if (record.note !== undefined && typeof record.note !== 'string') {
    throw new BadRequestException(`${prefix}note phải là chuỗi`);
  }

  return {
    type,
    category,
    description,
    amount,
    ...(typeof record.occurredAt === 'string' && record.occurredAt.trim()
      ? { occurredAt: record.occurredAt.trim() }
      : {}),
    ...(typeof record.note === 'string' && record.note.trim()
      ? { note: record.note.trim() }
      : {}),
  };
}
