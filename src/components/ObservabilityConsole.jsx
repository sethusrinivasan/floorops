import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api/client.js';

/**
 * Observability Console (Secured for ops role).
 * Implements Google SRE's Four Golden Signals (Latency, Traffic, Errors, Saturation)
 * alongside live debug log streaming/tailing.
 */
export function ObservabilityConsole({ user, onOpenLogin }) {
  const [metricsData, setMetricsData] = useState(null);
  const [logs, setLogs] = useState([]);
  const [levelFilter, setLevelFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [liveTail, setLiveTail] = useState(true);
  const [error, setError] = useState('');
  const latestSeqRef = useRef(0);

  const authorized = user && user.role === 'ops';

  async function refreshAll(resetLogs = false) {
    if (!authorized) return;
    try {
      const since = resetLogs ? 0 : latestSeqRef.current;
      const [m, l] = await Promise.all([
        api.getMetrics(),
        api.getLogs({ sinceSeq: since, level: levelFilter, search }),
      ]);
      setMetricsData(m);
      latestSeqRef.current = l.latestSeq;
      setLogs((prev) => {
        const combined = resetLogs ? l.items : [...prev, ...l.items];
        return combined.slice(-250);
      });
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    if (!authorized) return;
    latestSeqRef.current = 0;
    refreshAll(true);
  }, [authorized, levelFilter, search]);

  useEffect(() => {
    if (!authorized || !liveTail) return undefined;
    const timer = setInterval(() => {
      refreshAll(false);
    }, 2000);
    return () => clearInterval(timer);
  }, [authorized, liveTail, levelFilter, search]);

  if (!authorized) {
    return (
      <div className="container">
        <div className="card">
          <h2 className="card-title">Observability Console (Ops Role Required)</h2>
          <p className="card-subtitle" style={{ marginBottom: 14 }}>
            Sign in with the Ops / SRE role to inspect Google Four Golden Signals metrics and live
            debug logs.
          </p>
          <button type="button" className="btn btn-primary" onClick={() => onOpenLogin('ops')}>
            Sign In as Ops
          </button>
        </div>
      </div>
    );
  }

  const gs = metricsData?.goldenSignals;

  return (
    <div className="container">
      {error && <div className="banner banner-error">{error}</div>}

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Google SRE Four Golden Signals</h2>
            <p className="card-subtitle">
              Latency, Traffic, Errors, and Saturation (uptime: {metricsData?.uptimeSeconds ?? 0}s).
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setLiveTail((v) => !v)}
            >
              {liveTail ? 'Pause Live Tail' : 'Resume Live Tail'}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => refreshAll(false)}>
              Refresh Now
            </button>
          </div>
        </div>

        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-label">1. Latency (p50 / p95 / p99)</div>
            <div className="kpi-value">
              {gs ? `${gs.latency.p50Ms} / ${gs.latency.p95Ms} / ${gs.latency.p99Ms} ms` : '--'}
            </div>
            <div className="kpi-meta">
              Avg: {gs?.latency.avgMs ?? 0} ms ({gs?.latency.sampleCount ?? 0} samples)
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">2. Traffic</div>
            <div className="kpi-value">{gs ? `${gs.traffic.rps} req/s` : '--'}</div>
            <div className="kpi-meta">
              {gs?.traffic.requestsLast60s ?? 0} req/min | {gs?.traffic.totalRequests ?? 0} total
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">3. Errors &amp; Contention</div>
            <div className="kpi-value">{gs ? `${gs.errors.errorRatePct}%` : '--'}</div>
            <div className="kpi-meta">
              4xx: {gs?.errors.errors4xx ?? 0} | 5xx: {gs?.errors.errors5xx ?? 0} | Conflicts:{' '}
              {gs?.errors.concurrencyConflicts ?? 0} | Replays: {gs?.errors.idempotentReplays ?? 0}
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">4. Saturation</div>
            <div className="kpi-value">
              {gs ? `${gs.saturation.seatCapacitySaturationPct}% seats` : '--'}
            </div>
            <div className="kpi-meta">
              Tables: {gs?.saturation.tableOccupancySaturationPct ?? 0}% | Inflight:{' '}
              {gs?.saturation.inflightRequests ?? 0} (peak {gs?.saturation.maxInflightSeen ?? 0})
            </div>
          </div>
        </div>
      </div>

      <div className="grid-even">
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Per-Route Breakdown</h2>
              <p className="card-subtitle">Average &amp; max latency and error counts by endpoint.</p>
            </div>
          </div>

          <table className="table-list">
            <thead>
              <tr>
                <th>Route</th>
                <th>Count</th>
                <th>Avg ms</th>
                <th>Max ms</th>
                <th>4xx / 5xx</th>
              </tr>
            </thead>
            <tbody>
              {(metricsData?.routes || []).map((r) => (
                <tr key={r.route}>
                  <td><code>{r.route}</code></td>
                  <td>{r.count}</td>
                  <td>{r.avgMs}</td>
                  <td>{r.maxMs}</td>
                  <td>{r.errors4xx} / {r.errors5xx}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Live Debug Logs</h2>
              <p className="card-subtitle">Real-time structured operational event stream.</p>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <select
                value={levelFilter}
                onChange={(e) => setLevelFilter(e.target.value)}
                style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)' }}
              >
                <option value="ALL">ALL</option>
                <option value="INFO">INFO</option>
                <option value="WARN">WARN</option>
                <option value="ERROR">ERROR</option>
                <option value="DEBUG">DEBUG</option>
              </select>
              <input
                type="text"
                placeholder="Filter text..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)' }}
              />
            </div>
          </div>

          <div className="log-viewer">
            {logs.length === 0 ? (
              <div className="log-line">No log entries matching filter.</div>
            ) : (
              logs
                .slice()
                .reverse()
                .map((entry) => (
                  <div key={entry.seq} className="log-line">
                    <span style={{ color: '#64748b' }}>[{entry.timestamp}]</span>{' '}
                    <span className={`log-level-${entry.level}`}>{entry.level}</span>{' '}
                    <span style={{ color: '#cbd5e1' }}>({entry.component})</span>{' '}
                    <span>{entry.message}</span>{' '}
                    {entry.meta && Object.keys(entry.meta).length > 0 && (
                      <span style={{ color: '#94a3b8' }}>{JSON.stringify(entry.meta)}</span>
                    )}
                  </div>
                ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
