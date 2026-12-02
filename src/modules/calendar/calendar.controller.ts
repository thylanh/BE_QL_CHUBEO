import {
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
  TenantContextService,
} from '../../shared/tenant-context';
import { AuthGuard } from '../auth/auth.guard';
import type { CalendarEvent, CreateCalendarInput } from './calendar.service';
import { CalendarStoreService } from './calendar.service';

@Controller('calendar')
@UseGuards(AuthGuard)
export class CalendarController {
  constructor(
    private readonly store: CalendarStoreService,
    private readonly tenantContext: TenantContextService,
  ) {}

  @Get()
  async list(
    @Req() request: AuthenticatedRequest,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
  ): Promise<CalendarEvent[]> {
    const scope = await this.tenantContext.resolveScope(request, branchId);
    return this.store.list(from, to, scope);
  }

  @Post()
  async create(
    @Req() request: AuthenticatedRequest,
    @Body() body: Partial<CreateCalendarInput> = {},
    @Query('branchId') branchId?: string,
  ): Promise<CalendarEvent> {
    const scope = await this.tenantContext.resolveScope(request, branchId);
    return this.store.create(body, scope);
  }

  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Body() body: Partial<CreateCalendarInput> = {},
    @Query('branchId') branchId?: string,
  ): Promise<CalendarEvent> {
    const scope = await this.tenantContext.resolveScope(request, branchId);
    return this.store.update(id, body, scope);
  }

  @Delete(':id')
  async delete(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ): Promise<CalendarEvent> {
    const scope = await this.tenantContext.resolveScope(request, branchId);
    return this.store.delete(id, scope);
  }
}
