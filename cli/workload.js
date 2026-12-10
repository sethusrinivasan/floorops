#!/usr/bin/env node
/**
 * FloorOps Simulated Workload CLI
 * Exercises concurrent bookings, slot contention, idempotent retries, and parallel cancellations
 * against either a local standalone/Docker server or a deployed AWS Amplify URL.
 *
 * Example:
 *   node cli/workload.js --url http://localhost:3000 --concurrency 10 --party-size 4
 *   node cli/workload.js --url https://preview-xxxx--floorops.amplify.app --concurrency 10
 */

import crypto from 'node:crypto';

function parseArgs(argv) {
  const args = {
    url: 'http://localhost:3000',
    concurrency: 10,
    contenders: 5,
    partySize: 4,
    date: tomorrowIsoDate(),
    timeslot: '18:30',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const next = argv[i + 1];
    if (key === '--url' && next) {
      args.url = next.replace(/\/+$/, '');
      i += 1;
    } else if (key === '--concurrency' && next) {
      args.concurrency = Math.max(1, Number(next));
      i += 1;
    } else if (key === '--contenders' && next) {
      args.contenders = Math.max(2, Number(next));
      i += 1;
    } else if (key === '--party-size' && next) {
      args.partySize = Math.max(1, Number(next));
      i += 1;
    } else if (key === '--date' && next) {
      args.date = next;
      i += 1;
    } else if (key === '--timeslot' && next) {
      args.timeslot = next;
      i += 1;
    }
  }
  return args;
}

