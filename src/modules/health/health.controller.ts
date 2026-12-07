import {
  Controller,
  Get,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { DatabaseService } from '../../shared/database.service';

@Injectable()
export class HealthService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HealthService.name);
  private keepAliveTimer?: NodeJS.Timeout;

  constructor(private readonly database: DatabaseService) {}

  onModuleInit() {
    const keepAliveUrl = process.env.KEEP_ALIVE_URL?.trim();
    if (!keepAliveUrl) return;

    const intervalMs = Number(process.env.KEEP_ALIVE_INTERVAL_MS ?? 600000);
    if (!Number.isFinite(intervalMs) || intervalMs < 60000) return;

    this.keepAliveTimer = setInterval(() => {
      const vnHour = new Date(Date.now() + 7 * 60 * 60 * 1000).getUTCHours();
      if (vnHour < 7 || vnHour >= 23) return;
      void fetch(keepAliveUrl).catch((error: unknown) => {
        this.logger.warn(
          `Keep-alive ping thất bại: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
    }, intervalMs);
    this.keepAliveTimer.unref();
  }

  onModuleDestroy() {
    if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
  }

  async check() {
    let databaseStatus: 'up' | 'down' = 'up';
    try {
      await this.database.query('SELECT 1');
    } catch {
      databaseStatus = 'down';
    }

    return {
      status: databaseStatus === 'up' ? 'ok' : 'degraded',
      database: databaseStatus,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
    };
  }
}

@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  check() {
    return this.health.check();
  }
}
