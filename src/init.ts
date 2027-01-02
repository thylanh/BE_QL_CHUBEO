import { INestApplication } from '@nestjs/common';
import * as express from 'express';
import type { NextFunction, Request, Response } from 'express';

const DEFAULT_ORIGINS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'https://fe-ql-chubeo.vercel.app',
];

/**
 * Tolerantly parses MacroDroid / Notification Forwarder webhook payloads even when:
 * - Content-Type is text/plain or omitted
 * - {not_text} contains raw multiline newlines or unescaped double quotes (e.g. Mẹt Đặc Biệt "Một" Người)
 * - Body is x-www-form-urlencoded or raw plain text
 */
export function parseLenientWebhookRawBody(
  rawText: string,
  contentType = '',
): Record<string, unknown> {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {};
  }

  // 1. Standard valid JSON
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    if (typeof parsed === 'string') {
      return { text: parsed };
    }
  } catch {
    // Fall through to lenient MacroDroid recovery
  }

  // 2. URL-encoded form body (e.g. title=...&text=...)
  const ctLower = contentType.toLowerCase();
  if (
    ctLower.includes('application/x-www-form-urlencoded') ||
    (!trimmed.startsWith('{') &&
      trimmed.includes('=') &&
      /(?:^|&)(?:title|text|body|message|app|code)=/i.test(trimmed))
  ) {
    const params = new URLSearchParams(trimmed);
    const out: Record<string, unknown> = {};
    for (const [k, v] of params.entries()) {
      out[k] = v;
    }
    if (Object.keys(out).length > 0) {
      return out;
    }
  }

  // 3. Broken JSON from MacroDroid string substitution (unescaped newlines / quotes inside {not_text})
  if (trimmed.startsWith('{')) {
    const out: Record<string, unknown> = { _rawBodyText: trimmed };
    const extractField = (key: string, nextKeys: string[]): string | null => {
      const nextAlternation = nextKeys
        .map((k) => `"${k}"\\s*:`)
        .concat(['\\}\\s*$'])
        .join('|');
      const regex = new RegExp(
        `"${key}"\\s*:\\s*"([\\s\\S]*?)"\\s*(?:,\\s*(?=${nextAlternation})|(?=\\}\\s*$))`,
        'i',
      );
      const m = trimmed.match(regex);
      return m ? m[1].trim() : null;
    };

    const allKeys = [
      'title',
      'text',
      'body',
      'message',
      'rawText',
      'app',
      'appName',
      'packageName',
      'platform',
      'orderID',
      'shortOrderNumber',
    ];
    for (const key of allKeys) {
      const val = extractField(
        key,
        allKeys.filter((k) => k !== key),
      );
      if (val !== null) {
        out[key] = val;
      }
    }

    if (out.title || out.text || out.body || out.message) {
      return out;
    }
  }

  // 4. Plain text body (e.g. MacroDroid configured with plain "{not_title}\n{not_text}")
  return { text: trimmed };
}

const initApp = (app: INestApplication) => {
  const { APP_PREFIX = '/api', CORS_ORIGINS } = process.env;
  const extraOrigins = (CORS_ORIGINS ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const origins = [...new Set([...DEFAULT_ORIGINS, ...extraOrigins])];

  const jsonParser = express.json({ limit: '15mb' });
  const urlencodedParser = express.urlencoded({
    extended: true,
    limit: '15mb',
  });

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (/\/integrations\/(?:grabfood|shopeefood)\/webhook/i.test(req.url)) {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer | string) => {
        chunks.push(
          Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)),
        );
      });
      req.on('end', () => {
        const rawText = Buffer.concat(chunks).toString('utf8');
        const ct =
          typeof req.headers['content-type'] === 'string'
            ? req.headers['content-type']
            : '';
        req.body = parseLenientWebhookRawBody(rawText, ct);
        next();
      });
      req.on('error', (err) => next(err));
      return;
    }

    jsonParser(req, res, (err?: unknown) => {
      if (err) return next(err);
      urlencodedParser(req, res, next);
    });
  });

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
