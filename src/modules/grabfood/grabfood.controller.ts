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
import type { DeliveryPlatform } from './grabfood.parser';
import {
  type AiParseDeliveryOrderInput,
  type CreatePreviewDeliveryOrderInput,
  GrabFoodService,
  type SimulateGrabOrderInput,
  type UpdateGrabFoodConfigInput,
} from './grabfood.service';

function mergeWebhookPayload(
  query: Record<string, unknown> = {},
  body: Record<string, unknown> = {},
): Record<string, unknown> {
  const restQuery = { ...query };
  delete restQuery.token;
  return {
    ...restQuery,
    ...(body && typeof body === 'object' ? body : {}),
  };
}

@Controller('integrations/grabfood')
export class GrabFoodController {
  constructor(
    private readonly grabfood: GrabFoodService,
    private readonly branchContext: BranchContextService,
  ) {}

  @Post('webhook/:token')
  @HttpCode(200)
  async webhookWithTokenPost(
    @Param('token') token: string,
    @Query() query: Record<string, unknown> = {},
    @Body() body: Record<string, unknown> = {},
    @Headers('x-grab-signature') signature?: string,
  ) {
    return this.grabfood.handleIncomingWebhook({
      webhookToken: token,
      signatureHeader: signature,
      rawBody: mergeWebhookPayload(query, body),
    });
  }

  @Get('webhook/:token')
  @HttpCode(200)
  async webhookWithTokenGet(
    @Param('token') token: string,
    @Query() query: Record<string, unknown> = {},
  ) {
    return this.grabfood.handleIncomingWebhook({
      webhookToken: token,
      rawBody: mergeWebhookPayload(query, {}),
    });
  }

  @Post('webhook')
  @HttpCode(200)
  async webhookRootPost(
    @Query() query: Record<string, unknown> = {},
    @Body() body: Record<string, unknown> = {},
    @Headers('x-grab-signature') signature?: string,
    @Headers('x-grab-webhook-token') headerToken?: string,
    @Query('token') queryToken?: string,
  ) {
    return this.grabfood.handleIncomingWebhook({
      webhookToken: headerToken || queryToken || undefined,
      signatureHeader: signature,
      rawBody: mergeWebhookPayload(query, body),
    });
  }

  @Get('webhook')
  @HttpCode(200)
  async webhookRootGet(
    @Query() query: Record<string, unknown> = {},
    @Headers('x-grab-webhook-token') headerToken?: string,
    @Query('token') queryToken?: string,
  ) {
    return this.grabfood.handleIncomingWebhook({
      webhookToken: headerToken || queryToken || undefined,
      rawBody: mergeWebhookPayload(query, {}),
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
    @Query('platform') platform?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    const targetPlatform: DeliveryPlatform =
      platform?.toUpperCase() === 'SHOPEEFOOD' ? 'SHOPEEFOOD' : 'GRABFOOD';
    return this.grabfood.regenerateWebhookToken(scope, targetPlatform);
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

  @Post('ai-parse')
  @UseGuards(AuthGuard)
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async aiParse(
    @Req() request: AuthenticatedRequest,
    @Body() body: AiParseDeliveryOrderInput = {},
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.grabfood.aiParseOrderScreenshot(body ?? {}, scope);
  }

  @Post('create-from-preview')
  @UseGuards(AuthGuard)
  @Roles('ADMIN', 'MANAGER', 'STAFF')
  async createFromPreview(
    @Req() request: AuthenticatedRequest,
    @Body() body: CreatePreviewDeliveryOrderInput,
    @Query('branchId') branchId?: string,
  ) {
    const scope = await this.branchContext.resolveScope(request, branchId);
    return this.grabfood.createOrderFromPreview(body, scope, request.user?.id);
  }
}

@Controller('integrations/shopeefood')
export class ShopeeFoodController {
  constructor(private readonly grabfood: GrabFoodService) {}

  @Post('webhook/:token')
  @HttpCode(200)
  async webhookWithTokenPost(
    @Param('token') token: string,
    @Query() query: Record<string, unknown> = {},
    @Body() body: Record<string, unknown> = {},
  ) {
    return this.grabfood.handleIncomingWebhook({
      webhookToken: token,
      rawBody: mergeWebhookPayload(query, body),
      explicitPlatform: 'SHOPEEFOOD',
    });
  }

  @Get('webhook/:token')
  @HttpCode(200)
  async webhookWithTokenGet(
    @Param('token') token: string,
    @Query() query: Record<string, unknown> = {},
  ) {
    return this.grabfood.handleIncomingWebhook({
      webhookToken: token,
      rawBody: mergeWebhookPayload(query, {}),
      explicitPlatform: 'SHOPEEFOOD',
    });
  }

  @Post('webhook')
  @HttpCode(200)
  async webhookRootPost(
    @Query() query: Record<string, unknown> = {},
    @Body() body: Record<string, unknown> = {},
    @Query('token') queryToken?: string,
  ) {
    return this.grabfood.handleIncomingWebhook({
      webhookToken: queryToken || undefined,
      rawBody: mergeWebhookPayload(query, body),
      explicitPlatform: 'SHOPEEFOOD',
    });
  }

  @Get('webhook')
  @HttpCode(200)
  async webhookRootGet(
    @Query() query: Record<string, unknown> = {},
    @Query('token') queryToken?: string,
  ) {
    return this.grabfood.handleIncomingWebhook({
      webhookToken: queryToken || undefined,
      rawBody: mergeWebhookPayload(query, {}),
      explicitPlatform: 'SHOPEEFOOD',
    });
  }
}
