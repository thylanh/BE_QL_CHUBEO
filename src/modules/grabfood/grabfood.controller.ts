import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Put,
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
  GrabFoodService,
  type SimulateGrabOrderInput,
  type UpdateGrabFoodConfigInput,
} from './grabfood.service';

@Controller('integrations/grabfood')
export class GrabFoodController {
  constructor(
    private readonly grabfood: GrabFoodService,
    private readonly branchContext: BranchContextService,
  ) {}

  // Public Webhook for GrabFood Partner API & GrabMerchant Notification Forwarders (per-branch token)
  @Post('webhook/:token')
  @HttpCode(200)
  async webhookWithToken(
    @Param('token') token: string,
    @Body() body: Record<string, unknown> = {},
    @Headers('x-grab-signature') signature?: string,
  ) {
    return this.grabfood.handleIncomingWebhook({
      webhookToken: token,
      signatureHeader: signature,
      rawBody: body ?? {},
    });
  }

  // Public Webhook for GrabFood Partner Portal (resolves branch by merchantID or x-grab-webhook-token)
  @Post('webhook')
  @HttpCode(200)
  async webhookRoot(
    @Body() body: Record<string, unknown> = {},
    @Headers('x-grab-signature') signature?: string,
    @Headers('x-grab-webhook-token') headerToken?: string,
    @Query('token') queryToken?: string,
  ) {
    return this.grabfood.handleIncomingWebhook({
      webhookToken: headerToken || queryToken || undefined,
      signatureHeader: signature,
      rawBody: body ?? {},
    });
  }

  @Get('config')
  @UseGuards(AuthGuard)
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async getConfig(
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.grabfood.getConfig(scope);
  }

  @Put('config')
  @UseGuards(AuthGuard)
  @Roles('ADMIN', 'MANAGER')
  async updateConfig(
    @Req() request: AuthenticatedRequest,
    @Body() body: UpdateGrabFoodConfigInput = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.grabfood.updateConfig(body ?? {}, scope);
  }

  @Post('regenerate-token')
  @UseGuards(AuthGuard)
  @Roles('ADMIN', 'MANAGER')
  async regenerateToken(
    @Req() request: AuthenticatedRequest,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.grabfood.regenerateWebhookToken(scope);
  }

  @Get('logs')
  @UseGuards(AuthGuard)
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async listLogs(
    @Req() request: AuthenticatedRequest,
    @Query('limit') limit?: string,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.grabfood.listLogs(scope, limit ? Number(limit) : 25);
  }

  @Post('simulate')
  @UseGuards(AuthGuard)
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async simulate(
    @Req() request: AuthenticatedRequest,
    @Body() body: SimulateGrabOrderInput = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.grabfood.simulateIncomingOrder(
      body ?? {},
      scope,
      request.user?.id,
    );
  }
}
