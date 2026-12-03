import {
  BadRequestException,
  Body,
  Controller,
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
import { PayrollService } from './payroll.service';

@Controller('payroll')
@UseGuards(AuthGuard)
export class PayrollController {
  constructor(
    private readonly payrollService: PayrollService,
    private readonly branchContext: BranchContextService,
  ) {}

  @Get()
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async listPayroll(
    @Req() request: AuthenticatedRequest,
    @Query('employeeId') employeeId?: string,
    @Query('month') month?: string,
    @Query('branchId') branchId?: string,
  ) {
    if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new BadRequestException('month phải có định dạng YYYY-MM');
    }

    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.payrollService.listPayroll(
      employeeId,
      month,
      scope,
      request.user,
    );
  }

  @Get('my')
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async listMyPayroll(
    @Req() request: AuthenticatedRequest,
    @Query('month') month?: string,
    @Query('branchId') branchId?: string,
  ) {
    if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new BadRequestException('month phải có định dạng YYYY-MM');
    }

    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.payrollService.listMyPayroll(month, scope, request.user);
  }

  @Post('calculate')
  @Roles('ADMIN', 'MANAGER')
  async calculatePayroll(
    @Req() request: AuthenticatedRequest,
    @Body()
    body: {
      employeeId?: string;
      month?: string;
      hourlyRate?: number;
      baseSalary?: number;
      bonus?: number;
      deduction?: number;
    } = {},
    @Query('branchId') branchId?: string,
  ) {
    const employeeId = body.employeeId?.trim();
    if (!employeeId) {
      throw new BadRequestException('employeeId là bắt buộc');
    }

    if (
      body.month !== undefined &&
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(body.month)
    ) {
      throw new BadRequestException('month phải có định dạng YYYY-MM');
    }

    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.payrollService.calculatePayroll(
      employeeId,
      {
        month: body.month,
        hourlyRate:
          body.hourlyRate === undefined ? undefined : Number(body.hourlyRate),
        baseSalary:
          body.baseSalary === undefined ? undefined : Number(body.baseSalary),
        bonus: body.bonus === undefined ? undefined : Number(body.bonus),
        deduction:
          body.deduction === undefined ? undefined : Number(body.deduction),
      },
      scope,
    );
  }

  @Patch(':id')
  @Roles('ADMIN', 'MANAGER')
  async updatePayroll(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Body()
    body: {
      hourlyRate?: number;
      baseSalary?: number;
      bonus?: number;
      deduction?: number;
      totalMinutes?: number;
    } = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.payrollService.updatePayroll(
      id,
      {
        hourlyRate:
          body.hourlyRate === undefined ? undefined : Number(body.hourlyRate),
        baseSalary:
          body.baseSalary === undefined ? undefined : Number(body.baseSalary),
        bonus: body.bonus === undefined ? undefined : Number(body.bonus),
        deduction:
          body.deduction === undefined ? undefined : Number(body.deduction),
        totalMinutes:
          body.totalMinutes === undefined
            ? undefined
            : Number(body.totalMinutes),
      },
      scope,
    );
  }

  @Patch(':id/confirm')
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async confirmPayrollPatch(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.payrollService.confirmPayroll(id, request.user, scope);
  }

  @Post(':id/confirm')
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async confirmPayrollPost(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.payrollService.confirmPayroll(id, request.user, scope);
  }

  @Patch(':id/pay')
  @Roles('ADMIN', 'MANAGER')
  async markPaid(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.payrollService.markPaid(id, scope);
  }
}
