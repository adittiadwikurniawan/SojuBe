import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import prisma from '../utils/database';
import { errorResponse } from '../utils/response';
import { getCustomerAccessTokenFromRequest } from '../utils/authCookies';

export interface CustomerRequest extends Request {
  customer?: { id: number; email: string };
}

export const authenticateCustomer = async (
  req: CustomerRequest,
  res: Response,
  next: NextFunction
) => {
  const token = getCustomerAccessTokenFromRequest(req);
  if (!token) return next(errorResponse('Login customer diperlukan', 401));
  const secret = process.env.JWT_SECRET;
  if (!secret) return next(new Error('JWT_SECRET belum diatur di environment'));

  try {
    const decoded = jwt.verify(token, secret) as { id: number; email: string; type?: string };
    if (decoded.type !== 'customer') {
      return next(errorResponse('Token bukan milik customer', 401));
    }
    const customer = await prisma.pelanggan.findUnique({
      where: { id: decoded.id },
      select: { id: true, email: true, aktif: true },
    });
    if (!customer) return next(errorResponse('Akun customer tidak ditemukan', 401));
    if (!customer.aktif) {
      return next(errorResponse('Akun customer dinonaktifkan. Hubungi admin.', 403));
    }
    req.customer = { id: customer.id, email: customer.email };
    return next();
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError) {
      return next(errorResponse('Sesi customer tidak valid atau sudah kedaluwarsa', 401));
    }
    return next(error);
  }
};
