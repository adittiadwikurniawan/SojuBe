import { Request, Response, NextFunction } from 'express';

export const httpLogger = (req: Request, res: Response, next: NextFunction) => {
  const start = Date.now();
  const timestamp = new Date().toISOString();

  res.on('finish', () => {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') {
      return;
    }
    const durationMs = Date.now() - start;
    const clientIp = req.ip || req.socket.remoteAddress || '-';
    console.log(
      `[HTTP] ${timestamp} | ${req.method} ${req.originalUrl || req.url} | ${res.statusCode} | ${durationMs}ms | IP: ${clientIp}`
    );
  });

  next();
};

export default httpLogger;
