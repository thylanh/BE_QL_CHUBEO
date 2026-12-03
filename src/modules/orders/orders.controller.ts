import {
  BadRequestException,
  ConflictException,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Body,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  type AuthenticatedRequest,
  BranchContextService,
} from '../../shared/branch-context';
import { AuthGuard, Roles } from '../auth/auth.guard';
import {
  CreateOrderInput,
  OrderPeriod,
  OrderStatus,
  OrdersStoreService,
} from './orders.service';

@Controller('orders')
@UseGuards(AuthGuard)
export class OrdersController {
  constructor(
    private readonly store: OrdersStoreService,
    private readonly branchContext: BranchContextService,
  ) {}

  @Get()
  async list(
    @Req() request: AuthenticatedRequest,
    @Query('period') period?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.listOrders(validateOrderPeriod(period), scope);
  }

  @Get(':id/receipt')
  async receipt(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.getOrderReceipt(id, scope);
  }

  @Post()
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async create(
    @Body() body: Partial<CreateOrderInput> = {},
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.createOrder(
      validateCreateOrderInput(body),
      request.user.id,
      scope,
    );
  }

  @Patch(':id/status')
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async updateStatus(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Body() body: { status?: OrderStatus } = {},
    @Query('branchId') branchId?: string,
  ) {
    const payload = body ?? {};
    const status = payload.status;
    if (
      !status ||
      ![
        'PENDING',
        'CONFIRMED',
        'PROCESSING',
        'COMPLETED',
        'CANCELLED',
      ].includes(status)
    )
      throw new BadRequestException('Trạng thái đơn hàng không hợp lệ');
    const scope = await this.branchContext.resolveScope(request, branchId);
    const current = await this.store.getOrder(id, scope);
    if (!current) throw new BadRequestException('Không tìm thấy đơn hàng');
    if (current.status === 'CANCELLED' || current.status === 'COMPLETED')
      throw new ConflictException('Không thể thay đổi đơn đã kết thúc');
    return this.store.updateOrderStatus(id, status, scope);
  }
}

function validateOrderPeriod(period?: string): OrderPeriod {
  if (period === undefined) return 'month';
  if (period === 'today' || period === 'week' || period === 'month')
    return period;
  throw new BadRequestException('period phải là today, week hoặc month');
}

function validateCreateOrderInput(
  body: Partial<CreateOrderInput>,
): CreateOrderInput {
  const payload = body ?? {};
  const table = payload.table ?? '';
  if (typeof table !== 'string')
    throw new BadRequestException('table phải là chuỗi');

  const orderTypes = ['Tại quán', 'Mang đi', 'Giao hàng'] as const;
  const orderType = payload.orderType ?? 'Tại quán';
  if (!orderTypes.includes(orderType))
    throw new BadRequestException('Loại đơn hàng không hợp lệ');

  if (!Array.isArray(payload.lines) || payload.lines.length === 0)
    throw new BadRequestException('Đơn hàng phải có ít nhất một món');
  const lines = payload.lines.map((line) => {
    const menuItemId =
      typeof line?.menuItemId === 'string' ? line.menuItemId.trim() : '';
    const quantity = line?.quantity;
    if (!menuItemId || !Number.isInteger(quantity) || quantity <= 0)
      throw new BadRequestException(
        'Mỗi món phải có menuItemId và quantity là số nguyên dương',
      );
    if (!Array.isArray(line.ingredients))
      throw new BadRequestException('Mỗi món phải có danh sách ingredients');
    const ingredients = line.ingredients.map((ingredient) => {
      const ingredientId =
        typeof ingredient?.ingredientId === 'string'
          ? ingredient.ingredientId.trim()
          : '';
      const name =
        typeof ingredient?.name === 'string' ? ingredient.name.trim() : '';
      const amount = ingredient?.amount;
      if (
        !ingredientId ||
        !name ||
        typeof amount !== 'number' ||
        !Number.isFinite(amount) ||
        amount <= 0
      )
        throw new BadRequestException(
          'Mỗi nguyên liệu phải có ingredientId, name và amount là số dương',
        );
      return { ingredientId, name, amount };
    });
    return { menuItemId, quantity, ingredients };
  });

  const customerCount = payload.customerCount;
  if (
    typeof customerCount !== 'number' ||
    !Number.isInteger(customerCount) ||
    customerCount < 0
  ) {
    throw new BadRequestException();
  }
  const serviceFee = payload.serviceFee;
  if (
    typeof serviceFee !== 'number' ||
    !Number.isFinite(serviceFee) ||
    serviceFee < 0
  )
    throw new BadRequestException('serviceFee phải là số không âm');
  if (payload.note !== undefined && typeof payload.note !== 'string')
    throw new BadRequestException('note phải là chuỗi');

  return {
    table: table.trim(),
    orderType,
    lines,
    customerCount,
    serviceFee,
    ...(payload.note?.trim() ? { note: payload.note.trim() } : {}),
  };
}
