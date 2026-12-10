import React, { useEffect, useState } from 'react';
import { api } from '../api/client.js';

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function makeIdempotencyKey() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `web_${crypto.randomUUID()}`;
  }
  return `web_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * View 2: Public Reservation View.
 * Shows live available capacity, available tables, and published timeslots.
 * Allows guests or external partner integrations to book and free up reservations.
 */
export function ReservationView() {
  const [date, setDate] = useState(todayIso());
  const [partySize, setPartySize] = useState(4);
  const [availability, setAvailability] = useState(null);
  const [selectedSlot, setSelectedSlot] = useState('');
  const [guestName, setGuestName] = useState('');
  const [guestContact, setGuestContact] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(makeIdempotencyKey());
  const [cancelInput, setCancelInput] = useState('');
  const [recentBookings, setRecentBookings] = useState([]);
  const [notice, setNotice] = useState(null);
  const [loading, setLoading] = useState(false);

  async function refreshAvailability(targetDate = date, targetSize = partySize) {
    setLoading(true);
    try {
      const data = await api.getAvailability(targetDate, targetSize);
      setAvailability(data);
      const firstBookable = data.timeslots.find((s) => s.bookable);
      setSelectedSlot((prev) => {
        if (prev && data.timeslots.some((s) => s.timeslot === prev && s.bookable)) {
          return prev;
        }
        return firstBookable ? firstBookable.timeslot : '';
      });
    } catch (err) {
      setNotice({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refreshAvailability(date, partySize);
  }, [date, partySize]);

  async function handleBook(e) {
    e.preventDefault();
    if (!selectedSlot) {
      setNotice({ type: 'error', text: 'Please select an available timeslot.' });
      return;
    }
    setNotice(null);
    try {
      const res = await api.bookPublicReservation(
        {
          date,
          timeslot: selectedSlot,
          partySize: Number(partySize),
          guestName,
          guestContact,
          source: 'public',
        },
        idempotencyKey,
      );

      setRecentBookings((prev) => {
        const filtered = prev.filter((b) => b.reservationId !== res.reservation.reservationId);
        return [res.reservation, ...filtered];
      });
      setCancelInput(res.reservation.reservationId);
      setNotice({
        type: 'success',
        text: res.idempotentReplay
          ? `Idempotent replay served: ${res.reservation.reservationId} on ${res.reservation.tableId}`
          : `Confirmed ${res.reservation.reservationId} at Table ${res.reservation.tableId} (${res.reservation.date} ${res.reservation.timeslot}).`,
      });
      setGuestName('');
      setGuestContact('');
      setIdempotencyKey(makeIdempotencyKey());
      await refreshAvailability();
    } catch (err) {
      setNotice({ type: 'error', text: err.message });
    }
  }

  async function handleCancel(reservationId) {
    const id = String(reservationId || '').trim();
    if (!id) return;
    setNotice(null);
    try {
      const res = await api.cancelPublicReservation(id);
      setRecentBookings((prev) =>
        prev.map((b) => (b.reservationId === id ? res.reservation : b)),
      );
      setNotice({
        type: 'info',
        text: `Reservation ${res.reservation.reservationId} cancelled. Table ${res.reservation.tableId} is freed for ${res.reservation.timeslot}.`,
      });
      await refreshAvailability();
    } catch (err) {
      setNotice({ type: 'error', text: err.message });
    }
  }

  const activeSlotObj = availability?.timeslots?.find((s) => s.timeslot === selectedSlot);

  return (
    <div className="container">
      {notice && <div className={`banner banner-${notice.type}`}>{notice.text}</div>}

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Restaurant Capacity (N)</div>
          <div className="kpi-value">{availability ? availability.totalCapacity : '--'}</div>
          <div className="kpi-meta">Total configured seats</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Total Tables (M)</div>
          <div className="kpi-value">{availability ? availability.totalTables : '--'}</div>
          <div className="kpi-meta">Live floor tables</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Floor Available Tables</div>
          <div className="kpi-value">
            {availability ? availability.floorAvailableTablesCount : '--'}
          </div>
          <div className="kpi-meta">Ready for walk-ins now</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Selected Slot Open Seats</div>
          <div className="kpi-value">
            {activeSlotObj ? activeSlotObj.availableCapacitySeats : '--'}
          </div>
          <div className="kpi-meta">
            {activeSlotObj
              ? `${activeSlotObj.availableTablesCount} tables open at ${activeSlotObj.timeslot}`
              : 'Pick a timeslot below'}
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Published Timeslots &amp; Capacity</h2>
              <p className="card-subtitle">
                Live availability published for guests and external booking partners.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => refreshAvailability()}
              disabled={loading}
            >
              {loading ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>

          <div className="form-row">
            <div className="field">
              <label htmlFor="pub-date">Date</label>
              <input
                id="pub-date"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="pub-party">Party Size</label>
              <input
                id="pub-party"
                type="number"
                min={1}
                max={40}
                value={partySize}
                onChange={(e) => setPartySize(Math.max(1, Number(e.target.value || 1)))}
              />
            </div>
          </div>

          <div className="timeslot-grid">
            {(availability?.timeslots || []).map((slot) => (
              <button
                key={slot.timeslot}
                type="button"
                disabled={!slot.bookable}
                onClick={() => setSelectedSlot(slot.timeslot)}
                className={`timeslot-card ${selectedSlot === slot.timeslot ? 'selected' : ''} ${
                  !slot.bookable ? 'full' : ''
                }`}
              >
                <div className="timeslot-time">{slot.timeslot}</div>
                <div className="timeslot-info">
                  {slot.availableTablesCount}/{slot.totalTables} tables free
                </div>
                <div className="timeslot-info">
                  {slot.availableCapacitySeats} seats left
                  {slot.recommendedTableId ? ` | Best fit: ${slot.recommendedTableId}` : ' | Full'}
                </div>
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Reserve a Table</h2>
                <p className="card-subtitle">
                  Best-fit table packing with atomic concurrency &amp; idempotent retries.
                </p>
              </div>
            </div>

            <form onSubmit={handleBook}>
              <div className="form-row">
                <div className="field">
                  <label htmlFor="guest-name">Guest Name</label>
                  <input
                    id="guest-name"
                    type="text"
                    required
                    placeholder="Jane Doe"
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="guest-contact">Contact (Email or Phone)</label>
                  <input
                    id="guest-contact"
                    type="text"
                    placeholder="jane@example.com"
                    value={guestContact}
                    onChange={(e) => setGuestContact(e.target.value)}
                  />
                </div>
              </div>

              <div className="field" style={{ marginBottom: 12 }}>
                <label htmlFor="idemp-key">Idempotency Key (auto-generated per booking)</label>
                <input
                  id="idemp-key"
                  type="text"
                  value={idempotencyKey}
                  onChange={(e) => setIdempotencyKey(e.target.value)}
                />
              </div>

              <button
                type="submit"
                className="btn btn-primary"
                disabled={!selectedSlot}
                style={{ width: '100%' }}
              >
                {selectedSlot
                  ? `Book ${selectedSlot} for ${partySize} guest(s)`
                  : 'No bookable slot selected'}
              </button>
            </form>
          </div>

          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Free Up / Cancel Reservation</h2>
                <p className="card-subtitle">Release a booked table back into availability.</p>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                placeholder="Reservation ID (e.g. res_...)"
                value={cancelInput}
                onChange={(e) => setCancelInput(e.target.value)}
                style={{
                  flex: 1,
                  padding: '8px 10px',
                  border: '1px solid var(--border)',
                  borderRadius: 7,
                }}
              />
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => handleCancel(cancelInput)}
              >
                Cancel Booking
              </button>
            </div>

            {recentBookings.length > 0 && (
              <table className="table-list" style={{ marginTop: 12 }}>
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Slot</th>
                    <th>Table</th>
                    <th>Status</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {recentBookings.map((b) => (
                    <tr key={b.reservationId}>
                      <td><code>{b.reservationId}</code></td>
                      <td>{b.date} {b.timeslot}</td>
                      <td>{b.tableId} ({b.partySize})</td>
                      <td>{b.status}</td>
                      <td>
                        {['confirmed', 'seated'].includes(b.status) && (
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            onClick={() => handleCancel(b.reservationId)}
                          >
                            Free Up
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Published Availability &amp; Partner Integration API</h2>
            <p className="card-subtitle">
              External vendors and services can query published timeslots and reserve idempotently.
            </p>
          </div>
        </div>
        <pre className="code-block">{`GET  /api/public/availability?date=${date}&partySize=${partySize}
POST /api/public/reservations   (Header: Idempotency-Key: <unique-uuid>)
POST /api/public/reservations/<reservationId>/cancel`}</pre>
      </div>
    </div>
  );
}
