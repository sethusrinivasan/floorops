import express from 'express';

export function createObservabilityRouter({ metrics, floorService, authService }) {
  const router = express.Router();

  // Observability Console: Secured exclusively for ops role
  router.use(authService.requireRole(['ops']));

  router.get('/metrics', async (_req, res, next) => {
    try {
      const saturation = await floorService.getSaturationMetrics();
      res.json(metrics.getGoldenSignals(saturation));
    } catch (err) {
      next(err);
    }
  });

  router.get('/logs', (req, res) => {
    const sinceSeq = Number(req.query.sinceSeq || 0);
    const level = req.query.level ? String(req.query.level) : 'ALL';
    const search = req.query.search ? String(req.query.search) : '';
    const limit = Math.min(500, Math.max(1, Number(req.query.limit || 150)));
    res.json(metrics.getLogs({ sinceSeq, level, search, limit }));
  });

  router.get('/logs/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const onLog = (entry) => {
      res.write(`data: ${JSON.stringify(entry)}\n\n`);
    };
    const heartbeat = setInterval(() => {
      res.write(': heartbeat\n\n');
    }, 15000);

    metrics.on('log', onLog);
    req.on('close', () => {
      clearInterval(heartbeat);
      metrics.off('log', onLog);
    });
  });

  return router;
}
