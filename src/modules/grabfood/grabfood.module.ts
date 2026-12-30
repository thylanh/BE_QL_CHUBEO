import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { OrdersModule } from '../orders/orders.module';
import { GrabFoodController } from './grabfood.controller';
import { GrabFoodService } from './grabfood.service';

@Module({
  imports: [AuthModule, OrdersModule],
  controllers: [GrabFoodController],
  providers: [GrabFoodService],
  exports: [GrabFoodService],
})
export class GrabFoodModule {}
