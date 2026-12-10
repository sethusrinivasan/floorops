import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { loadConfig } from '../server/config/env.js';
import { MemoryRepository } from '../server/db/repository.js';
import { createApp } from '../server/app.js';

describe('FloorOps Concurrency & Idempotency Tests', () => {
  let server;
  let baseUrl;
  let floorService;

  beforeEach(async () => {
    const config = loadConfig({
      storageMode: 'memory',
      authSecret: 'test-secret-concurrency',
      defaultCapacity: 200,
      defaultTableCount: 20,
      serveStatic: false,
    });
    const repo = new MemoryRepository();
    const created = createApp({ config, repo });
    floorService = created.floorService;
    await floorService.ensureInitialized();

    server = created.app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('allows strictly 1 winner when 25 concurrent clients contend for the exact same table and slot', async () => {
    const results = await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        fetch(`${baseUrl}/api/public/reservations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': `contend-${i}-${crypto.randomUUID()}`,
          },
          body: JSON.stringify({
            date: '2026-12-21',
            timeslot: '18:30',
            partySize: 2,
            guestName: `Contender-${i}`,
            tableId: 'T01',
          }),
        }).then(async (r) => ({ status: r.status, body: await r.json() })),
      ),
    );

    const winners = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);

    assert.equal(winners.length, 1);
    assert.equal(conflicts.length, 24);
  });

  it('never double-books tables under 30 concurrent auto-packed requests across 20 tables', async () => {
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        fetch(`${baseUrl}/api/public/reservations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': `burst-${i}`,
          },
          body: JSON.stringify({
            date: '2026-12-22',
            timeslot: '20:00',
            partySize: 4,
            guestName: `Burst-${i}`,
          }),
        }).then(async (r) => ({ status: r.status, body: await r.json() })),
      ),
    );

    const booked = results.filter((r) => r.status === 201).map((r) => r.body.reservation);
    const conflicts = results.filter((r) => r.status === 409);

    assert.equal(booked.length, 20);
    assert.equal(conflicts.length, 10);

    const assignedTables = new Set(booked.map((b) => b.tableId));
    assert.equal(assignedTables.size, 20);
  });

  it('guarantees idempotency under 10 concurrent retries with the same Idempotency-Key and rejects mismatched payloads', async () => {
    const key = `same-key-${crypto.randomUUID()}`;
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        fetch(`${baseUrl}/api/public/reservations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': key,
          },
          body: JSON.stringify({
            date: '2026-12-23',
            timeslot: '17:00',
            partySize: 4,
            guestName: 'Retry Guest',
          }),
        }).then(async (r) => ({ status: r.status, body: await r.json() })),
      ),
    );

    const reservationIds = new Set(results.map((r) => r.body.reservation.reservationId));
    assert.equal(reservationIds.size, 1);

    // Reusing the same Idempotency-Key with a different payload must return 409
    const mismatch = await fetch(`${baseUrl}/api/public/reservations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
      },
      body: JSON.stringify({
        date: '2026-12-23',
        timeslot: '17:00',
        partySize: 6,
        guestName: 'Different Guest',
      }),
    });
    assert.equal(mismatch.status, 409);
  });

  it('handles concurrent cancellations cleanly and frees the slot for re-booking', async () => {
    const createRes = await fetch(`${baseUrl}/api/public/reservations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'create-before-cancel' },
      body: JSON.stringify({
        date: '2026-12-24',
        timeslot: '18:30',
        partySize: 4,
        guestName: 'Cancel Race',
        tableId: 'T05',
      }),
    });
    const created = await createRes.json();
    const resId = created.reservation.reservationId;

    // 8 concurrent cancel requests on the same reservation
    const cancelResponses = await Promise.all(
      Array.from({ length: 8 }, () =>
        fetch(`${baseUrl}/api/public/reservations/${resId}/cancel`, { method: 'POST' }).then(
          async (r) => ({ status: r.status, body: await r.json() }),
        ),
      ),
    );

    for (const c of cancelResponses) {
      assert.ok(c.status === 200 || c.status === 409);
    }

    // Slot T05 must now be bookable again
    const rebook = await fetch(`${baseUrl}/api/public/reservations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'rebook-after-cancel' },
      body: JSON.stringify({
        date: '2026-12-24',
        timeslot: '18:30',
        partySize: 4,
        guestName: 'New Guest',
        tableId: 'T05',
      }),
    });
    assert.equal(rebook.status, 201);
  });
});
