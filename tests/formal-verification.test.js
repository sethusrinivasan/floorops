import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../server/config/env.js';
import { MemoryRepository } from '../server/db/repository.js';
import {
  DEFAULT_TIMESLOTS,
  FloorService,
  TABLE_STATUSES,
  VALID_TABLE_TRANSITIONS,
  distributeCapacity,
  generateFloorTables,
} from '../server/services/floorService.js';
import { MetricsService } from '../server/services/metricsService.js';

/**
 * Deterministic PRNG (Mulberry32) so formal model-checking traces are reproducible.
 */
function createRng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function assertSystemInvariants(repo) {
  const cfg = await repo.getConfig();
  const tables = await repo.listTables();
  const reservations = await repo.listAllReservations();

  // Invariant 1: Capacity & table count conservation
  assert.equal(tables.length, cfg.tableCount, 'Table count M must equal configured tableCount');
  const capSum = tables.reduce((acc, t) => acc + t.capacity, 0);
  assert.equal(capSum, cfg.totalCapacity, 'Sum of table capacities must equal totalCapacity N');

  // Invariant 2: Status partition conservation & guest bounds
  let partitionCount = 0;
  for (const t of tables) {
    assert.ok(TABLE_STATUSES.includes(t.status), `Invalid table status ${t.status}`);
    assert.ok(t.currentGuests >= 0, 'currentGuests must be non-negative');
    assert.ok(t.currentGuests <= t.capacity, 'currentGuests must never exceed table capacity');
    partitionCount += 1;
  }
  assert.equal(partitionCount, cfg.tableCount);

  // Invariant 3 & 4: Per-slot uniqueness (no double booking) & slot capacity bound
  const activeBySlot = new Map();
  for (const r of reservations) {
    if (!['confirmed', 'seated'].includes(r.status)) continue;
    const list = activeBySlot.get(r.slotKey) || [];
    list.push(r);
    activeBySlot.set(r.slotKey, list);
  }

  for (const [slotKey, list] of activeBySlot.entries()) {
    const seenTables = new Set();
    let slotGuests = 0;
    for (const r of list) {
      assert.ok(!seenTables.has(r.tableId), `Double booking detected in ${slotKey} for ${r.tableId}`);
      seenTables.add(r.tableId);
      slotGuests += r.partySize;
      assert.ok(r.partySize <= r.tableCapacity, 'Reservation partySize cannot exceed tableCapacity');
    }
    assert.ok(
      slotGuests <= cfg.totalCapacity,
      `Slot ${slotKey} guests (${slotGuests}) exceeded totalCapacity (${cfg.totalCapacity})`,
    );
  }
}

describe('FloorOps Formal Verification & Property-Based Invariant Tests', () => {
  it('verifies capacity distribution invariant sum(capacities) == N across boundary cases', () => {
    const cases = [
      [200, 20],
      [20, 200],
      [1, 1],
      [100, 1],
      [1, 100],
      [57, 13],
      [999, 43],
    ];

    for (const [n, m] of cases) {
      const caps = distributeCapacity(n, m);
      assert.equal(caps.length, m);
      assert.equal(
        caps.reduce((a, b) => a + b, 0),
        n,
        `Capacity sum mismatch for N=${n}, M=${m}`,
      );
      const tables = generateFloorTables({ totalCapacity: n, tableCount: m });
      assert.equal(tables.length, m);
      assert.equal(tables.reduce((a, t) => a + t.capacity, 0), n);
    }
  });

  it('exhaustively verifies finite-state-machine transitions for all (from, to) table status pairs', async () => {
    const config = loadConfig({ storageMode: 'memory', defaultCapacity: 40, defaultTableCount: 4 });
    const repo = new MemoryRepository();
    const service = new FloorService(repo, config, new MetricsService());
    await service.ensureInitialized();

    for (const fromStatus of TABLE_STATUSES) {
      for (const toStatus of TABLE_STATUSES) {
        // Reset T01 cleanly to fromStatus
        const cur = await repo.getTable('T01');
        await repo.updateTable({
          tableId: 'T01',
          expectedVersion: cur.version,
          updates: {
            status: fromStatus,
            currentGuests: fromStatus === 'occupied' || fromStatus === 'reserved' ? 2 : 0,
            currentPartyName: '',
            currentReservationId: '',
          },
        });

        const allowed = fromStatus === toStatus || VALID_TABLE_TRANSITIONS[fromStatus].includes(toStatus);
        if (allowed) {
          const updated = await service.transitionTable({
            tableId: 'T01',
            nextStatus: toStatus,
            partySize: 2,
          });
          assert.equal(updated.status, toStatus);
        } else {
          await assert.rejects(
            () => service.transitionTable({ tableId: 'T01', nextStatus: toStatus, partySize: 2 }),
            (err) => err.statusCode === 409,
          );
        }
      }
    }
  });

  it('preserves all domain invariants across 160 randomized concurrent operations (model checking)', async () => {
    const rng = createRng(20261209);
    const config = loadConfig({ storageMode: 'memory', defaultCapacity: 200, defaultTableCount: 20 });
    const repo = new MemoryRepository();
    const service = new FloorService(repo, config, new MetricsService());
    await service.ensureInitialized();

    const dates = ['2026-12-28', '2026-12-29'];
    const createdIds = [];

    for (let step = 0; step < 40; step += 1) {
      // Execute a parallel batch of 4 mixed operations per step
      const batch = Array.from({ length: 4 }, (_, k) => {
        const opRoll = rng();
        const date = dates[Math.floor(rng() * dates.length)];
        const slot = DEFAULT_TIMESLOTS[Math.floor(rng() * DEFAULT_TIMESLOTS.length)];
        const partySize = 1 + Math.floor(rng() * 8);

        if (opRoll < 0.5 || createdIds.length === 0) {
          return service
            .bookReservation({
              date,
              timeslot: slot,
              partySize,
              guestName: `ModelGuest-${step}-${k}`,
              idempotencyKey: `model-${step}-${k}`,
            })
            .then((res) => {
              createdIds.push(res.reservation.reservationId);
            })
            .catch((err) => {
              assert.ok(err.statusCode === 400 || err.statusCode === 409);
            });
        }

        if (opRoll < 0.72) {
          const id = createdIds[Math.floor(rng() * createdIds.length)];
          return service.cancelReservation(id).catch((err) => {
            assert.ok(err.statusCode === 404 || err.statusCode === 409);
          });
        }

        if (opRoll < 0.88) {
          const id = createdIds[Math.floor(rng() * createdIds.length)];
          return service.seatReservation(id).catch((err) => {
            assert.ok(err.statusCode === 404 || err.statusCode === 409);
          });
        }

        const tableNum = String(1 + Math.floor(rng() * 10)).padStart(2, '0');
        const nextStatus = TABLE_STATUSES[Math.floor(rng() * TABLE_STATUSES.length)];
        return service
          .transitionTable({
            tableId: `T${tableNum}`,
            nextStatus,
            partySize: 2,
          })
          .catch((err) => {
            assert.ok(err.statusCode === 400 || err.statusCode === 404 || err.statusCode === 409);
          });
      });

      await Promise.all(batch);
      await assertSystemInvariants(repo);
    }
  });
});
