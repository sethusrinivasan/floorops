import {
  BatchWriteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  paginateScan,
} from '@aws-sdk/lib-dynamodb';

export class ConflictError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ConflictError';
    this.code = code;
    this.statusCode = 409;
    this.details = details;
  }
}

export class ValidationError extends Error {
  constructor(message, code = 'VALIDATION_ERROR') {
    super(message);
    this.name = 'ValidationError';
    this.code = code;
    this.statusCode = 400;
  }
}

export class NotFoundError extends Error {
  constructor(message, code = 'NOT_FOUND') {
    super(message);
    this.name = 'NotFoundError';
    this.code = code;
    this.statusCode = 404;
  }
}

/**
 * DynamoDB persistence repository using conditional writes and TransactWriteCommand
 * for concurrency safety and idempotency.
 */
export class DynamoRepository {
  constructor(docClient, config) {
    this.doc = docClient;
    this.tablesTable = config.tablesTable;
    this.reservationsTable = config.reservationsTable;
    this.stateTable = config.stateTable;
  }

  async getConfig() {
    const { Item } = await this.doc.send(
      new GetCommand({
        TableName: this.stateTable,
        Key: { pk: 'CONFIG#RESTAURANT' },
        ConsistentRead: true,
      }),
    );
    return Item || null;
  }

