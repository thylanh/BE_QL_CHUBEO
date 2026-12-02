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
  TenantContextService,
} from '../../shared/tenant-context';
import { AuthGuard, Roles } from '../auth/auth.guard';
import { EmployeesService } from './employees.service';

@Controller('employees')
@UseGuards(AuthGuard)
export class EmployeesController {
  constructor(
    private readonly service: EmployeesService,
    private readonly tenantContext: TenantContextService,
  ) {}

  @Get()
  @Roles('ADMIN', 'MANAGER')
  async listEmployees(
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.tenantContext.resolveScope(request, branchId);
    return this.service.listEmployees(scope);
  }

  @Get('attendance')
  @Roles('ADMIN', 'MANAGER')
  async listAttendance(
    @Req() request: AuthenticatedRequest,
    @Query('employeeId') employeeId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.tenantContext.resolveScope(request, branchId);
    return this.service.listAttendance(employeeId, from, to, scope);
  }

  @Get('payrolls')
  @Roles('ADMIN', 'MANAGER')
  async listPayrolls(
    @Req() request: AuthenticatedRequest,
    @Query('employeeId') employeeId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.tenantContext.resolveScope(request, branchId);
    return this.service.listPayrolls(employeeId, from, to, scope);
  }

  @Get(':id')
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async getEmployee(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.tenantContext.resolveScope(request, branchId);
    return this.service.getEmployee(id, scope);
  }

  @Post()
  @Roles('ADMIN', 'MANAGER')
  async createEmployee(
    @Body() body: Record<string, unknown> = {},
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.tenantContext.resolveScope(request, branchId);
    return this.service.createEmployee(normalizeEmployeeInput(body), scope);
  }

  @Patch(':id')
  @Roles('ADMIN', 'MANAGER')
  async updateEmployee(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Body() body: Record<string, unknown> = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.tenantContext.resolveScope(request, branchId);
    return this.service.updateEmployee(id, normalizeEmployeeInput(body), scope);
  }

  @Delete(':id')
  @Roles('ADMIN')
  async deleteEmployee(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.tenantContext.resolveScope(request, branchId);
    return this.service.deleteEmployee(id, scope);
  }

  @Post('attendance')
  @Roles('ADMIN', 'MANAGER')
  async markAttendance(
    @Body() body: Record<string, unknown> = {},
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const employeeId =
      typeof body.employeeId === 'string' ? body.employeeId.trim() : '';
    if (!employeeId) {
      throw new BadRequestException('employeeId là bắt buộc');
    }

    const scope = await this.tenantContext.resolveScope(request, branchId);
    return this.service.markAttendance(
      {
        employeeId,
        workDate: typeof body.workDate === 'string' ? body.workDate : undefined,
        checkIn: typeof body.checkIn === 'string' ? body.checkIn : undefined,
        checkOut: typeof body.checkOut === 'string' ? body.checkOut : undefined,
        status:
          typeof body.status === 'string' &&
          ['PRESENT', 'LATE', 'ABSENT', 'LEAVE', 'OFF', 'HOLIDAY'].includes(
            body.status,
          )
            ? (body.status as
                'PRESENT' | 'LATE' | 'ABSENT' | 'LEAVE' | 'OFF' | 'HOLIDAY')
            : undefined,
        note: typeof body.note === 'string' ? body.note : undefined,
      },
      scope,
    );
  }

  @Post('payrolls/generate')
  @Roles('ADMIN', 'MANAGER')
  async generatePayroll(
    @Req() request: AuthenticatedRequest,
    @Body()
    body: {
      employeeId?: string;
      periodStart?: string;
      periodEnd?: string;
      allowance?: number;
      deduction?: number;
      overtimeHours?: number;
      paid?: boolean;
    } = {},
    @Query('branchId') branchId?: string,
  ) {
    const employeeId = body.employeeId?.trim();
    if (!employeeId) {
      throw new BadRequestException('employeeId là bắt buộc');
    }

    const scope = await this.tenantContext.resolveScope(request, branchId);
    return this.service.generatePayroll(
      employeeId,
      {
        periodStart: body.periodStart ?? new Date().toISOString().slice(0, 10),
        periodEnd: body.periodEnd ?? new Date().toISOString().slice(0, 10),
        allowance: Number(body.allowance ?? 0),
        deduction: Number(body.deduction ?? 0),
        overtimeHours: Number(body.overtimeHours ?? 0),
        paid: Boolean(body.paid),
      },
      scope,
    );
  }
}

function normalizeEmployeeInput(body: Record<string, unknown>) {
  const fullName =
    typeof body.fullName === 'string' ? body.fullName.trim() : undefined;
  const code = typeof body.code === 'string' ? body.code.trim() : undefined;
  const userId =
    typeof body.userId === 'string' ? body.userId.trim() || null : null;
  const email =
    typeof body.email === 'string' ? body.email.trim() || undefined : undefined;
  const phone =
    typeof body.phone === 'string' ? body.phone.trim() || undefined : undefined;
  const department =
    typeof body.department === 'string'
      ? body.department.trim() || undefined
      : undefined;
  const position =
    typeof body.position === 'string'
      ? body.position.trim() || undefined
      : undefined;
  const hireDate =
    typeof body.hireDate === 'string' ? body.hireDate : undefined;
  const status =
    typeof body.status === 'string' &&
    ['ACTIVE', 'INACTIVE', 'RESIGNED'].includes(body.status)
      ? (body.status as 'ACTIVE' | 'INACTIVE' | 'RESIGNED')
      : undefined;
  const baseSalary =
    typeof body.baseSalary === 'number' ? body.baseSalary : undefined;
  const note =
    typeof body.note === 'string' ? body.note.trim() || undefined : undefined;

  return {
    userId,
    code,
    fullName,
    email,
    phone,
    department,
    position,
    hireDate,
    status,
    baseSalary,
    note,
  };
}
