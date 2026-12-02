import { Injectable } from '@nestjs/common';
import { TenantScope } from '../../shared/tenant-context';
import { OrdersStoreService } from '../orders/orders.service';

@Injectable()
export class ReportsStoreService {
  constructor(private readonly ordersStore: OrdersStoreService) {}

  revenue(
    from: string | undefined,
    to: string | undefined,
    scope: TenantScope,
  ) {
    return this.ordersStore.revenue(from, to, scope);
  }

  bestSelling(
    from: string | undefined,
    to: string | undefined,
    scope: TenantScope,
  ) {
    return this.ordersStore.bestSelling(from, to, scope);
  }
}