  async putConfigIfAbsent(configItem) {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.stateTable,
          Item: { pk: 'CONFIG#RESTAURANT', ...configItem },
          ConditionExpression: 'attribute_not_exists(pk)',
        }),
      );
      return true;
    } catch (err) {
      if (isConditionalFailure(err)) {
        return false;
      }
      throw err;
    }
  }

  async updateConfig({ expectedVersion, updates }) {
    try {
      const { Attributes } = await this.doc.send(
        new UpdateCommand({
          TableName: this.stateTable,
          Key: { pk: 'CONFIG#RESTAURANT' },
          UpdateExpression:
            'SET totalCapacity = :cap, tableCount = :cnt, timeslots = :slots, updatedAt = :now, version = :nextVer',
          ConditionExpression: '#ver = :expectedVer',
          ExpressionAttributeNames: { '#ver': 'version' },
          ExpressionAttributeValues: {
            ':cap': updates.totalCapacity,
            ':cnt': updates.tableCount,
            ':slots': updates.timeslots,
            ':now': updates.updatedAt,
            ':nextVer': expectedVersion + 1,
            ':expectedVer': expectedVersion,
          },
          ReturnValues: 'ALL_NEW',
        }),
      );
      return Attributes;
    } catch (err) {
      if (isConditionalFailure(err)) {
        throw new ConflictError('CONFIG_CONFLICT', 'Configuration was modified concurrently');
      }
      throw err;
    }
  }

  async listTables() {
    const items = [];
    for await (const page of paginateScan(
      { client: this.doc },
      { TableName: this.tablesTable, ConsistentRead: true },
    )) {
      if (page.Items) items.push(...page.Items);
    }
    return items.sort((a, b) => a.tableId.localeCompare(b.tableId));
  }

  async getTable(tableId) {
    const { Item } = await this.doc.send(
      new GetCommand({
        TableName: this.tablesTable,
        Key: { tableId },
        ConsistentRead: true,
      }),
    );
    return Item || null;
  }

  async batchPutTables(tables) {
    for (let i = 0; i < tables.length; i += 25) {
      const chunk = tables.slice(i, i + 25);
      await this.doc.send(
        new BatchWriteCommand({
          RequestItems: {
            [this.tablesTable]: chunk.map((item) => ({ PutRequest: { Item: item } })),
          },
        }),
      );
    }
  }

  async batchDeleteTables(tableIds) {
    for (let i = 0; i < tableIds.length; i += 25) {
      const chunk = tableIds.slice(i, i + 25);
      await this.doc.send(
        new BatchWriteCommand({
          RequestItems: {
            [this.tablesTable]: chunk.map((tableId) => ({ DeleteRequest: { Key: { tableId } } })),
          },
        }),
      );
    }
  }

  async updateTable({ tableId, expectedVersion, allowedStatuses, updates }) {
    const exprNames = { '#ver': 'version', '#st': 'status' };
    const exprValues = {
      ':expectedVer': expectedVersion,
      ':nextVer': expectedVersion + 1,
      ':now': new Date().toISOString(),
    };
    const sets = ['version = :nextVer', 'updatedAt = :now'];

    for (const [k, v] of Object.entries(updates)) {
      const attrName = `#f_${k}`;
      const attrVal = `:v_${k}`;
      exprNames[attrName] = k;
      exprValues[attrVal] = v;
      sets.push(`${attrName} = ${attrVal}`);
    }

    let cond = 'attribute_exists(tableId) AND #ver = :expectedVer';
    if (allowedStatuses && allowedStatuses.length > 0) {
      const statusPlaceholders = allowedStatuses.map((s, idx) => {
        const key = `:allowed_${idx}`;
        exprValues[key] = s;
        return key;
      });
      cond += ` AND #st IN (${statusPlaceholders.join(', ')})`;
    }

    try {
      const { Attributes } = await this.doc.send(
        new UpdateCommand({
          TableName: this.tablesTable,
          Key: { tableId },
          UpdateExpression: `SET ${sets.join(', ')}`,
          ConditionExpression: cond,
          ExpressionAttributeNames: exprNames,
          ExpressionAttributeValues: exprValues,
          ReturnValues: 'ALL_NEW',
        }),
      );
      return Attributes;
    } catch (err) {
      if (isConditionalFailure(err)) {
        throw new ConflictError(
          'TABLE_CONFLICT',
          `Table ${tableId} changed concurrently or invalid status transition`,
        );
      }
      throw err;
    }
  }

  async getIdempotencyRecord(idempotencyKey) {
    const pk = `IDEMP#${idempotencyKey}`;
    const { Item } = await this.doc.send(
      new GetCommand({
        TableName: this.stateTable,
        Key: { pk },
        ConsistentRead: true,
      }),
    );
    return Item || null;
  }

  async createReservationTx({
    reservation,
    lockPk,
    idempotencyKey,
    requestHash,
    floorTableSync,
  }) {
    const nowEpoch = Math.floor(Date.now() / 1000);
    const idempTtl = nowEpoch + 7 * 24 * 60 * 60;

    const transactItems = [
      {
        Put: {
          TableName: this.reservationsTable,
          Item: reservation,
          ConditionExpression: 'attribute_not_exists(reservationId)',
        },
      },
      {
        Put: {
          TableName: this.stateTable,
          Item: {
            pk: lockPk,
            status: 'locked',
            reservationId: reservation.reservationId,
            tableId: reservation.tableId,
            slotKey: reservation.slotKey,
            updatedAt: reservation.createdAt,
          },
          ConditionExpression: 'attribute_not_exists(pk) OR #st = :released',
          ExpressionAttributeNames: { '#st': 'status' },
          ExpressionAttributeValues: { ':released': 'released' },
        },
      },
    ];

    let idempIndex = -1;
    if (idempotencyKey) {
      idempIndex = transactItems.length;
      transactItems.push({
        Put: {
          TableName: this.stateTable,
          Item: {
            pk: `IDEMP#${idempotencyKey}`,
            requestHash,
            reservationId: reservation.reservationId,
            response: reservation,
            createdAt: reservation.createdAt,
            ttl: idempTtl,
          },
          ConditionExpression: 'attribute_not_exists(pk)',
        },
      });
    }

    if (floorTableSync) {
      transactItems.push({
        Update: {
          TableName: this.tablesTable,
          Key: { tableId: floorTableSync.tableId },
          UpdateExpression:
            'SET #st = :reserved, currentGuests = :guests, currentPartyName = :party, currentReservationId = :resId, version = :nextVer, updatedAt = :now',
          ConditionExpression: '#ver = :expectedVer AND #st = :available',
          ExpressionAttributeNames: { '#st': 'status', '#ver': 'version' },
          ExpressionAttributeValues: {
            ':reserved': 'reserved',
            ':available': 'available',
            ':guests': reservation.partySize,
            ':party': reservation.guestName,
            ':resId': reservation.reservationId,
            ':expectedVer': floorTableSync.expectedVersion,
            ':nextVer': floorTableSync.expectedVersion + 1,
            ':now': reservation.createdAt,
          },
        },
      });
    }

    try {
      await this.doc.send(new TransactWriteCommand({ TransactItems: transactItems }));
      return { replayed: false, reservation };
    } catch (err) {
      if (err?.name === 'TransactionCanceledException') {
        const reasons = err.CancellationReasons || [];
        if (idempIndex >= 0 && reasons[idempIndex]?.Code === 'ConditionalCheckFailed') {
          const existing = await this.getIdempotencyRecord(idempotencyKey);
          if (existing) {
            if (existing.requestHash !== requestHash) {
              throw new ConflictError(
                'IDEMPOTENCY_MISMATCH',
                'Idempotency-Key already used with a different reservation request',
              );
            }
            return { replayed: true, reservation: existing.response };
          }
        }
        throw new ConflictError(
          'RESERVATION_CONFLICT',
          'Table or timeslot was claimed concurrently',
          { reasons: reasons.map((r) => r.Code) },
        );
      }
      throw err;
    }
  }

  async cancelReservationTx({ reservation, lockPk, releaseFloorTable }) {
    const now = new Date().toISOString();
    const lockTtl = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;
    const transactItems = [
      {
        Update: {
          TableName: this.reservationsTable,
          Key: { reservationId: reservation.reservationId },
          UpdateExpression: 'SET #st = :cancelled, updatedAt = :now, version = :nextVer',
          ConditionExpression: '#ver = :expectedVer AND (#st = :confirmed OR #st = :seated)',
          ExpressionAttributeNames: { '#st': 'status', '#ver': 'version' },
          ExpressionAttributeValues: {
            ':cancelled': 'cancelled',
            ':confirmed': 'confirmed',
            ':seated': 'seated',
            ':expectedVer': reservation.version,
            ':nextVer': reservation.version + 1,
            ':now': now,
          },
        },
      },
      {
        Update: {
          TableName: this.stateTable,
          Key: { pk: lockPk },
          UpdateExpression: 'SET #st = :released, updatedAt = :now, #ttl = :ttl',
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeNames: { '#st': 'status', '#ttl': 'ttl' },
          ExpressionAttributeValues: {
            ':released': 'released',
            ':now': now,
            ':ttl': lockTtl,
          },
        },
      },
    ];

    if (releaseFloorTable) {
      const nextStatus = releaseFloorTable.currentStatus === 'occupied' ? 'pending_cleanup' : 'available';
      transactItems.push({
        Update: {
          TableName: this.tablesTable,
          Key: { tableId: releaseFloorTable.tableId },
          UpdateExpression:
            'SET #st = :nextSt, currentGuests = :zero, currentPartyName = :empty, currentReservationId = :empty, version = :nextVer, updatedAt = :now',
          ConditionExpression: '#ver = :expectedVer AND currentReservationId = :resId',
          ExpressionAttributeNames: { '#st': 'status', '#ver': 'version' },
          ExpressionAttributeValues: {
            ':nextSt': nextStatus,
            ':zero': 0,
            ':empty': '',
            ':expectedVer': releaseFloorTable.version,
            ':nextVer': releaseFloorTable.version + 1,
            ':resId': reservation.reservationId,
            ':now': now,
          },
        },
      });
    }

    try {
      await this.doc.send(new TransactWriteCommand({ TransactItems: transactItems }));
      return { ...reservation, status: 'cancelled', updatedAt: now, version: reservation.version + 1 };
    } catch (err) {
      if (err?.name === 'TransactionCanceledException') {
        throw new ConflictError(
          'CANCEL_CONFLICT',
          'Reservation state changed concurrently; retry cancellation',
        );
      }
      throw err;
    }
  }

  async getReservation(reservationId) {
    const { Item } = await this.doc.send(
      new GetCommand({
        TableName: this.reservationsTable,
        Key: { reservationId },
        ConsistentRead: true,
      }),
    );
    return Item || null;
  }

  async updateReservationStatus({ reservationId, expectedVersion, allowedStatuses, nextStatus }) {
    const now = new Date().toISOString();
    const exprValues = {
      ':nextSt': nextStatus,
      ':expectedVer': expectedVersion,
      ':nextVer': expectedVersion + 1,
      ':now': now,
    };
    const placeholders = allowedStatuses.map((s, idx) => {
      const key = `:st_${idx}`;
      exprValues[key] = s;
      return key;
    });
    try {
      const { Attributes } = await this.doc.send(
        new UpdateCommand({
          TableName: this.reservationsTable,
          Key: { reservationId },
          UpdateExpression: 'SET #st = :nextSt, updatedAt = :now, version = :nextVer',
          ConditionExpression: `#ver = :expectedVer AND #st IN (${placeholders.join(', ')})`,
          ExpressionAttributeNames: { '#st': 'status', '#ver': 'version' },
          ExpressionAttributeValues: exprValues,
          ReturnValues: 'ALL_NEW',
        }),
      );
      return Attributes;
    } catch (err) {
      if (isConditionalFailure(err)) {
        throw new ConflictError('RESERVATION_CONFLICT', 'Reservation updated concurrently');
      }
      throw err;
    }
  }

  async listReservationsBySlot(slotKey) {
    const { Items } = await this.doc.send(
      new QueryCommand({
        TableName: this.reservationsTable,
        IndexName: 'slot-index',
        KeyConditionExpression: 'slotKey = :slotKey',
        ExpressionAttributeValues: { ':slotKey': slotKey },
      }),
    );
    return (Items || []).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async listAllReservations() {
    const items = [];
    for await (const page of paginateScan(
      { client: this.doc },
      { TableName: this.reservationsTable },
    )) {
      if (page.Items) items.push(...page.Items);
    }
    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}

/**
 * In-memory atomic repository matching DynamoRepository semantics.
 * Used in unit, concurrency, and formal verification tests when DynamoDB is absent.
 */
export class MemoryRepository {
  constructor() {
    this.config = null;
    this.tables = new Map();
    this.reservations = new Map();
    this.locks = new Map();
    this.idempotency = new Map();
  }

  async getConfig() {
    return this.config ? structuredClone(this.config) : null;
  }

  async putConfigIfAbsent(configItem) {
    if (this.config) return false;
    this.config = structuredClone({ pk: 'CONFIG#RESTAURANT', ...configItem });
    return true;
  }

  async updateConfig({ expectedVersion, updates }) {
    if (!this.config || this.config.version !== expectedVersion) {
      throw new ConflictError('CONFIG_CONFLICT', 'Configuration was modified concurrently');
    }
    this.config = {
      ...this.config,
      ...updates,
      version: expectedVersion + 1,
    };
    return structuredClone(this.config);
  }

  async listTables() {
    return Array.from(this.tables.values())
      .map((t) => structuredClone(t))
      .sort((a, b) => a.tableId.localeCompare(b.tableId));
  }

  async getTable(tableId) {
    const t = this.tables.get(tableId);
    return t ? structuredClone(t) : null;
  }

  async batchPutTables(tables) {
    for (const t of tables) {
      this.tables.set(t.tableId, structuredClone(t));
    }
  }

  async batchDeleteTables(tableIds) {
    for (const id of tableIds) {
      this.tables.delete(id);
    }
  }

  async updateTable({ tableId, expectedVersion, allowedStatuses, updates }) {
    const existing = this.tables.get(tableId);
    if (!existing || existing.version !== expectedVersion) {
      throw new ConflictError('TABLE_CONFLICT', `Table ${tableId} changed concurrently`);
    }
    if (allowedStatuses && !allowedStatuses.includes(existing.status)) {
      throw new ConflictError('TABLE_CONFLICT', `Invalid status transition from ${existing.status}`);
    }
    const next = {
      ...existing,
      ...updates,
      version: existing.version + 1,
      updatedAt: new Date().toISOString(),
    };
    this.tables.set(tableId, next);
    return structuredClone(next);
  }

  async getIdempotencyRecord(idempotencyKey) {
    const rec = this.idempotency.get(idempotencyKey);
    return rec ? structuredClone(rec) : null;
  }

  async createReservationTx({
    reservation,
    lockPk,
    idempotencyKey,
    requestHash,
    floorTableSync,
  }) {
    if (idempotencyKey && this.idempotency.has(idempotencyKey)) {
      const existing = this.idempotency.get(idempotencyKey);
      if (existing.requestHash !== requestHash) {
        throw new ConflictError(
          'IDEMPOTENCY_MISMATCH',
          'Idempotency-Key already used with a different reservation request',
        );
      }
      return { replayed: true, reservation: structuredClone(existing.response) };
    }

    if (this.reservations.has(reservation.reservationId)) {
      throw new ConflictError('RESERVATION_CONFLICT', 'Reservation already exists');
    }

    const existingLock = this.locks.get(lockPk);
    if (existingLock && existingLock.status !== 'released') {
      throw new ConflictError('RESERVATION_CONFLICT', 'Table or timeslot was claimed concurrently');
    }

    if (floorTableSync) {
      const tbl = this.tables.get(floorTableSync.tableId);
      if (!tbl || tbl.version !== floorTableSync.expectedVersion || tbl.status !== 'available') {
        throw new ConflictError('RESERVATION_CONFLICT', 'Floor table state changed concurrently');
      }
    }

    // Commit atomically (single-threaded JS event loop makes this synchronous block atomic)
    this.reservations.set(reservation.reservationId, structuredClone(reservation));
    this.locks.set(lockPk, {
      pk: lockPk,
      status: 'locked',
      reservationId: reservation.reservationId,
      tableId: reservation.tableId,
      slotKey: reservation.slotKey,
      updatedAt: reservation.createdAt,
    });
    if (idempotencyKey) {
      this.idempotency.set(idempotencyKey, {
        pk: `IDEMP#${idempotencyKey}`,
        requestHash,
        reservationId: reservation.reservationId,
        response: structuredClone(reservation),
        createdAt: reservation.createdAt,
      });
    }
    if (floorTableSync) {
      const tbl = this.tables.get(floorTableSync.tableId);
      this.tables.set(floorTableSync.tableId, {
        ...tbl,
        status: 'reserved',
        currentGuests: reservation.partySize,
        currentPartyName: reservation.guestName,
        currentReservationId: reservation.reservationId,
        version: tbl.version + 1,
        updatedAt: reservation.createdAt,
      });
    }

    return { replayed: false, reservation: structuredClone(reservation) };
  }

  async cancelReservationTx({ reservation, lockPk, releaseFloorTable }) {
    const cur = this.reservations.get(reservation.reservationId);
    if (!cur || cur.version !== reservation.version || !['confirmed', 'seated'].includes(cur.status)) {
      throw new ConflictError('CANCEL_CONFLICT', 'Reservation state changed concurrently');
    }
    const now = new Date().toISOString();
    if (releaseFloorTable) {
      const tbl = this.tables.get(releaseFloorTable.tableId);
      if (
        !tbl ||
        tbl.version !== releaseFloorTable.version ||
        tbl.currentReservationId !== reservation.reservationId
      ) {
        throw new ConflictError('CANCEL_CONFLICT', 'Floor table changed concurrently');
      }
      const nextStatus = releaseFloorTable.currentStatus === 'occupied' ? 'pending_cleanup' : 'available';
      this.tables.set(tbl.tableId, {
        ...tbl,
        status: nextStatus,
        currentGuests: 0,
        currentPartyName: '',
        currentReservationId: '',
        version: tbl.version + 1,
        updatedAt: now,
      });
    }

    const updated = {
      ...cur,
      status: 'cancelled',
      updatedAt: now,
      version: cur.version + 1,
    };
    this.reservations.set(cur.reservationId, updated);
    const lock = this.locks.get(lockPk);
    if (lock) {
      this.locks.set(lockPk, { ...lock, status: 'released', updatedAt: now });
    }
    return structuredClone(updated);
  }

  async getReservation(reservationId) {
    const r = this.reservations.get(reservationId);
    return r ? structuredClone(r) : null;
  }

  async updateReservationStatus({ reservationId, expectedVersion, allowedStatuses, nextStatus }) {
    const cur = this.reservations.get(reservationId);
    if (!cur || cur.version !== expectedVersion || !allowedStatuses.includes(cur.status)) {
      throw new ConflictError('RESERVATION_CONFLICT', 'Reservation updated concurrently');
    }
    const updated = {
      ...cur,
      status: nextStatus,
      updatedAt: new Date().toISOString(),
      version: cur.version + 1,
    };
    this.reservations.set(reservationId, updated);
    return structuredClone(updated);
  }

  async listReservationsBySlot(slotKey) {
    return Array.from(this.reservations.values())
      .filter((r) => r.slotKey === slotKey)
      .map((r) => structuredClone(r))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async listAllReservations() {
    return Array.from(this.reservations.values())
      .map((r) => structuredClone(r))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}

function isConditionalFailure(err) {
  return (
    err?.name === 'ConditionalCheckFailedException' ||
    err?.name === 'TransactionCanceledException'
  );
}
