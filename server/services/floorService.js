import crypto from 'node:crypto';
import { ConflictError, NotFoundError, ValidationError } from '../db/repository.js';

export const DEFAULT_TIMESLOTS = ['11:00', '12:30', '14:00', '17:00', '18:30', '20:00', '21:30'];

export const TABLE_STATUSES = ['available', 'reserved', 'occupied', 'pending_cleanup'];

export const VALID_TABLE_TRANSITIONS = {
  available: ['reserved', 'occupied', 'pending_cleanup'],
  reserved: ['occupied', 'available', 'pending_cleanup'],
  occupied: ['pending_cleanup', 'available'],
  pending_cleanup: ['available'],
};

const ZONES = ['Window', 'Main Floor', 'Booth', 'Patio'];

/**
 * Generates M tables whose capacities sum exactly to N.
 * Uses realistic hospitality table tiers (2, 4, 6, 8, 10, 12, ...) when N >= 2*M.
 */
export function generateFloorTables({ totalCapacity, tableCount, existingTables = [] }) {
  if (!Number.isInteger(tableCount) || tableCount < 1 || tableCount > 500) {
    throw new ValidationError('tableCount (M) must be an integer between 1 and 500');
  }
  if (!Number.isInteger(totalCapacity) || totalCapacity < 1 || totalCapacity > 10000) {
    throw new ValidationError('totalCapacity (N) must be an integer between 1 and 10000');
  }

  const capacities = distributeCapacity(totalCapacity, tableCount);
  const existingMap = new Map(existingTables.map((t) => [t.tableId, t]));
  const cols = Math.min(6, Math.max(2, Math.ceil(Math.sqrt(tableCount))));
  const now = new Date().toISOString();

  const tables = [];
  for (let i = 0; i < tableCount; i += 1) {
    const num = String(i + 1).padStart(2, '0');
    const tableId = `T${num}`;
    const prev = existingMap.get(tableId);
    const keepState = prev && prev.status !== 'available';

    tables.push({
      tableId,
      label: `Table ${num}`,
      zone: ZONES[i % ZONES.length],
      capacity: capacities[i],
      status: keepState ? prev.status : 'available',
      currentGuests: keepState ? Math.min(prev.currentGuests || 0, capacities[i]) : 0,
      currentPartyName: keepState ? prev.currentPartyName || '' : '',
      currentReservationId: keepState ? prev.currentReservationId || '' : '',
      x: i % cols,
      y: Math.floor(i / cols),
      version: prev ? prev.version + 1 : 1,
      updatedAt: now,
    });
  }
  return tables;
}

export function distributeCapacity(totalCapacity, tableCount) {
  const capacities = new Array(tableCount).fill(0);

  if (totalCapacity < tableCount) {
    for (let i = 0; i < totalCapacity; i += 1) {
      capacities[i] = 1;
    }
    return capacities;
  }

  // Start with a base pattern cycling [4, 6, 8, 10, 12] scaled toward average,
  // then adjust cleanly so sum === totalCapacity and every table >= 1.
  const avg = totalCapacity / tableCount;
  const baseSizes =
    avg >= 8
      ? [4, 6, 8, 12, 16, 14]
      : avg >= 4
        ? [2, 4, 4, 6, 8]
        : [Math.max(1, Math.floor(avg))];

  let running = 0;
  for (let i = 0; i < tableCount; i += 1) {
    const cap = Math.max(1, Math.min(totalCapacity - (tableCount - 1 - i), baseSizes[i % baseSizes.length]));
    capacities[i] = cap;
    running += cap;
  }

  let idx = 0;
  while (running < totalCapacity) {
    capacities[idx % tableCount] += 1;
    running += 1;
    idx += 1;
  }

  idx = 0;
  let guard = 0;
  while (running > totalCapacity && guard < totalCapacity * 10) {
    const pos = idx % tableCount;
    if (capacities[pos] > 1) {
      capacities[pos] -= 1;
      running -= 1;
    }
    idx += 1;
    guard += 1;
  }

  return capacities;
}

/**
 * Best-fit bin-packing selector: picks the smallest unblocked table with capacity >= partySize.
 */
