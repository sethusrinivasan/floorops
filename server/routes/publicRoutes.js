import express from 'express';

export function createPublicRouter({ floorService }) {
  const router = express.Router();

  // Published availability & timeslots endpoint for public guests and external vendors/services
  router.get('/availability', async (req, res, next) => {
    try {
      const date = req.query.date ? String(req.query.date) : undefined;
      const partySize = req.query.partySize ? Number(req.query.partySize) : 2;
      const data = await floorService.getPublicAvailability({ date, partySize });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  // Public / vendor reservation creation with idempotency support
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
        source: body.source === 'vendor' ? 'vendor' : body.source === 'cli' ? 'cli' : 'public',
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

  // Public reservation lookup
  router.get('/reservations/:reservationId', async (req, res, next) => {
    try {
      const reservation = await floorService.repo.getReservation(req.params.reservationId);
      if (!reservation) {
        return res.status(404).json({ error: 'Reservation not found', code: 'NOT_FOUND' });
      }
      res.json({ reservation });
    } catch (err) {
      next(err);
    }
  });

  // Public / vendor cancellation to free up table & timeslot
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
