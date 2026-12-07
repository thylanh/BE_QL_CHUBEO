import { CookieOptions, Request, Response } from 'express';

export const AUTH_COOKIE_NAME = 'access_token';
const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function extractSessionToken(request: Request): string | undefined {
  const authHeader = request.headers.authorization;
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]?.trim()) {
      return match[1].trim();
    }
  }

  const rawCookie = request.headers.cookie;
  if (typeof rawCookie !== 'string' || !rawCookie.trim()) {
    return undefined;
  }

  for (const part of rawCookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === AUTH_COOKIE_NAME || key === 'accessToken') {
      const value = part.slice(idx + 1).trim();
      if (!value) continue;
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }

  return undefined;
}

export function buildAuthCookieOptions(request: Request): CookieOptions {
  const forwardedProto = request.headers['x-forwarded-proto'];
  const isHttps =
    request.secure ||
    forwardedProto === 'https' ||
    (Array.isArray(forwardedProto) && forwardedProto.includes('https'));
  const isProduction = process.env.NODE_ENV === 'production';
  const secure = isProduction || isHttps;

  return {
    httpOnly: true,
    secure,
    sameSite: secure ? 'none' : 'lax',
    path: '/',
    maxAge: SESSION_MAX_AGE_MS,
  };
}

export function setAuthCookie(
  request: Request,
  response: Response,
  token: string,
) {
  response.cookie(AUTH_COOKIE_NAME, token, buildAuthCookieOptions(request));
}

export function clearAuthCookie(request: Request, response: Response) {
  const options = buildAuthCookieOptions(request);
  response.clearCookie(AUTH_COOKIE_NAME, {
    httpOnly: options.httpOnly,
    secure: options.secure,
    sameSite: options.sameSite,
    path: options.path,
  });
}