export function findBestFitTable(tables, partySize, blockedTableIds = new Set()) {
  const candidates = tables
    .filter((t) => t.capacity >= partySize && !blockedTableIds.has(t.tableId))
    .sort((a, b) => a.capacity - b.capacity || a.tableId.localeCompare(b.tableId));

  if (candidates.length === 0) {
    return null;
  }

  const chosen = candidates[0];
  const wastedSeats = chosen.capacity - partySize;
  const packingEfficiencyPct = Math.round((partySize / chosen.capacity) * 10000) / 100;
  return {
    table: chosen,
    wastedSeats,
    packingEfficiencyPct,
  };
}

/**
 * Core FloorOps domain service coordinating floor layout, occupancy packing,
 * reservation concurrency/idempotency, and capacity reconfiguration.
 */
export class FloorService {
  constructor(repo, config, metrics) {
    this.repo = repo;
    this.config = config;
    this.metrics = metrics;
    this.initialized = false;
  }

  async ensureInitialized() {
    if (this.initialized) {
      const cfg = await this.repo.getConfig();
      if (cfg) return cfg;
    }

    const existing = await this.repo.getConfig();
    if (!existing) {
      const now = new Date().toISOString();
      const initialConfig = {
        totalCapacity: this.config.defaultCapacity,
        tableCount: this.config.defaultTableCount,
        timeslots: [...DEFAULT_TIMESLOTS],
        version: 1,
        updatedAt: now,
      };
      const created = await this.repo.putConfigIfAbsent(initialConfig);
      if (created) {
        const tables = generateFloorTables({
          totalCapacity: initialConfig.totalCapacity,
          tableCount: initialConfig.tableCount,
        });
        await this.repo.batchPutTables(tables);
        this.metrics?.log('INFO', 'floor', 'Initialized default restaurant floor', {
          totalCapacity: initialConfig.totalCapacity,
          tableCount: initialConfig.tableCount,
        });
      }
    } else {
      const tables = await this.repo.listTables();
      if (tables.length === 0) {
        const seeded = generateFloorTables({
          totalCapacity: existing.totalCapacity,
          tableCount: existing.tableCount,
        });
        await this.repo.batchPutTables(seeded);
      }
    }

    this.initialized = true;
    return this.repo.getConfig();
  }

  async getFloorSnapshot({ date } = {}) {
    const cfg = await this.ensureInitialized();
    const targetDate = date || todayIsoDate();
    const [tables, allReservations] = await Promise.all([
      this.repo.listTables(),
      this.repo.listAllReservations(),
    ]);

    const dateReservations = allReservations.filter((r) => r.date === targetDate);
    const activeReservations = dateReservations.filter((r) =>
      ['confirmed', 'seated'].includes(r.status),
    );

    const statusCounts = {
      available: 0,
      reserved: 0,
      occupied: 0,
      pending_cleanup: 0,
    };
    let occupiedSeats = 0;
    let reservedSeats = 0;
    let allocatedSeatCapacity = 0;

    for (const t of tables) {
      statusCounts[t.status] = (statusCounts[t.status] || 0) + 1;
      if (t.status === 'occupied') {
        occupiedSeats += t.currentGuests || 0;
        allocatedSeatCapacity += t.capacity;
      } else if (t.status === 'reserved') {
        reservedSeats += t.currentGuests || 0;
        allocatedSeatCapacity += t.capacity;
      }
    }

    const totalTableCap = tables.reduce((acc, t) => acc + t.capacity, 0);
    const activeGuests = occupiedSeats + reservedSeats;
    const packingEfficiencyPct =
      allocatedSeatCapacity > 0
        ? Math.round((activeGuests / allocatedSeatCapacity) * 10000) / 100
        : 100;

    return {
      restaurant: {
        name: 'FloorOps',
        totalCapacity: cfg.totalCapacity,
        tableCount: cfg.tableCount,
        actualTableCapacitySum: totalTableCap,
        timeslots: cfg.timeslots || DEFAULT_TIMESLOTS,
        version: cfg.version,
        updatedAt: cfg.updatedAt,
      },
      date: targetDate,
      summary: {
        ...statusCounts,
        totalTables: tables.length,
        totalCapacity: cfg.totalCapacity,
        occupiedSeats,
        reservedSeats,
        availableSeats: Math.max(0, cfg.totalCapacity - activeGuests),
        occupancyPct:
          cfg.totalCapacity > 0
            ? Math.round((activeGuests / cfg.totalCapacity) * 10000) / 100
            : 0,
        packingEfficiencyPct,
      },
      tables,
      reservations: dateReservations,
      activeReservationsCount: activeReservations.length,
    };
  }

