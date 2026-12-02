import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../../shared/tenant-context';
import { AuthGuard, Roles } from './auth.guard';
import { AuthService } from './auth.service';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login')
  async login(
    @Body()
    body: { username?: string; password?: string; branchId?: string } = {},
  ) {
    const username = body?.username ?? '';
    const password = body?.password ?? '';
    return this.authService.login(username, password, body?.branchId);
  }

  @Get('me')
  @UseGuards(AuthGuard)
  async me(@Req() request: AuthenticatedRequest) {
    return this.authService.me(request.user);
  }

  @Post('switch-branch')
  @UseGuards(AuthGuard)
  @Roles('ADMIN')
  async switchBranch(
    @Req() request: AuthenticatedRequest,
    @Headers('authorization') authorization?: string,
    @Body() body: { branchId?: string } = {},
  ) {
    const branchId = body?.branchId?.trim();
    if (!branchId) {
      throw new BadRequestException('branchId là bắt buộc');
    }
    const token = authorization?.replace(/^Bearer\s+/i, '') ?? '';
    return this.authService.switchBranch(token, request.user, branchId);
  }

  @Post('logout')
  async logout(@Headers('authorization') authorization?: string) {
    await this.authService.logout(
      authorization?.replace(/^Bearer\s+/i, '') ?? '',
    );
    return { message: 'Đã đăng xuất' };
  }
}
