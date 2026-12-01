import crypto from 'crypto';
import jwt, { type SignOptions } from 'jsonwebtoken';
import type { TokenTargetType } from '@prisma/client';
import prisma from '../utils/database';

const DEFAULT_ACCESS_TOKEN_EXPIRES_IN = '30m';
const DEFAULT_REFRESH_TOKEN_TTL_DAYS = 7;

export class SessionServiceError extends Error {
  public readonly status: number;

  constructor(message: string, status = 401) {
    super(message);
    this.name = 'SessionServiceError';
    this.status = status;
  }
}

export function getAccessTokenExpiresIn(): SignOptions['expiresIn'] {
  return (process.env.JWT_ACCESS_EXPIRES_IN?.trim() ||
    DEFAULT_ACCESS_TOKEN_EXPIRES_IN) as SignOptions['expiresIn'];
}

export function getRefreshTokenTtlMs(): number {
  const parsed = Number(process.env.REFRESH_TOKEN_TTL_DAYS);
  const days = Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_REFRESH_TOKEN_TTL_DAYS;
  return days * 24 * 60 * 60 * 1000;
}

export function hashRefreshToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
}

export function signAdminAccessToken(id: number, email: string): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET belum diatur di environment');
  }
  return jwt.sign({ id, email, type: 'admin' }, secret, {
    expiresIn: getAccessTokenExpiresIn(),
  });
}

export function signCustomerAccessToken(id: number, email: string): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET belum diatur di environment');
  }
  return jwt.sign({ id, email, type: 'customer' }, secret, {
    expiresIn: getAccessTokenExpiresIn(),
  });
}

function hasRefreshSessionModel(): boolean {
  const client = prisma as unknown as { refreshSession?: Record<string, unknown> };
  return Boolean(client?.refreshSession && typeof client.refreshSession.create === 'function');
}

export interface IssueRefreshSessionParams {
  targetType: TokenTargetType;
  targetId: number;
  userAgent?: string | null;
  ipAddress?: string | null;
}

export interface IssuedRefreshSession {
  refreshToken: string;
  expiresAt: Date;
}

export async function issueRefreshSession(
  params: IssueRefreshSessionParams
): Promise<IssuedRefreshSession> {
  const rawToken = crypto.randomBytes(48).toString('base64url');
  const tokenHash = hashRefreshToken(rawToken);
  const expiresAt = new Date(Date.now() + getRefreshTokenTtlMs());

  if (hasRefreshSessionModel()) {
    await prisma.refreshSession.create({
      data: {
        tokenHash,
        targetType: params.targetType,
        penggunaId: params.targetType === 'ADMIN' ? params.targetId : null,
        pelangganId: params.targetType === 'CUSTOMER' ? params.targetId : null,
        userAgent: params.userAgent ? params.userAgent.slice(0, 255) : null,
        ipAddress: params.ipAddress ? params.ipAddress.slice(0, 64) : null,
        expiresAt,
      },
    });
  }

  return { refreshToken: rawToken, expiresAt };
}

export async function rotateRefreshSession(params: {
  rawToken: string;
  targetType: TokenTargetType;
  userAgent?: string | null;
  ipAddress?: string | null;
}): Promise<{
  targetId: number;
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
}> {
  const normalized = params.rawToken.trim();
  if (!normalized) {
    throw new SessionServiceError('Refresh token tidak ditemukan', 401);
  }

  if (!hasRefreshSessionModel()) {
    throw new SessionServiceError('Layanan sesi refresh belum aktif', 503);
  }

  const tokenHash = hashRefreshToken(normalized);
  const existing = await prisma.refreshSession.findUnique({
    where: { tokenHash },
  });

  if (!existing || existing.targetType !== params.targetType) {
    throw new SessionServiceError('Sesi refresh tidak valid', 401);
  }

  const targetId = params.targetType === 'ADMIN' ? existing.penggunaId : existing.pelangganId;
  if (!targetId) {
    throw new SessionServiceError('Sesi refresh tidak memiliki pemilik yang valid', 401);
  }

  // Deteksi token reuse: jika token yang sudah dicabut dipakai ulang, cabut semua sesi user tersebut.
  if (existing.revokedAt) {
    await revokeAllSessionsForTarget(params.targetType, targetId);
    throw new SessionServiceError('Sesi telah dicabut. Silakan login kembali.', 401);
  }

  if (existing.expiresAt.getTime() <= Date.now()) {
    await prisma.refreshSession.update({
      where: { id: existing.id },
      data: { revokedAt: new Date() },
    });
    throw new SessionServiceError('Sesi telah kedaluwarsa. Silakan login kembali.', 401);
  }

  let email = '';
  if (params.targetType === 'ADMIN') {
    const user = await prisma.pengguna.findUnique({
      where: { id: targetId },
      select: { id: true, email: true, aktif: true },
    });
    if (!user) throw new SessionServiceError('Akun admin tidak ditemukan', 401);
    if (!user.aktif) {
      await revokeAllSessionsForTarget('ADMIN', targetId);
      throw new SessionServiceError('Akun admin dinonaktifkan. Hubungi Super Admin.', 403);
    }
    email = user.email;
  } else {
    const customer = await prisma.pelanggan.findUnique({
      where: { id: targetId },
      select: { id: true, email: true, aktif: true },
    });
    if (!customer) throw new SessionServiceError('Akun customer tidak ditemukan', 401);
    if (!customer.aktif) {
      await revokeAllSessionsForTarget('CUSTOMER', targetId);
      throw new SessionServiceError('Akun customer dinonaktifkan. Hubungi admin.', 403);
    }
    email = customer.email;
  }

  await prisma.refreshSession.update({
    where: { id: existing.id },
    data: { revokedAt: new Date() },
  });

  const nextSession = await issueRefreshSession({
    targetType: params.targetType,
    targetId,
    userAgent: params.userAgent,
    ipAddress: params.ipAddress,
  });

  const accessToken =
    params.targetType === 'ADMIN'
      ? signAdminAccessToken(targetId, email)
      : signCustomerAccessToken(targetId, email);

  return {
    targetId,
    accessToken,
    refreshToken: nextSession.refreshToken,
    expiresAt: nextSession.expiresAt,
  };
}

export async function revokeRefreshSession(rawToken?: string | null): Promise<void> {
  const normalized = rawToken?.trim();
  if (!normalized || !hasRefreshSessionModel()) return;
  const tokenHash = hashRefreshToken(normalized);
  await prisma.refreshSession.updateMany({
    where: { tokenHash, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function revokeAllSessionsForTarget(
  targetType: TokenTargetType,
  targetId: number
): Promise<void> {
  if (!hasRefreshSessionModel()) return;
  await prisma.refreshSession.updateMany({
    where: {
      targetType,
      revokedAt: null,
      ...(targetType === 'ADMIN' ? { penggunaId: targetId } : { pelangganId: targetId }),
    },
    data: { revokedAt: new Date() },
  });
}
