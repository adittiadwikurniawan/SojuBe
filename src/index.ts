import express from 'express';
import dotenv from 'dotenv';
import prisma from './utils/database';
import { successResponse } from './utils/response';
import {
  helmetMiddleware,
  corsMiddleware,
  globalRateLimiter,
  authRateLimiter,
  aiRateLimiter,
} from './middleware/security';
import httpLogger from './middleware/httpLogger';
import aiRoutes from './routes/ai';
import authRoutes from './routes/auth';
import dashboardRoutes from './routes/dashboard';
import productRoutes from './routes/products';
import productsPublicRoutes from './routes/productsPublic';
import transactionTypeRoutes from './routes/transactionTypes';
import transactionRoutes from './routes/transactions';
import orderRoutes from './routes/orders';
import reportRoutes from './routes/reports';
import auditLogRoutes from './routes/auditLog';
import freeTableRoutes from './routes/freeTables';
import cmsRoutes from './routes/cms';
import cmsPublicRoutes from './routes/cmsPublic';
import customerRoutes from './routes/customer';
import usersRoutes from './routes/users';
import customerOrdersAdminRoutes from './routes/customerOrdersAdmin';
import customersAdminRoutes from './routes/customersAdmin';
import customerCampaignsAdminRoutes from './routes/customerCampaignsAdmin';
import complaintsAdminRoutes from './routes/complaintsAdmin';
import midtransWebhookRoutes from './routes/midtransWebhook';
import promoRoutes, { publicPromoRoutes } from './routes/promos';
import posRoutes from './routes/pos';
import {
  adminNotificationRoutes,
  customerNotificationRoutes,
} from './routes/notifications';
import {
  getMidtransServerKey,
  isMidtransMockMode,
  isMidtransProduction,
} from './services/midtransService';
import {
  getActiveEmbeddingModel,
  getActiveGenerationModel,
  isGeminiConfigured,
  resolveAiProvider,
} from './services/ai/geminiClient';

if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
  dotenv.config({ override: true });
} else {
  dotenv.config();
}

const app = express();
const PORT = process.env.PORT || 4000;

// 1. Trust proxy: Aktifkan untuk membaca IP asli client di balik reverse proxy/load balancer
app.set('trust proxy', 1);

// 2. HTTP Logger: Logging request pertama kali sebelum diproses middleware lain
app.use(httpLogger);

// 3. Security Headers (Helmet) & CORS allowlist sebelum route
app.use(helmetMiddleware);
app.use(corsMiddleware);

// 4. Rate Limiter Global: Proteksi DDoS & brute force sebelum body parser dan routes
app.use(globalRateLimiter);

// 5. Body Parser: Setelah rate limiter agar flood request tidak membebani parser server
app.use(express.json({ limit: '7mb' }));
app.use(express.urlencoded({ extended: true }));

// 6. Rate limiting ketat untuk endpoint sensitif (Auth & AI)
app.use('/api/v1/auth/login', authRateLimiter);
app.use('/api/v1/auth/unified-login', authRateLimiter);
app.use('/api/v1/auth/unified-forgot-password', authRateLimiter);
app.use('/api/v1/auth/forgot-password', authRateLimiter);
app.use('/api/v1/auth/reset-password', authRateLimiter);
app.use('/api/customer/auth', authRateLimiter);
app.use('/api/v1/ai', aiRateLimiter);

// Routes
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/dashboard', dashboardRoutes);
app.use('/api/v1/products', productRoutes);
app.use('/api/v1/transaction-types', transactionTypeRoutes);
app.use('/api/v1/transactions', transactionRoutes);
app.use('/api/v1/orders', orderRoutes);
app.use('/api/v1/reports', reportRoutes);
app.use('/api/v1/audit-log', auditLogRoutes);
app.use('/api/v1/free-tables', freeTableRoutes);
app.use('/api/v1/cms', cmsRoutes);
app.use('/api/v1/users', usersRoutes);
app.use('/api/v1/customer-orders', customerOrdersAdminRoutes);
app.use('/api/v1/customers', customersAdminRoutes);
app.use('/api/v1/customer-campaigns', customerCampaignsAdminRoutes);
app.use('/api/v1/complaints', complaintsAdminRoutes);
app.use('/api/v1/notifications', adminNotificationRoutes);
app.use('/api/v1/promos', promoRoutes);
app.use('/api/v1/pos', posRoutes);
app.use('/api/v1/ai', aiRoutes);

// Akun, keranjang, dan pesanan customer terpisah dari API admin.
app.use('/api/customer/notifications', customerNotificationRoutes);
app.use('/api/customer', customerRoutes);

// Public endpoints (untuk customer page tanpa auth)
app.use('/api/public/cms', cmsPublicRoutes);
app.use('/api/public/products', productsPublicRoutes);
app.use('/api/public/promos', publicPromoRoutes);

// Webhook Midtrans Snap (autentikasi via SHA-512 signature_key)
app.use('/api/webhooks/midtrans', midtransWebhookRoutes);

// Root info endpoint
app.get('/', (_req, res) => {
  res.json({
    status: 'ok',
    message: 'SOJU FnB Backend API Server Running',
    version: '1.0.0',
    webUI: process.env.WEB_APP_URL?.trim() || 'http://localhost:3000',
  });
});

// Health check (Docker & Kubernetes readiness/liveness probe)
app.get('/api/health', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).json(
      successResponse({
        status: 'ok',
        db: 'connected',
        timestamp: new Date().toISOString(),
      })
    );
  } catch {
    res.status(503).json({
      success: false,
      message: 'Database tidak dapat dijangkau',
      data: {
        status: 'error',
        db: 'disconnected',
      },
    });
  }
});

// Legacy health check (backward compatibility)
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// 404 handler untuk route yang tidak terdaftar
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `Route ${req.method} ${req.originalUrl || req.url} tidak ditemukan`,
  });
});

// 7. Centralized Error Handling: Handler paling akhir untuk menangkap semua unhandled errors
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
    console.error(err);
  }
  const statusCode =
    err.status || err.statusCode || (err instanceof SyntaxError ? 400 : 500);
  res.status(statusCode).json({
    success: false,
    message: err.message || 'Internal server error',
  });
});

if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
  app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
    console.log(
      `[Midtrans] env=${isMidtransProduction() ? 'PRODUCTION' : 'SANDBOX'} mockMode=${isMidtransMockMode()} keyLoaded=${Boolean(getMidtransServerKey())}`
    );
    const aiProvider = resolveAiProvider();
    const aiModel = getActiveGenerationModel(aiProvider);
    const aiEmbeddingModel = getActiveEmbeddingModel(aiProvider);
    console.log(
      `[AI] provider=${aiProvider.toUpperCase()} model=${aiModel} embedding=${aiEmbeddingModel} keyLoaded=${isGeminiConfigured()}`
    );
  });
}

export { app };
export default app;
