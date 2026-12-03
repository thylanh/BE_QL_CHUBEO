import { Injectable } from '@nestjs/common';
import { BranchScope } from '../../shared/branch-context';
import { OrdersStoreService } from '../orders/orders.service';

@Injectable()
export class ReportsStoreService {
  constructor(private readonly ordersStore: OrdersStoreService) {}

  revenue(
    from: string | undefined,
    to: string | undefined,
    scope: BranchScope,
  ) {
    return this.ordersStore.revenue(from, to, scope);
  }

  bestSelling(
    from: string | undefined,
    to: string | undefined,
    scope: BranchScope,
  ) {
    return this.ordersStore.bestSelling(from, to, scope);
  }
}