  async getPublicAvailability({ date, partySize = 2 } = {}) {
    const cfg = await this.ensureInitialized();
    const targetDate = validateDate(date || todayIsoDate());
    const size = Number(partySize);
    if (!Number.isInteger(size) || size < 1 || size > 100) {
      throw new ValidationError('partySize must be an integer between 1 and 100');
    }

    const tables = await this.repo.listTables();
    const timeslots = cfg.timeslots || DEFAULT_TIMESLOTS;
    const slotSummaries = await Promise.all(
      timeslots.map(async (slot) => {
        const slotKey = makeSlotKey(targetDate, slot);
        const slotRes = await this.repo.listReservationsBySlot(slotKey);
        const active = slotRes.filter((r) => ['confirmed', 'seated'].includes(r.status));
        const blockedIds = new Set(active.map((r) => r.tableId));
        const bookedSeats = active.reduce((acc, r) => acc + r.partySize, 0);

        const openTables = tables.filter((t) => !blockedIds.has(t.tableId));
        const fittingTables = openTables.filter((t) => t.capacity >= size);
        const bestFit = findBestFitTable(tables, size, blockedIds);
        const availableCapacity = Math.max(0, cfg.totalCapacity - bookedSeats);

        return {
          timeslot: slot,
          slotKey,
          availableTablesCount: openTables.length,
          reservedTablesCount: blockedIds.size,
          totalTables: tables.length,
          availableCapacitySeats: availableCapacity,
          bookedSeats,
          totalCapacity: cfg.totalCapacity,
          tablesFittingPartyCount: fittingTables.length,
          maxPartySizeFit: openTables.reduce((m, t) => Math.max(m, t.capacity), 0),
          recommendedTableId: bestFit ? bestFit.table.tableId : null,
          recommendedTableCapacity: bestFit ? bestFit.table.capacity : null,
          bookable: Boolean(bestFit) && availableCapacity >= size,
        };
      }),
    );

    const floorAvailableCount = tables.filter((t) => t.status === 'available').length;
    const floorReservedOrBusySeats = tables
      .filter((t) => t.status === 'occupied' || t.status === 'reserved')
      .reduce((acc, t) => acc + (t.currentGuests || 0), 0);

    return {
      restaurantName: 'FloorOps',
      date: targetDate,
      partySize: size,
      totalCapacity: cfg.totalCapacity,
      totalTables: tables.length,
      floorAvailableTablesCount: floorAvailableCount,
      floorAvailableCapacitySeats: Math.max(0, cfg.totalCapacity - floorReservedOrBusySeats),
      timeslots: slotSummaries,
    };
  }

  async reconfigureRestaurant({ totalCapacity, tableCount, timeslots }) {
    const cfg = await this.ensureInitialized();
    const nextN = Number(totalCapacity);
    const nextM = Number(tableCount);

    const existingTables = await this.repo.listTables();
    const busyBeyondLimit = existingTables
      .slice(nextM)
      .filter((t) => t.status !== 'available');

    if (busyBeyondLimit.length > 0) {
      throw new ConflictError(
        'ACTIVE_TABLES_BEYOND_COUNT',
        `Cannot reduce table count to ${nextM}: tables ${busyBeyondLimit.map((t) => t.tableId).join(', ')} are currently active`,
      );
    }

    const activeGuestsSum = existingTables
      .filter((t) => t.status !== 'available')
      .reduce((acc, t) => acc + (t.currentGuests || 0), 0);
    if (nextN < activeGuestsSum) {
      throw new ConflictError(
        'ACTIVE_GUESTS_EXCEED_CAPACITY',
        `Cannot reduce capacity to ${nextN}: ${activeGuestsSum} guests are currently seated or reserved on the floor`,
      );
    }

    const nextSlots =
      Array.isArray(timeslots) && timeslots.length > 0
        ? timeslots.map((s) => String(s).trim()).filter(Boolean)
        : cfg.timeslots || DEFAULT_TIMESLOTS;

    const nextTables = generateFloorTables({
      totalCapacity: nextN,
      tableCount: nextM,
      existingTables,
    });

    const removedIds = existingTables
      .filter((t) => !nextTables.some((nt) => nt.tableId === t.tableId))
      .map((t) => t.tableId);

    const updatedConfig = await this.repo.updateConfig({
      expectedVersion: cfg.version,
      updates: {
        totalCapacity: nextN,
        tableCount: nextM,
        timeslots: nextSlots,
        updatedAt: new Date().toISOString(),
      },
    });

    await this.repo.batchPutTables(nextTables);
    if (removedIds.length > 0) {
      await this.repo.batchDeleteTables(removedIds);
    }

    this.metrics?.log('INFO', 'config', 'Reconfigured restaurant capacity and tables', {
      totalCapacity: nextN,
      tableCount: nextM,
    });

    return {
      config: updatedConfig,
      tables: nextTables,
    };
  }