function tomorrowIsoDate() {
  const d = new Date(Date.now() + 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

async function timedFetch(url, options = {}) {
  const start = performance.now();
  const res = await fetch(url, options);
  const elapsedMs = performance.now() - start;
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  return { status: res.status, elapsedMs, body };
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return Math.round(sorted[idx] * 100) / 100;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  console.log(`FloorOps Workload CLI target=${opts.url} date=${opts.date} slot=${opts.timeslot}`);

  const health = await timedFetch(`${opts.url}/api/health`);
  if (health.status !== 200) {
    throw new Error(`Health check failed (${health.status}): ${JSON.stringify(health.body)}`);
  }
  console.log(`Health OK (${health.elapsedMs.toFixed(1)}ms): storage=${health.body.storage}`);

  const beforeAvail = await timedFetch(
    `${opts.url}/api/public/availability?date=${opts.date}&partySize=${opts.partySize}`,
  );
  const slotBefore = beforeAvail.body.timeslots.find((s) => s.timeslot === opts.timeslot);
  if (!slotBefore || !slotBefore.recommendedTableId) {
    throw new Error(`Slot ${opts.timeslot} has no bookable table on ${opts.date}`);
  }
  console.log(
    `Baseline availability: tables=${slotBefore.availableTablesCount}, seats=${slotBefore.availableCapacitySeats}, recommended=${slotBefore.recommendedTableId}`,
  );

  const createdIds = [];
  const latencies = [];

  // Phase 1: Contention test - N concurrent requests targeting the exact same table & slot
  const contestedTable = slotBefore.recommendedTableId;
  console.log(
    `\n[Phase 1] Launching ${opts.contenders} concurrent requests contending for table ${contestedTable}...`,
  );
  const contentionResults = await Promise.all(
    Array.from({ length: opts.contenders }, (_, i) =>
      timedFetch(`${opts.url}/api/public/reservations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': `cli_contend_${crypto.randomUUID()}`,
        },
        body: JSON.stringify({
          date: opts.date,
          timeslot: opts.timeslot,
          partySize: opts.partySize,
          guestName: `Contender-${i + 1}`,
          tableId: contestedTable,
          source: 'cli',
        }),
      }),
    ),
  );

  let contentionWinners = 0;
  let contentionConflicts = 0;
  for (const r of contentionResults) {
    latencies.push(r.elapsedMs);
    if (r.status === 201) {
      contentionWinners += 1;
      createdIds.push(r.body.reservation.reservationId);
    } else if (r.status === 409) {
      contentionConflicts += 1;
    } else {
      throw new Error(`Unexpected contention status ${r.status}: ${JSON.stringify(r.body)}`);
    }
  }
  console.log(
    `Contention result: winners=${contentionWinners} (expected 1), conflicts=${contentionConflicts} (expected ${opts.contenders - 1})`,
  );
  if (contentionWinners !== 1) {
    throw new Error(`Expected exactly 1 winner under contention, got ${contentionWinners}`);
  }

  // Phase 2: Idempotency test - 4 simultaneous requests with identical Idempotency-Key
  const sharedKey = `cli_idemp_${crypto.randomUUID()}`;
  console.log(`\n[Phase 2] Launching 4 simultaneous idempotent retries (key=${sharedKey})...`);
  const idempResults = await Promise.all(
    Array.from({ length: 4 }, () =>
      timedFetch(`${opts.url}/api/public/reservations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': sharedKey,
        },
        body: JSON.stringify({
          date: opts.date,
          timeslot: opts.timeslot,
          partySize: opts.partySize,
          guestName: 'Idempotent Guest',
          source: 'cli',
        }),
      }),
    ),
  );

  const uniqueIdempResIds = new Set();
  let replayCount = 0;
  for (const r of idempResults) {
    latencies.push(r.elapsedMs);
    if (r.status !== 200 && r.status !== 201) {
      throw new Error(`Unexpected idempotency status ${r.status}: ${JSON.stringify(r.body)}`);
    }
    uniqueIdempResIds.add(r.body.reservation.reservationId);
    if (r.body.idempotentReplay) replayCount += 1;
  }
  for (const id of uniqueIdempResIds) createdIds.push(id);
  console.log(
    `Idempotency result: uniqueReservations=${uniqueIdempResIds.size} (expected 1), replays=${replayCount}`,
  );
  if (uniqueIdempResIds.size !== 1) {
    throw new Error(`Expected 1 unique reservation across idempotent retries, got ${uniqueIdempResIds.size}`);
  }

  // Phase 3: Parallel auto-packed bookings
  console.log(`\n[Phase 3] Launching ${opts.concurrency} concurrent best-fit reservations...`);
  const burstResults = await Promise.all(
    Array.from({ length: opts.concurrency }, (_, i) =>
      timedFetch(`${opts.url}/api/public/reservations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': `cli_burst_${crypto.randomUUID()}`,
        },
        body: JSON.stringify({
          date: opts.date,
          timeslot: opts.timeslot,
          partySize: opts.partySize,
          guestName: `BurstGuest-${i + 1}`,
          source: 'cli',
        }),
      }),
    ),
  );

  let burstSuccess = 0;
  let burstConflicts = 0;
  for (const r of burstResults) {
    latencies.push(r.elapsedMs);
    if (r.status === 201) {
      burstSuccess += 1;
      createdIds.push(r.body.reservation.reservationId);
    } else if (r.status === 409) {
      burstConflicts += 1;
    } else {
      throw new Error(`Unexpected burst status ${r.status}: ${JSON.stringify(r.body)}`);
    }
  }
  console.log(`Burst result: booked=${burstSuccess}, capacityOrSlotConflicts=${burstConflicts}`);

  // Phase 4: Concurrent cancellations to free up all tables
  console.log(`\n[Phase 4] Cancelling ${createdIds.length} reservations concurrently...`);
  const cancelResults = await Promise.all(
    createdIds.map((id) =>
      timedFetch(`${opts.url}/api/public/reservations/${id}/cancel`, { method: 'POST' }),
    ),
  );
  for (const r of cancelResults) {
    latencies.push(r.elapsedMs);
    if (r.status !== 200) {
      throw new Error(`Cancel failed (${r.status}): ${JSON.stringify(r.body)}`);
    }
  }

  const afterAvail = await timedFetch(
    `${opts.url}/api/public/availability?date=${opts.date}&partySize=${opts.partySize}`,
  );
  const slotAfter = afterAvail.body.timeslots.find((s) => s.timeslot === opts.timeslot);
  console.log(
    `Post-cleanup availability: tables=${slotAfter.availableTablesCount} (baseline ${slotBefore.availableTablesCount}), seats=${slotAfter.availableCapacitySeats} (baseline ${slotBefore.availableCapacitySeats})`,
  );

  if (slotAfter.availableTablesCount !== slotBefore.availableTablesCount) {
    throw new Error('Table count did not return to baseline after concurrent cancellations');
  }

  console.log(
    `\nWorkload Summary: totalRequests=${latencies.length} p50=${percentile(latencies, 0.5)}ms p95=${percentile(latencies, 0.95)}ms p99=${percentile(latencies, 0.99)}ms`,
  );
}

main().catch((err) => {
  console.error('Workload failed:', err.message);
  process.exit(1);
});
