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
  BranchContextService,
} from '../../shared/branch-context';
import { AuthGuard, Roles } from '../auth/auth.guard';
import { UserService } from './user.service';

@Controller('users')
export class UserController {
  constructor(
    private readonly userService: UserService,
    private readonly branchContext: BranchContextService,
  ) {}

  @Get()
  @UseGuards(AuthGuard)
  @Roles('ADMIN')
  async listUsers(@Query('branchId') branchId?: string) {
    return this.userService.listUsers(branchId);
  }

  @Post('register')
  @UseGuards(AuthGuard)
  @Roles('ADMIN')
  async register(
    @Req() request: AuthenticatedRequest,
    @Body()
    body: {
      username?: string;
      password?: string;
      name?: string;
      role?: 'ADMIN' | 'MANAGER' | 'STAFF';
      branchId?: string;
    } = {},
  ) {
    const username = body?.username?.trim() ?? '';
    const password = body?.password ?? '';
    const name = body?.name?.trim() ?? '';
    const role = body?.role ?? 'STAFF';
    if (!username || !password || !name) {
      throw new BadRequestException(
        'Tên đăng nhập, mật khẩu và tên hiển thị là bắt buộc',
      );
    }
    if (password.length < 6) {
      throw new BadRequestException('Mật khẩu phải có ít nhất 6 ký tự');
    }
    if (!['ADMIN', 'MANAGER', 'STAFF'].includes(role)) {
      throw new BadRequestException('Vai trò không hợp lệ');
    }

    const scope = await this.branchContext.resolveScope(
      request,
      body?.branchId,
    );
    return this.userService.register({
      username,
      password,
      name,
      role,
      branchId: scope.branchId,
    });
  }

  @Patch(':id')
  @UseGuards(AuthGuard)
  @Roles('ADMIN')
  async updateUser(
    @Param('id') id: string,
    @Body()
    body: {
      username?: string;
      password?: string;
      name?: string;
      role?: 'ADMIN' | 'MANAGER' | 'STAFF';
      active?: boolean;
      branchId?: string;
    } = {},
  ) {
    return this.userService.updateUser(id, body);
  }

  @Delete(':id')
  @UseGuards(AuthGuard)
  @Roles('ADMIN')
  async deleteUser(@Param('id') id: string) {
    return this.userService.deleteUser(id);
  }
}
