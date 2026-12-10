import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';

/**
 * Operational visibility service modeled on Google SRE's Four Golden Signals:
 * 1. Latency (p50, p95, p99, avg, per-route breakdown)
 * 2. Traffic (total requests, sliding 60s RPS/RPM)
 * 3. Errors (4xx, 5xx, error rate %, concurrency conflicts, idempotent replays)
 * 4. Saturation (inflight requests, seat capacity & table slot saturation)
 *
 * Also captures structured live debug logs in an in-memory ring buffer and
 * writes JSON log lines to stdout for CloudWatch / Docker observability.
 */
export class MetricsService extends EventEmitter {
  constructor() {
    super();
    this.startedAt = Date.now();
    this.latenciesMs = [];
    this.maxLatencySamples = 1000;
    this.requestTimestamps = [];
    this.routeStats = new Map();

    this.totalRequests = 0;
    this.errors4xx = 0;
    this.errors5xx = 0;
    this.concurrencyConflicts = 0;
    this.idempotentReplays = 0;
    this.inflightRequests = 0;
    this.maxInflightSeen = 0;

    this.logSeq = 0;
    this.logs = [];
    this.maxLogs = 500;
  }

  middleware() {
    return (req, res, next) => {
      if (req.path.startsWith('/api/observability')) {
        // Track inflight briefly, avoid noisy self-polling logs in the debug tail
        return next();
      }

      const startNs = process.hrtime.bigint();
      const requestId = req.headers['x-request-id'] || crypto.randomUUID().slice(0, 8);
      req.requestId = requestId;
      res.setHeader('X-Request-Id', requestId);

      this.inflightRequests += 1;
      if (this.inflightRequests > this.maxInflightSeen) {
        this.maxInflightSeen = this.inflightRequests;
      }

      let finished = false;
      const finalize = () => {
        if (finished) return;
        finished = true;
        this.inflightRequests = Math.max(0, this.inflightRequests - 1);

        const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
        const routeKey = `${req.method} ${normalizeRoute(req.path)}`;
        this.recordRequest({
          routeKey,
          statusCode: res.statusCode,
          durationMs,
          requestId,
          method: req.method,
          path: req.originalUrl || req.path,
        });
      };

      res.on('finish', finalize);
      res.on('close', finalize);
      next();
    };
  }

  recordRequest({ routeKey, statusCode, durationMs, requestId, method, path }) {
    const now = Date.now();
    this.totalRequests += 1;
    this.requestTimestamps.push(now);
    this.pruneTimestamps(now);

    this.latenciesMs.push(durationMs);
    if (this.latenciesMs.length > this.maxLatencySamples) {
      this.latenciesMs.shift();
    }

    if (statusCode >= 500) {
      this.errors5xx += 1;
    } else if (statusCode >= 400) {
      this.errors4xx += 1;
    }

    const entry = this.routeStats.get(routeKey) || {
      route: routeKey,
      count: 0,
      errors4xx: 0,
      errors5xx: 0,
      totalMs: 0,
      maxMs: 0,
    };
    entry.count += 1;
    entry.totalMs += durationMs;
    if (durationMs > entry.maxMs) entry.maxMs = durationMs;
    if (statusCode >= 500) entry.errors5xx += 1;
    else if (statusCode >= 400) entry.errors4xx += 1;
    this.routeStats.set(routeKey, entry);

    const level = statusCode >= 500 ? 'ERROR' : statusCode >= 400 ? 'WARN' : 'INFO';
    this.log(level, 'http', `${method} ${path} -> ${statusCode} (${durationMs.toFixed(1)}ms)`, {
      requestId,
      statusCode,
      durationMs: Number(durationMs.toFixed(2)),
      route: routeKey,
    });
  }

  recordConflict(context, details = {}) {
    this.concurrencyConflicts += 1;
    this.log('WARN', 'concurrency', `Concurrency conflict on ${context}`, details);
  }

  recordIdempotentReplay(key, details = {}) {
    this.idempotentReplays += 1;
    this.log('DEBUG', 'idempotency', `Idempotent replay served for key=${key}`, details);
  }

