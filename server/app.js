import path from 'node:path';
import express from 'express';
import { createAuthRouter } from './routes/authRoutes.js';
import { createPublicRouter } from './routes/publicRoutes.js';
import { createRestaurantRouter } from './routes/restaurantRoutes.js';
import { createObservabilityRouter } from './routes/observabilityRoutes.js';
import { AuthService } from './services/authService.js';
import { MetricsService } from './services/metricsService.js';
import { FloorService } from './services/floorService.js';

/**
 * Builds the Express application cleanly for both standalone server and tests.
 */
export function createApp({ config, repo, metrics, floorService, authService } = {}) {
  const appMetrics = metrics || new MetricsService();
  const appAuth = authService || new AuthService(config);
  const appFloor = floorService || new FloorService(repo, config, appMetrics);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));
  app.use(appMetrics.middleware());
  app.use(appAuth.attachUser);

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'FloorOps',
      storage: config.isLocalEmulator ? 'dynamodb-local' : config.storageMode,
      region: config.region,
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api/auth', createAuthRouter({ authService: appAuth, metrics: appMetrics }));
  app.use('/api/public', createPublicRouter({ floorService: appFloor }));
  app.use(
    '/api/restaurant',
    createRestaurantRouter({ floorService: appFloor, authService: appAuth }),
  );
  app.use(
    '/api/observability',
    createObservabilityRouter({
      metrics: appMetrics,
      floorService: appFloor,
      authService: appAuth,
    }),
  );

  // Serve built React static bundle when running standalone or in Docker
  if (config.serveStatic) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get(/^(?!\/api).*/, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Centralized error handler
  app.use((err, req, res, _next) => {
    const status = err?.statusCode || 500;
    appMetrics.log(status >= 500 ? 'ERROR' : 'WARN', 'api', err?.message || 'Request failed', {
      requestId: req.requestId,
      code: err?.code || 'INTERNAL_ERROR',
      status,
    });
    res.status(status).json({
      error: err?.message || 'Internal server error',
      code: err?.code || 'INTERNAL_ERROR',
      details: err?.details,
    });
  });

  return { app, metrics: appMetrics, floorService: appFloor, authService: appAuth };
}
