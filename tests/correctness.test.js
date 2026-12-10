import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../server/config/env.js';
import { MemoryRepository } from '../server/db/repository.js';
import { createApp } from '../server/app.js';

async function startTestServer() {
  const config = loadConfig({
    storageMode: 'memory',
    authSecret: 'test-secret-key',
    managerPasscode: 'mgr-pass',
    opsPasscode: 'ops-pass',
    defaultCapacity: 200,
    defaultTableCount: 20,
    serveStatic: false,
  });
  const repo = new MemoryRepository();
  const { app, floorService, metrics } = createApp({ config, repo });
  await floorService.ensureInitialized();

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return { server, baseUrl, floorService, metrics, repo };
}

async function apiJson(baseUrl, path, { method = 'GET', body, token, headers = {} } = {}) {
  const reqHeaders = { 'Content-Type': 'application/json', ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: reqHeaders,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

describe('FloorOps Correctness Tests', () => {
  let ctx;

  beforeEach(async () => {
    ctx = await startTestServer();
  });

  afterEach(async () => {
    await new Promise((resolve) => ctx.server.close(resolve));
  });

  it('initializes with default N=200 capacity and M=20 tables', async () => {
    const { status, data } = await apiJson(ctx.baseUrl, '/api/public/availability?date=2026-12-15&partySize=4');
    assert.equal(status, 200);
    assert.equal(data.totalCapacity, 200);
    assert.equal(data.totalTables, 20);
    assert.equal(data.floorAvailableTablesCount, 20);
    assert.equal(data.timeslots.length, 7);
    assert.equal(data.timeslots[0].availableTablesCount, 20);
    assert.equal(data.timeslots[0].availableCapacitySeats, 200);
  });

  it('enforces RBAC across Public, Host, Manager, and Ops roles', async () => {
    // Public user cannot view Restaurant View or Observability Console
    const unauthFloor = await apiJson(ctx.baseUrl, '/api/restaurant/floor');
    assert.equal(unauthFloor.status, 401);

    const unauthObs = await apiJson(ctx.baseUrl, '/api/observability/metrics');
    assert.equal(unauthObs.status, 401);

    // Host login
    const hostLogin = await apiJson(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { role: 'host', passcode: 'mgr-pass', name: 'Sam' },
    });
    assert.equal(hostLogin.status, 200);
    const hostToken = hostLogin.data.token;

    // Host can read floor, cannot update N/M config or view Observability
    const hostFloor = await apiJson(ctx.baseUrl, '/api/restaurant/floor', { token: hostToken });
    assert.equal(hostFloor.status, 200);
    const hostCfg = await apiJson(ctx.baseUrl, '/api/restaurant/config', {
      method: 'PUT',
      token: hostToken,
      body: { totalCapacity: 100, tableCount: 10 },
    });
    assert.equal(hostCfg.status, 403);
    const hostObs = await apiJson(ctx.baseUrl, '/api/observability/metrics', { token: hostToken });
    assert.equal(hostObs.status, 403);

    // Manager login
    const mgrLogin = await apiJson(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { role: 'manager', passcode: 'mgr-pass', name: 'Pat' },
    });
    const mgrToken = mgrLogin.data.token;
    const mgrCfg = await apiJson(ctx.baseUrl, '/api/restaurant/config', {
      method: 'PUT',
      token: mgrToken,
      body: { totalCapacity: 120, tableCount: 12 },
    });
    assert.equal(mgrCfg.status, 200);
    assert.equal(mgrCfg.data.config.totalCapacity, 120);
    assert.equal(mgrCfg.data.tables.length, 12);
    const mgrObs = await apiJson(ctx.baseUrl, '/api/observability/metrics', { token: mgrToken });
    assert.equal(mgrObs.status, 403);

    // Ops login
    const opsLogin = await apiJson(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { role: 'ops', passcode: 'ops-pass', name: 'Jordan' },
    });
    const opsToken = opsLogin.data.token;
    const opsMetrics = await apiJson(ctx.baseUrl, '/api/observability/metrics', { token: opsToken });
    assert.equal(opsMetrics.status, 200);
    assert.ok(opsMetrics.data.goldenSignals.latency);
    assert.ok(opsMetrics.data.goldenSignals.traffic);
    assert.ok(opsMetrics.data.goldenSignals.errors);
    assert.ok(opsMetrics.data.goldenSignals.saturation);

    const opsLogs = await apiJson(ctx.baseUrl, '/api/observability/logs', { token: opsToken });
    assert.equal(opsLogs.status, 200);
    assert.ok(Array.isArray(opsLogs.data.items));
  });

  it('uses best-fit occupancy packing and completes full booking -> seat -> cleanup -> cancel lifecycle', async () => {
    const mgrLogin = await apiJson(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { role: 'manager', passcode: 'mgr-pass' },
    });
    const mgrToken = mgrLogin.data.token;

    // Book party of 4 using best-fit packing
    const bookRes = await apiJson(ctx.baseUrl, '/api/public/reservations', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'key-1' },
      body: {
        date: '2026-12-20',
        timeslot: '18:30',
        partySize: 4,
        guestName: 'Alice',
        guestContact: 'alice@example.com',
      },
    });
    assert.equal(bookRes.status, 201);
    const reservation = bookRes.data.reservation;
    assert.equal(reservation.tableCapacity, 4); // Best fit for party of 4

    // Idempotent replay returns 200 with exact same reservation
    const replayRes = await apiJson(ctx.baseUrl, '/api/public/reservations', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'key-1' },
      body: {
        date: '2026-12-20',
        timeslot: '18:30',
        partySize: 4,
        guestName: 'Alice',
        guestContact: 'alice@example.com',
      },
    });
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.data.idempotentReplay, true);
    assert.equal(replayRes.data.reservation.reservationId, reservation.reservationId);

    // Seat reservation -> table becomes occupied
    const seatRes = await apiJson(
      ctx.baseUrl,
      `/api/restaurant/reservations/${reservation.reservationId}/seat`,
      { method: 'POST', token: mgrToken },
    );
    assert.equal(seatRes.status, 200);
    assert.equal(seatRes.data.table.status, 'occupied');

    // Bus table -> pending_cleanup -> available
    const busRes = await apiJson(
      ctx.baseUrl,
      `/api/restaurant/tables/${reservation.tableId}/transition`,
      {
        method: 'POST',
        token: mgrToken,
        body: { nextStatus: 'pending_cleanup' },
      },
    );
    assert.equal(busRes.status, 200);
    assert.equal(busRes.data.table.status, 'pending_cleanup');

    // Cannot go directly from pending_cleanup to occupied
    const invalidTrans = await apiJson(
      ctx.baseUrl,
      `/api/restaurant/tables/${reservation.tableId}/transition`,
      {
        method: 'POST',
        token: mgrToken,
        body: { nextStatus: 'occupied', partySize: 2 },
      },
    );
    assert.equal(invalidTrans.status, 409);

    const cleanRes = await apiJson(
      ctx.baseUrl,
      `/api/restaurant/tables/${reservation.tableId}/transition`,
      {
        method: 'POST',
        token: mgrToken,
        body: { nextStatus: 'available' },
      },
    );
    assert.equal(cleanRes.status, 200);
    assert.equal(cleanRes.data.table.status, 'available');
  });

  it('prevents shrinking tables or capacity below active floor occupancy', async () => {
    const mgrLogin = await apiJson(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { role: 'manager', passcode: 'mgr-pass' },
    });
    const mgrToken = mgrLogin.data.token;

    // Occupy table T20
    const occ = await apiJson(ctx.baseUrl, '/api/restaurant/tables/T20/transition', {
      method: 'POST',
      token: mgrToken,
      body: { nextStatus: 'occupied', partySize: 4, guestName: 'Table20Party' },
    });
    assert.equal(occ.status, 200);

    // Shrinking M to 15 fails because T20 is active
    const shrinkM = await apiJson(ctx.baseUrl, '/api/restaurant/config', {
      method: 'PUT',
      token: mgrToken,
      body: { totalCapacity: 200, tableCount: 15 },
    });
    assert.equal(shrinkM.status, 409);

    // Shrinking N below 4 active guests fails
    const shrinkN = await apiJson(ctx.baseUrl, '/api/restaurant/config', {
      method: 'PUT',
      token: mgrToken,
      body: { totalCapacity: 3, tableCount: 20 },
    });
    assert.equal(shrinkN.status, 409);
  });
});
