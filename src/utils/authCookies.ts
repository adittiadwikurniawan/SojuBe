import type { CookieOptions, Request, Response } from 'express';

export const ADMIN_ACCESS_COOKIE = 'soju_admin_access' as const;
export const ADMIN_REFRESH_COOKIE = 'soju_admin_refresh' as const;
export const CUSTOMER_ACCESS_COOKIE = 'soju_customer_access' as const;
export const CUSTOMER_REFRESH_COOKIE = 'soju_customer_refresh' as const;

export const ACCESS_COOKIE_MAX_AGE_MS = 30 * 60 * 1000; // 30 menit
export const REFRESH_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 hari

export function parseCookies(cookieHeader?: string): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const rawVal = pair.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

function getBaseCookieOptions(maxAgeMs: number, path = '/'): CookieOptions {
  const isProd = process.env.NODE_ENV === 'production';
  const cookieDomain = process.env.COOKIE_DOMAIN?.trim() || undefined;
  const sameSiteEnv = process.env.COOKIE_SAMESITE?.trim().toLowerCase();
  const sameSite: 'lax' | 'strict' | 'none' =
    sameSiteEnv === 'strict'
      ? 'strict'
      : sameSiteEnv === 'none' && isProd
        ? 'none'
        : 'lax';

  return {
    httpOnly: true,
    secure: isProd || sameSite === 'none',
    sameSite,
    path,
    maxAge: maxAgeMs,
    ...(cookieDomain ? { domain: cookieDomain } : {}),
  };
}

export function setAdminAuthCookies(
  res: Response,
  tokens: { accessToken: string; refreshToken?: string }
): void {
  res.cookie(ADMIN_ACCESS_COOKIE, tokens.accessToken, getBaseCookieOptions(ACCESS_COOKIE_MAX_AGE_MS, '/'));
  if (tokens.refreshToken) {
    res.cookie(
      ADMIN_REFRESH_COOKIE,
      tokens.refreshToken,
      getBaseCookieOptions(REFRESH_COOKIE_MAX_AGE_MS, '/')
    );
  }
}

export function clearAdminAuthCookies(res: Response): void {
  const clearOpts = getBaseCookieOptions(0, '/');
  delete clearOpts.maxAge;
  res.clearCookie(ADMIN_ACCESS_COOKIE, clearOpts);
  res.clearCookie(ADMIN_REFRESH_COOKIE, clearOpts);
}

export function setCustomerAuthCookies(
  res: Response,
  tokens: { accessToken: string; refreshToken?: string }
): void {
  res.cookie(
    CUSTOMER_ACCESS_COOKIE,
    tokens.accessToken,
    getBaseCookieOptions(ACCESS_COOKIE_MAX_AGE_MS, '/')
  );
  if (tokens.refreshToken) {
    res.cookie(
      CUSTOMER_REFRESH_COOKIE,
      tokens.refreshToken,
      getBaseCookieOptions(REFRESH_COOKIE_MAX_AGE_MS, '/')
    );
  }
}

export function clearCustomerAuthCookies(res: Response): void {
  const clearOpts = getBaseCookieOptions(0, '/');
  delete clearOpts.maxAge;
  res.clearCookie(CUSTOMER_ACCESS_COOKIE, clearOpts);
  res.clearCookie(CUSTOMER_REFRESH_COOKIE, clearOpts);
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    return token.length > 0 ? token : null;
  }
  return null;
}

export function getAdminAccessTokenFromRequest(req: Request): string | null {
  const bearer = extractBearerToken(req);
  if (bearer) return bearer;
  const cookies = parseCookies(req.headers.cookie);
  return cookies[ADMIN_ACCESS_COOKIE]?.trim() || null;
}

export function getAdminRefreshTokenFromRequest(req: Request): string | null {
  const bodyToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken.trim() : '';
  if (bodyToken) return bodyToken;
  const cookies = parseCookies(req.headers.cookie);
  return cookies[ADMIN_REFRESH_COOKIE]?.trim() || null;
}

export function getCustomerAccessTokenFromRequest(req: Request): string | null {
  const bearer = extractBearerToken(req);
  if (bearer) return bearer;
  const cookies = parseCookies(req.headers.cookie);
  return cookies[CUSTOMER_ACCESS_COOKIE]?.trim() || null;
}

export function getCustomerRefreshTokenFromRequest(req: Request): string | null {
  const bodyToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken.trim() : '';
  if (bodyToken) return bodyToken;
  const cookies = parseCookies(req.headers.cookie);
  return cookies[CUSTOMER_REFRESH_COOKIE]?.trim() || null;
}