  async bookReservation({
    date,
    timeslot,
    partySize,
    guestName,
    guestContact = '',
    tableId = '',
    source = 'public',
    idempotencyKey = '',
  }) {
    const cfg = await this.ensureInitialized();
    const targetDate = validateDate(date || todayIsoDate());
    const validSlots = cfg.timeslots || DEFAULT_TIMESLOTS;
    if (!validSlots.includes(timeslot)) {
      throw new ValidationError(`Invalid timeslot '${timeslot}'. Available: ${validSlots.join(', ')}`);
    }

    const size = Number(partySize);
    if (!Number.isInteger(size) || size < 1 || size > 100) {
      throw new ValidationError('partySize must be an integer between 1 and 100');
    }
    if (!guestName || !String(guestName).trim()) {
      throw new ValidationError('guestName is required');
    }

    const cleanName = String(guestName).trim();
    const cleanContact = String(guestContact || '').trim();
    const cleanIdempKey = String(idempotencyKey || '').trim();
    const requestHash = hashRequest({
      date: targetDate,
      timeslot,
      partySize: size,
      guestName: cleanName,
      tableId: tableId || '',
    });

    // Fast path idempotency check before checking slot packing
    if (cleanIdempKey) {
      const existingIdemp = await this.repo.getIdempotencyRecord(cleanIdempKey);
      if (existingIdemp) {
        if (existingIdemp.requestHash !== requestHash) {
          throw new ConflictError(
            'IDEMPOTENCY_MISMATCH',
            'Idempotency-Key already used with a different reservation payload',
          );
        }
        this.metrics?.recordIdempotentReplay(cleanIdempKey, {
          reservationId: existingIdemp.reservationId,
        });
        return { replayed: true, reservation: existingIdemp.response };
      }
    }

    const slotKey = makeSlotKey(targetDate, timeslot);
    const maxAttempts = tableId ? 1 : 6;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const [tables, slotReservations] = await Promise.all([
        this.repo.listTables(),
        this.repo.listReservationsBySlot(slotKey),
      ]);

      const activeSlotRes = slotReservations.filter((r) =>
        ['confirmed', 'seated'].includes(r.status),
      );
      const bookedSeatsInSlot = activeSlotRes.reduce((acc, r) => acc + r.partySize, 0);
      if (bookedSeatsInSlot + size > cfg.totalCapacity) {
        throw new ConflictError(
          'CAPACITY_EXCEEDED',
          `Timeslot ${timeslot} only has ${Math.max(0, cfg.totalCapacity - bookedSeatsInSlot)} seats remaining`,
        );
      }

      const blockedTableIds = new Set(activeSlotRes.map((r) => r.tableId));
      let chosenTable = null;
      if (tableId) {
        const requested = tables.find((t) => t.tableId === tableId);
        if (!requested) {
          throw new NotFoundError(`Table ${tableId} does not exist`);
        }
        if (requested.capacity < size) {
          throw new ValidationError(
            `Table ${tableId} has capacity ${requested.capacity}, which cannot fit party of ${size}`,
          );
        }
        if (blockedTableIds.has(tableId)) {
          throw new ConflictError(
            'TABLE_ALREADY_RESERVED',
            `Table ${tableId} is already reserved for ${targetDate} ${timeslot}`,
          );
        }
        chosenTable = requested;
      } else {
        const bestFit = findBestFitTable(tables, size, blockedTableIds);
        if (!bestFit) {
          throw new ConflictError(
            'NO_SUITABLE_TABLE',
            `No available table can fit party of ${size} at ${targetDate} ${timeslot}`,
          );
        }
        chosenTable = bestFit.table;
      }

      const now = new Date().toISOString();
      const reservation = {
        reservationId: `res_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
        slotKey,
        date: targetDate,
        timeslot,
        tableId: chosenTable.tableId,
        tableCapacity: chosenTable.capacity,
        partySize: size,
        guestName: cleanName,
        guestContact: cleanContact,
        status: 'confirmed',
        source,
        idempotencyKey: cleanIdempKey || undefined,
        createdAt: now,
        updatedAt: now,
        version: 1,
      };

      const lockPk = makeLockPk(targetDate, timeslot, chosenTable.tableId);
      const syncFloorTable =
        targetDate === todayIsoDate() && chosenTable.status === 'available'
          ? { tableId: chosenTable.tableId, expectedVersion: chosenTable.version }
          : null;

      try {
        const result = await this.repo.createReservationTx({
          reservation,
          lockPk,
          idempotencyKey: cleanIdempKey,
          requestHash,
          floorTableSync: syncFloorTable,
        });

        if (result.replayed) {
          this.metrics?.recordIdempotentReplay(cleanIdempKey, {
            reservationId: result.reservation.reservationId,
          });
        } else {
          this.metrics?.log('INFO', 'reservations', 'Booked reservation', {
            reservationId: result.reservation.reservationId,
            tableId: chosenTable.tableId,
            slotKey,
            partySize: size,
            source,
          });
        }
        return result;
      } catch (err) {
        if (err instanceof ConflictError && err.code === 'RESERVATION_CONFLICT' && syncFloorTable) {
          try {
            return await this.repo.createReservationTx({
              reservation,
              lockPk,
              idempotencyKey: cleanIdempKey,
              requestHash,
              floorTableSync: null,
            });
          } catch (retryErr) {
            err = retryErr;
          }
        }

        if (
          !tableId &&
          err instanceof ConflictError &&
          err.code === 'RESERVATION_CONFLICT' &&
          attempt + 1 < maxAttempts
        ) {
          await new Promise((r) => setTimeout(r, 5 + Math.floor(Math.random() * 15)));
          continue;
        }

        if (err instanceof ConflictError) {
          this.metrics?.recordConflict('bookReservation', {
            slotKey,
            tableId: chosenTable.tableId,
            code: err.code,
          });
        }
        throw err;
      }
    }
  }

  async cancelReservation(reservationId) {
    await this.ensureInitialized();
    const reservation = await this.repo.getReservation(reservationId);
    if (!reservation) {
      throw new NotFoundError(`Reservation ${reservationId} not found`);
    }

    if (reservation.status === 'cancelled') {
      // Idempotent cancel semantics
      return { replayed: true, reservation };
    }
    if (!['confirmed', 'seated'].includes(reservation.status)) {
      throw new ConflictError(
        'CANNOT_CANCEL',
        `Reservation in status '${reservation.status}' cannot be cancelled`,
      );
    }

    const table = await this.repo.getTable(reservation.tableId);
    const releaseFloorTable =
      table && table.currentReservationId === reservation.reservationId
        ? {
            tableId: table.tableId,
            version: table.version,
            currentStatus: table.status,
          }
        : null;

    try {
      const updated = await this.repo.cancelReservationTx({
        reservation,
        lockPk: makeLockPk(reservation.date, reservation.timeslot, reservation.tableId),
        releaseFloorTable,
      });

      this.metrics?.log('INFO', 'reservations', 'Cancelled reservation', {
        reservationId: updated.reservationId,
        tableId: updated.tableId,
        slotKey: updated.slotKey,
      });
      return { replayed: false, reservation: updated };
    } catch (err) {
      if (err instanceof ConflictError) {
        this.metrics?.recordConflict('cancelReservation', { reservationId });
      }
      throw err;
    }
  }

  async transitionTable({ tableId, nextStatus, partySize = 0, guestName = '', reservationId = '' }) {
    await this.ensureInitialized();
    if (!TABLE_STATUSES.includes(nextStatus)) {
      throw new ValidationError(`Invalid table status '${nextStatus}'`);
    }

    const table = await this.repo.getTable(tableId);
    if (!table) {
      throw new NotFoundError(`Table ${tableId} not found`);
    }

    const allowedNext = VALID_TABLE_TRANSITIONS[table.status] || [];
    if (table.status !== nextStatus && !allowedNext.includes(nextStatus)) {
      throw new ConflictError(
        'INVALID_TABLE_TRANSITION',
        `Cannot transition table ${tableId} from '${table.status}' to '${nextStatus}'`,
      );
    }

    const size = Number(partySize || 0);
    if ((nextStatus === 'occupied' || nextStatus === 'reserved') && size > table.capacity) {
      throw new ValidationError(
        `Party size (${size}) exceeds table ${tableId} capacity (${table.capacity})`,
      );
    }

    const updates =
      nextStatus === 'available' || nextStatus === 'pending_cleanup'
        ? {
            status: nextStatus,
            currentGuests: 0,
            currentPartyName: '',
            currentReservationId: '',
          }
        : {
            status: nextStatus,
            currentGuests: size > 0 ? size : table.currentGuests || 1,
            currentPartyName: guestName || table.currentPartyName || 'Walk-in Guest',
            currentReservationId: reservationId || table.currentReservationId || '',
          };

    const updatedTable = await this.repo.updateTable({
      tableId,
      expectedVersion: table.version,
      allowedStatuses: [table.status],
      updates,
    });

    if (nextStatus === 'occupied' && (reservationId || table.currentReservationId)) {
      const targetResId = reservationId || table.currentReservationId;
      const resItem = await this.repo.getReservation(targetResId);
      if (resItem && resItem.status === 'confirmed') {
        await this.repo
          .updateReservationStatus({
            reservationId: targetResId,
            expectedVersion: resItem.version,
            allowedStatuses: ['confirmed'],
            nextStatus: 'seated',
          })
          .catch(() => {});
      }
    } else if (
      (nextStatus === 'pending_cleanup' || nextStatus === 'available') &&
      table.currentReservationId
    ) {
      const resItem = await this.repo.getReservation(table.currentReservationId);
      if (resItem && ['confirmed', 'seated'].includes(resItem.status)) {
        await this.repo
          .updateReservationStatus({
            reservationId: resItem.reservationId,
            expectedVersion: resItem.version,
            allowedStatuses: ['confirmed', 'seated'],
            nextStatus: 'completed',
          })
          .catch(() => {});
      }
    }

    this.metrics?.log('INFO', 'floor', `Table ${tableId} transitioned to ${nextStatus}`, {
      tableId,
      from: table.status,
      to: nextStatus,
    });

    return updatedTable;
  }

  async seatReservation(reservationId) {
    await this.ensureInitialized();
    const reservation = await this.repo.getReservation(reservationId);
    if (!reservation) {
      throw new NotFoundError(`Reservation ${reservationId} not found`);
    }
    if (reservation.status !== 'confirmed') {
      throw new ConflictError(
        'CANNOT_SEAT',
        `Reservation ${reservationId} is '${reservation.status}', expected 'confirmed'`,
      );
    }

    const table = await this.repo.getTable(reservation.tableId);
    if (!table) {
      throw new NotFoundError(`Table ${reservation.tableId} not found`);
    }
    if (!['available', 'reserved'].includes(table.status)) {
      throw new ConflictError(
        'TABLE_BUSY',
        `Table ${table.tableId} is currently '${table.status}'`,
      );
    }

    const updatedTable = await this.repo.updateTable({
      tableId: table.tableId,
      expectedVersion: table.version,
      allowedStatuses: ['available', 'reserved'],
      updates: {
        status: 'occupied',
        currentGuests: reservation.partySize,
        currentPartyName: reservation.guestName,
        currentReservationId: reservation.reservationId,
      },
    });

    const updatedReservation = await this.repo.updateReservationStatus({
      reservationId: reservation.reservationId,
      expectedVersion: reservation.version,
      allowedStatuses: ['confirmed'],
      nextStatus: 'seated',
    });

    return { table: updatedTable, reservation: updatedReservation };
  }

  async getSaturationMetrics() {
    const cfg = await this.ensureInitialized();
    const tables = await this.repo.listTables();
    const activeGuests = tables
      .filter((t) => t.status === 'occupied' || t.status === 'reserved')
      .reduce((acc, t) => acc + (t.currentGuests || 0), 0);
    const activeTables = tables.filter((t) => t.status !== 'available').length;

    return {
      seatCapacitySaturationPct:
        cfg.totalCapacity > 0
          ? Math.round((activeGuests / cfg.totalCapacity) * 10000) / 100
          : 0,
      tableOccupancySaturationPct:
        tables.length > 0 ? Math.round((activeTables / tables.length) * 10000) / 100 : 0,
      activeGuests,
      totalCapacity: cfg.totalCapacity,
      activeTables,
      totalTables: tables.length,
    };
  }
}

export function makeSlotKey(date, timeslot) {
  return `${date}#${timeslot}`;
}

export function makeLockPk(date, timeslot, tableId) {
  return `LOCK#${date}#${timeslot}#${tableId}`;
}

export function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function validateDate(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new ValidationError('date must be formatted as YYYY-MM-DD');
  }
  return dateStr;
}

function hashRequest(payload) {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}
