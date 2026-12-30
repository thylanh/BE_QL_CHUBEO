import { Module } from '@nestjs/common';
import { AuthModule } from './modules/auth/auth.module';
import { UserModule } from './modules/user/user.module';
import { OrdersModule } from './modules/orders/orders.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { ReportsModule } from './modules/reports/reports.module';
import { UploadsModule } from './modules/uploads/uploads.module';
import { MenuModule } from './modules/menu/menu.module';
import { CalendarModule } from './modules/calendar/calendar.module';
import { EmployeesModule } from './modules/employees/employees.module';
import { AttendanceModule } from './modules/attendance/attendance.module';
import { PayrollModule } from './modules/payroll/payroll.module';
import { CashbookModule } from './modules/cashbook/cashbook.module';
import { BranchesModule } from './modules/branches/branches.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { HealthModule } from './modules/health/health.module';
import { GrabFoodModule } from './modules/grabfood/grabfood.module';
import { DatabaseModule } from './shared/database.module';

@Module({
  imports: [
    DatabaseModule,
    AuthModule,
    UserModule,
    OrdersModule,
    InventoryModule,
    ReportsModule,
    UploadsModule,
    MenuModule,
    CalendarModule,
    EmployeesModule,
    AttendanceModule,
    PayrollModule,
    CashbookModule,
    BranchesModule,
    NotificationsModule,
    HealthModule,
    GrabFoodModule,
  ],
})
export class AppModule {}
