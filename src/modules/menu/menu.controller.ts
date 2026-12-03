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
  UseGuards,
} from '@nestjs/common';
import {
  type AuthenticatedRequest,
  BranchContextService,
} from '../../shared/branch-context';
import { AuthGuard, Roles } from '../auth/auth.guard';
import { MenuInput, MenuStoreService } from './menu.service';

@Controller('menu')
@UseGuards(AuthGuard)
export class MenuController {
  constructor(
    private readonly store: MenuStoreService,
    private readonly branchContext: BranchContextService,
  ) {}

  @Get()
  async list(
    @Req() request: AuthenticatedRequest,
    @Query('active') active?: string,
    @Query('branchId') branchId?: string,
  ) {
    if (active !== undefined && active !== 'true' && active !== 'false')
      throw new BadRequestException('active phải là true hoặc false');
    const scope = await this.branchContext.resolveScope(request, branchId);
    const activeFilter = active === undefined ? undefined : active === 'true';
    return this.store.listMenuItems(scope, activeFilter);
  }

  @Get(':id')
  async get(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    const item = await this.store.getMenuItem(id, scope);
    if (!item) throw new BadRequestException('Không tìm thấy món');
    return item;
  }

  @Post()
  @Roles('ADMIN', 'MANAGER')
  async create(
    @Body() body: Partial<MenuInput> = {},
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.store.createMenuItem(validateMenuInput(body, false), scope);
  }

  @Patch(':id')
  @Roles('ADMIN', 'MANAGER')
  async update(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Body() body: Partial<MenuInput> = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    const item = await this.store.updateMenuItem(
      id,
      validateMenuInput(body, true),
      scope,
    );
    if (!item) throw new BadRequestException('Không tìm thấy món');
    return item;
  }

  @Delete(':id')
  @Roles('ADMIN', 'MANAGER')
  async remove(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    const item = await this.store.deleteMenuItem(id, scope);
    if (!item)
      throw new BadRequestException('Không tìm thấy món đang hoạt động');
    return item;
  }
}

function validateMenuInput(
  body: Partial<MenuInput>,
  partial: boolean,
): MenuInput {
  const name = body.name?.trim();
  if (!partial && !name) throw new BadRequestException('Tên món là bắt buộc');
  if (name !== undefined && !name)
    throw new BadRequestException('Tên món không được để trống');
  const price = body.price === undefined ? undefined : Number(body.price);
  if (price !== undefined && (!Number.isFinite(price) || price < 0))
    throw new BadRequestException('Giá món phải là số không âm');
  if (!partial && price === undefined)
    throw new BadRequestException('Giá món là bắt buộc');
  if (body.active !== undefined && typeof body.active !== 'boolean')
    throw new BadRequestException('active phải là boolean');
  if (body.ingredients !== undefined) {
    if (!Array.isArray(body.ingredients))
      throw new BadRequestException('ingredients phải là một mảng');
    for (const ingredient of body.ingredients)
      if (
        !ingredient?.ingredient_id ||
        !Number.isFinite(Number(ingredient.amount)) ||
        Number(ingredient.amount) <= 0
      )
        throw new BadRequestException(
          'Nguyên liệu phải có ingredient_id và amount lớn hơn 0',
        );
  }
  return {
    ...body,
    ...(name === undefined ? {} : { name }),
    ...(price === undefined ? {} : { price }),
  } as MenuInput;
}