  log(level, component, message, meta = {}) {
    this.logSeq += 1;
    const item = {
      seq: this.logSeq,
      timestamp: new Date().toISOString(),
      level,
      component,
      message,
      meta,
    };

    this.logs.push(item);
    if (this.logs.length > this.maxLogs) {
      this.logs.shift();
    }

    this.emit('log', item);

    // Emit structured JSON to stdout/stderr for CloudWatch / container logs
    if (process.env.NODE_ENV !== 'test') {
      const line = JSON.stringify(item);
      if (level === 'ERROR') {
        console.error(line);
      } else {
        console.log(line);
      }
    }
    return item;
  }

  getLogs({ sinceSeq = 0, level = '', search = '', limit = 150 } = {}) {
    const normalizedLevel = level ? level.toUpperCase() : '';
    const normalizedSearch = search ? search.toLowerCase() : '';

    let filtered = this.logs.filter((entry) => entry.seq > sinceSeq);
    if (normalizedLevel && normalizedLevel !== 'ALL') {
      filtered = filtered.filter((entry) => entry.level === normalizedLevel);
    }
    if (normalizedSearch) {
      filtered = filtered.filter(
        (entry) =>
          entry.message.toLowerCase().includes(normalizedSearch) ||
          entry.component.toLowerCase().includes(normalizedSearch) ||
          JSON.stringify(entry.meta).toLowerCase().includes(normalizedSearch),
      );
    }

    if (filtered.length > limit) {
      filtered = filtered.slice(filtered.length - limit);
    }
    return {
      latestSeq: this.logSeq,
      items: filtered,
    };
  }

  getGoldenSignals(domainSaturation = {}) {
    const now = Date.now();
    this.pruneTimestamps(now);
    const sorted = [...this.latenciesMs].sort((a, b) => a - b);
    const avgMs =
      sorted.length > 0 ? sorted.reduce((acc, v) => acc + v, 0) / sorted.length : 0;
    const totalErrors = this.errors4xx + this.errors5xx;
    const errorRatePct =
      this.totalRequests > 0 ? (totalErrors / this.totalRequests) * 100 : 0;
    const serverErrorRatePct =
      this.totalRequests > 0 ? (this.errors5xx / this.totalRequests) * 100 : 0;

    return {
      timestamp: new Date(now).toISOString(),
      uptimeSeconds: Math.floor((now - this.startedAt) / 1000),
      goldenSignals: {
        latency: {
          sampleCount: sorted.length,
          avgMs: round2(avgMs),
          p50Ms: round2(percentile(sorted, 0.5)),
          p95Ms: round2(percentile(sorted, 0.95)),
          p99Ms: round2(percentile(sorted, 0.99)),
          maxMs: round2(sorted.length > 0 ? sorted[sorted.length - 1] : 0),
        },
        traffic: {
          totalRequests: this.totalRequests,
          requestsLast60s: this.requestTimestamps.length,
          rps: round2(this.requestTimestamps.length / 60),
        },
        errors: {
          errors4xx: this.errors4xx,
          errors5xx: this.errors5xx,
          errorRatePct: round2(errorRatePct),
          serverErrorRatePct: round2(serverErrorRatePct),
          concurrencyConflicts: this.concurrencyConflicts,
          idempotentReplays: this.idempotentReplays,
        },
        saturation: {
          inflightRequests: this.inflightRequests,
          maxInflightSeen: this.maxInflightSeen,
          ...domainSaturation,
        },
      },
      routes: Array.from(this.routeStats.values()).map((r) => ({
        route: r.route,
        count: r.count,
        avgMs: round2(r.count > 0 ? r.totalMs / r.count : 0),
        maxMs: round2(r.maxMs),
        errors4xx: r.errors4xx,
        errors5xx: r.errors5xx,
      })),
    };
  }

  pruneTimestamps(now) {
    const cutoff = now - 60_000;
    while (this.requestTimestamps.length > 0 && this.requestTimestamps[0] < cutoff) {
      this.requestTimestamps.shift();
    }
  }
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function normalizeRoute(path) {
  return path
    .replace(/\/res_[a-zA-Z0-9_-]+/g, '/:reservationId')
    .replace(/\/T\d+/g, '/:tableId');
}
