import express from 'express';
import { findBestFitTable, makeSlotKey, todayIsoDate } from '../services/floorService.js';

export function createRestaurantRouter({ floorService, authService }) {
  const router = express.Router();

  // View 1: Secured for host, manager, or ops roles
  router.use(authService.requireRole(['host', 'manager', 'ops']));

  router.get('/floor', async (req, res, next) => {
    try {
      const date = req.query.date ? String(req.query.date) : undefined;
      const snapshot = await floorService.getFloorSnapshot({ date });
      res.json(snapshot);
    } catch (err) {
      next(err);
    }
  });

  router.get('/pack-advisor', async (req, res, next) => {
    try {
      const date = req.query.date ? String(req.query.date) : todayIsoDate();
      const timeslot = req.query.timeslot ? String(req.query.timeslot) : '';
      const partySize = Number(req.query.partySize || 2);

      const tables = await floorService.repo.listTables();
      let blocked = new Set();
      if (timeslot) {
        const slotRes = await floorService.repo.listReservationsBySlot(makeSlotKey(date, timeslot));
        blocked = new Set(
          slotRes
            .filter((r) => ['confirmed', 'seated'].includes(r.status))
            .map((r) => r.tableId),
        );
      } else {
        blocked = new Set(tables.filter((t) => t.status !== 'available').map((t) => t.tableId));
      }

      const best = findBestFitTable(tables, partySize, blocked);
      res.json({
        partySize,
        date,
        timeslot: timeslot || 'live-floor',
        recommendation: best,
      });
    } catch (err) {
      next(err);
    }
  });

  router.put(
    '/config',
    authService.requireRole(['manager', 'ops']),
    async (req, res, next) => {
      try {
        const { totalCapacity, tableCount, timeslots } = req.body || {};
        const updated = await floorService.reconfigureRestaurant({
          totalCapacity,
          tableCount,
          timeslots,
        });
        res.json(updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post('/tables/:tableId/transition', async (req, res, next) => {
    try {
      const { nextStatus, partySize, guestName, reservationId } = req.body || {};
      const table = await floorService.transitionTable({
        tableId: req.params.tableId,
        nextStatus,
        partySize,
        guestName,
        reservationId,
      });
      res.json({ table });
    } catch (err) {
      next(err);
    }
  });

  router.post('/reservations', async (req, res, next) => {
    try {
      const body = req.body || {};
      const idempotencyKey =
        req.headers['idempotency-key'] || body.idempotencyKey || '';
      const result = await floorService.bookReservation({
        date: body.date,
        timeslot: body.timeslot,
        partySize: body.partySize,
        guestName: body.guestName,
        guestContact: body.guestContact,
        tableId: body.tableId,
        source: 'manager',
        idempotencyKey: String(idempotencyKey),
      });
      res.status(result.replayed ? 200 : 201).json({
        idempotentReplay: result.replayed,
        reservation: result.reservation,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/reservations/:reservationId/seat', async (req, res, next) => {
    try {
      const seated = await floorService.seatReservation(req.params.reservationId);
      res.json(seated);
    } catch (err) {
      next(err);
    }
  });

  router.post('/reservations/:reservationId/cancel', async (req, res, next) => {
    try {
      const result = await floorService.cancelReservation(req.params.reservationId);
      res.json({
        idempotentReplay: result.replayed,
        reservation: result.reservation,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
