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
import {
  AttendanceApprovalStatus,
  AttendanceService,
  AttendanceStatus,
  UpdateAttendanceInput,
} from './attendance.service';

@Controller('attendance')
@UseGuards(AuthGuard)
export class AttendanceController {
  constructor(
    private readonly attendanceService: AttendanceService,
    private readonly branchContext: BranchContextService,
  ) {}

  @Get()
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async listAttendance(
    @Req() request: AuthenticatedRequest,
    @Query('employeeId') employeeId?: string,
    @Query('month') month?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('approvalStatus') approvalStatus?: string,
    @Query('branchId') branchId?: string,
  ) {
    if (
      approvalStatus !== undefined &&
      !['PENDING', 'APPROVED', 'REJECTED'].includes(approvalStatus)
    ) {
      throw new BadRequestException(
        'approvalStatus phải là PENDING, APPROVED hoặc REJECTED',
      );
    }

    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.attendanceService.listAttendance(
      {
        employeeId,
        month,
        from,
        to,
        approvalStatus: approvalStatus as AttendanceApprovalStatus | undefined,
      },
      scope,
      request.user,
    );
  }

  @Get('summary')
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async summarizeAttendance(
    @Req() request: AuthenticatedRequest,
    @Query('employeeId') employeeId?: string,
    @Query('month') month?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.attendanceService.summarizeAttendance(
      { employeeId, month, from, to },
      scope,
      request.user,
    );
  }

  @Post('check-in')
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async checkIn(
    @Req() request: AuthenticatedRequest,
    @Body() body: { employeeId?: string; note?: string } = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.attendanceService.checkIn(
      body?.employeeId,
      body?.note,
      scope,
      request.user,
    );
  }

  @Post('check-out')
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async checkOut(
    @Req() request: AuthenticatedRequest,
    @Body() body: { employeeId?: string; note?: string } = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.attendanceService.checkOut(
      body?.employeeId,
      body?.note,
      scope,
      request.user,
    );
  }

  @Patch(':id')
  @Roles('ADMIN', 'MANAGER')
  async updateAttendance(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Body() body: Record<string, unknown> = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.attendanceService.updateAttendance(
      id,
      validateAttendanceUpdate(body),
      request.user,
      scope,
    );
  }

  @Patch(':id/approve')
  @Roles('ADMIN', 'MANAGER')
  async approveAttendancePatch(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Body() body: Record<string, unknown> = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.attendanceService.approveAttendance(
      id,
      validateAttendanceUpdate(body),
      request.user,
      scope,
    );
  }

  @Post(':id/approve')
  @Roles('ADMIN', 'MANAGER')
  async approveAttendancePost(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Body() body: Record<string, unknown> = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.attendanceService.approveAttendance(
      id,
      validateAttendanceUpdate(body),
      request.user,
      scope,
    );
  }
}

function validateAttendanceUpdate(
  body: Record<string, unknown> = {},
): UpdateAttendanceInput {
  const input: UpdateAttendanceInput = {};

  if (body.checkIn !== undefined) {
    if (typeof body.checkIn !== 'string' || !body.checkIn.trim()) {
      throw new BadRequestException('checkIn phải là chuỗi ngày giờ hợp lệ');
    }
    input.checkIn = body.checkIn.trim();
  }

  if (body.checkOut !== undefined) {
    if (typeof body.checkOut !== 'string' || !body.checkOut.trim()) {
      throw new BadRequestException('checkOut phải là chuỗi ngày giờ hợp lệ');
    }
    input.checkOut = body.checkOut.trim();
  }

  if (body.totalMinutes !== undefined) {
    const value = Number(body.totalMinutes);
    if (!Number.isInteger(value) || value < 0) {
      throw new BadRequestException('totalMinutes phải là số nguyên không âm');
    }
    input.totalMinutes = value;
  }

  if (body.hoursWorked !== undefined) {
    const value = Number(body.hoursWorked);
    if (!Number.isFinite(value) || value < 0) {
      throw new BadRequestException('hoursWorked phải là số không âm');
    }
    input.hoursWorked = value;
  }

  if (body.overtimeMinutes !== undefined) {
    const value = Number(body.overtimeMinutes);
    if (!Number.isInteger(value) || value < 0) {
      throw new BadRequestException(
        'overtimeMinutes phải là số nguyên không âm',
      );
    }
    input.overtimeMinutes = value;
  }

  if (body.status !== undefined) {
    if (
      typeof body.status !== 'string' ||
      !['PRESENT', 'LATE', 'ABSENT', 'LEAVE'].includes(body.status)
    ) {
      throw new BadRequestException(
        'status phải là PRESENT, LATE, ABSENT hoặc LEAVE',
      );
    }
    input.status = body.status as AttendanceStatus;
  }

  if (body.approvalStatus !== undefined) {
    if (
      typeof body.approvalStatus !== 'string' ||
      !['PENDING', 'APPROVED', 'REJECTED'].includes(body.approvalStatus)
    ) {
      throw new BadRequestException(
        'approvalStatus phải là PENDING, APPROVED hoặc REJECTED',
      );
    }
    input.approvalStatus = body.approvalStatus as AttendanceApprovalStatus;
  }

  if (body.approved !== undefined) {
    if (typeof body.approved !== 'boolean') {
      throw new BadRequestException('approved phải là boolean');
    }
    input.approved = body.approved;
  }

  if (body.reason !== undefined) {
    if (typeof body.reason !== 'string') {
      throw new BadRequestException('reason phải là chuỗi');
    }
    input.reason = body.reason;
  }

  if (body.note !== undefined) {
    if (typeof body.note !== 'string') {
      throw new BadRequestException('note phải là chuỗi');
    }
    input.note = body.note;
  }

  return input;
}
