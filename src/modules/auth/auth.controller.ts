import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  clearAuthCookie,
  extractSessionToken,
  setAuthCookie,
} from '../../shared/auth-cookie';
import type { AuthenticatedRequest } from '../../shared/branch-context';
import { AuthGuard, Roles } from './auth.guard';
import { AuthService } from './auth.service';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login')
  async login(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Body()
    body: { username?: string; password?: string; branchId?: string } = {},
  ) {
    const username = body?.username ?? '';
    const password = body?.password ?? '';
    const result = await this.authService.login(
      username,
      password,
      body?.branchId,
    );
    setAuthCookie(request, response, result.accessToken);
    return result;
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
    @Body() body: { branchId?: string } = {},
  ) {
    const branchId = body?.branchId?.trim();
    if (!branchId) {
      throw new BadRequestException('branchId là bắt buộc');
    }
    const token = extractSessionToken(request) ?? '';
    return this.authService.switchBranch(token, request.user, branchId);
  }

  @Post('logout')
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const token = extractSessionToken(request) ?? '';
    if (token) {
      await this.authService.logout(token);
    }
    clearAuthCookie(request, response);
    return { message: 'Đã đăng xuất' };
  }
}
