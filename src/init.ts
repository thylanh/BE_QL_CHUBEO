import { INestApplication } from '@nestjs/common';

const DEFAULT_ORIGINS = [
  'http://localhost:3000',
  'https://fe-ql-chubeo.vercel.app',
];

const initApp = (app: INestApplication) => {
  const { APP_PREFIX = '/api', CORS_ORIGINS } = process.env;
  const extraOrigins = (CORS_ORIGINS ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const origins = [...new Set([...DEFAULT_ORIGINS, ...extraOrigins])];

  app.setGlobalPrefix(APP_PREFIX);
  app.enableCors({
    origin: origins,
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'x-branch-id',
      'x-grab-signature',
      'x-grab-webhook-token',
    ],
  });
  app.enableShutdownHooks();
  return app;
};
export { initApp };
