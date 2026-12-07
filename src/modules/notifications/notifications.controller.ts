import {
  BadRequestException,
  Controller,
  Get,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  type AuthenticatedRequest,
  BranchContextService,
} from '../../shared/branch-context';
import { AuthGuard, Roles } from '../auth/auth.guard';
import { NotificationsService } from './notifications.service';

@Controller('notifications')
@UseGuards(AuthGuard)
export class NotificationsController {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly branchContext: BranchContextService,
  ) {}

  @Get()
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async list(
    @Req() request: AuthenticatedRequest,
    @Query('limit') limit?: string,
    @Query('branchId') branchId?: string,
  ) {
    let parsedLimit = 30;
    if (limit !== undefined) {
      if (!limit.trim() || !/^\d+$/.test(limit.trim())) {
        throw new BadRequestException('limit phải là số nguyên từ 1 đến 100');
      }
      parsedLimit = Number(limit.trim());
      if (parsedLimit < 1 || parsedLimit > 100) {
        throw new BadRequestException('limit phải là số nguyên từ 1 đến 100');
      }
    }

    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.notifications.list(scope, request.user, parsedLimit);
  }
}
