import {
  BadRequestException,
  Body,
  Controller,
  Get,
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
import { AttendanceService } from './attendance.service';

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
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.attendanceService.listAttendance(employeeId, scope);
  }

  @Post('check-in')
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async checkIn(
    @Req() request: AuthenticatedRequest,
    @Body() body: { employeeId?: string; note?: string } = {},
    @Query('branchId') branchId?: string,
  ) {
    const employeeId = body.employeeId?.trim();
    if (!employeeId) {
      throw new BadRequestException('employeeId là bắt buộc');
    }

    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.attendanceService.checkIn(employeeId, body.note, scope);
  }

  @Post('check-out')
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async checkOut(
    @Req() request: AuthenticatedRequest,
    @Body() body: { employeeId?: string; note?: string } = {},
    @Query('branchId') branchId?: string,
  ) {
    const employeeId = body.employeeId?.trim();
    if (!employeeId) {
      throw new BadRequestException('employeeId là bắt buộc');
    }

    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.attendanceService.checkOut(employeeId, body.note, scope);
  }
}
