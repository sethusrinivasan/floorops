import React, { useEffect, useState } from 'react';
import { api } from '../api/client.js';

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

const STATUS_LABELS = {
  available: 'Available',
  reserved: 'Reserved',
  occupied: 'Occupied',
  pending_cleanup: 'Pending Cleanup',
};

/**
 * View 1: Secured Restaurant Management View (host, manager, ops).
 * Displays color-coded floor layout, occupancy packing advisor, N/M configuration,
 * and daily run-of-show reservation controls.
 */
export function RestaurantView({ user, onOpenLogin }) {
  const [date, setDate] = useState(todayIso());
  const [snapshot, setSnapshot] = useState(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [zoneFilter, setZoneFilter] = useState('all');
  const [packPartySize, setPackPartySize] = useState(4);
  const [packAdvice, setPackAdvice] = useState(null);
  const [walkinName, setWalkinName] = useState('');
  const [configN, setConfigN] = useState(200);
  const [configM, setConfigM] = useState(20);
  const [notice, setNotice] = useState(null);
  const [loading, setLoading] = useState(false);

  const authorized = user && ['host', 'manager', 'ops'].includes(user.role);
  const canConfigure = user && ['manager', 'ops'].includes(user.role);

  async function loadFloor(targetDate = date) {
    if (!authorized) return;
    setLoading(true);
    try {
      const data = await api.getFloor(targetDate);
      setSnapshot(data);
      setConfigN(data.restaurant.totalCapacity);
      setConfigM(data.restaurant.tableCount);
    } catch (err) {
      setNotice({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }

  async function loadPackAdvice(size = packPartySize) {
    if (!authorized) return;
    try {
      const advice = await api.getPackAdvisor(date, '', size);
      setPackAdvice(advice.recommendation);
    } catch {
      setPackAdvice(null);
    }
  }

  useEffect(() => {
    if (authorized) {
      loadFloor(date);
      loadPackAdvice(packPartySize);
    }
  }, [authorized, date]);

  useEffect(() => {
    if (authorized) {
      loadPackAdvice(packPartySize);
    }
  }, [packPartySize]);

  if (!authorized) {
    return (
      <div className="container">
        <div className="card">
          <h2 className="card-title">Restaurant Floor View (Restricted)</h2>
          <p className="card-subtitle" style={{ marginBottom: 14 }}>
            Sign in with a Host, Manager, or Ops role to manage floor tables, occupancy packing,
            and capacity settings.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onOpenLogin('manager')}
          >
            Sign In as Manager / Host
          </button>
        </div>
      </div>
    );
  }

  async function handleTransition(tableId, nextStatus, partySize = 0, guestName = '') {
    setNotice(null);
    try {
      await api.transitionTable(tableId, { nextStatus, partySize, guestName });
      await Promise.all([loadFloor(), loadPackAdvice()]);
    } catch (err) {
      setNotice({ type: 'error', text: err.message });
    }
  }

  async function handleSeatRecommended() {
    if (!packAdvice?.table) return;
    await handleTransition(
      packAdvice.table.tableId,
      'occupied',
      packPartySize,
      walkinName || `Walk-in (${packPartySize})`,
    );
    setWalkinName('');
  }

  async function handleSaveConfig(e) {
    e.preventDefault();
    setNotice(null);
    try {
      await api.updateConfig({
        totalCapacity: Number(configN),
        tableCount: Number(configM),
      });
      setNotice({
        type: 'success',
        text: `Updated floor configuration to N=${configN} capacity and M=${configM} tables.`,
      });
      await Promise.all([loadFloor(), loadPackAdvice()]);
    } catch (err) {
      setNotice({ type: 'error', text: err.message });
    }
  }

  async function handleSeatReservation(resId) {
    setNotice(null);
    try {
      await api.seatReservation(resId);
      await Promise.all([loadFloor(), loadPackAdvice()]);
    } catch (err) {
      setNotice({ type: 'error', text: err.message });
    }
  }

  async function handleCancelReservation(resId) {
    setNotice(null);
    try {
      await api.cancelRestaurantReservation(resId);
      await Promise.all([loadFloor(), loadPackAdvice()]);
    } catch (err) {
      setNotice({ type: 'error', text: err.message });
    }
  }

  const tables = snapshot?.tables || [];
  const zones = Array.from(new Set(tables.map((t) => t.zone)));
  const filteredTables = tables.filter((t) => {
    if (statusFilter !== 'all' && t.status !== statusFilter) return false;
    if (zoneFilter !== 'all' && t.zone !== zoneFilter) return false;
    return true;
  });

  const summary = snapshot?.summary;

  return (
    <div className="container">
      {notice && <div className={`banner banner-${notice.type}`}>{notice.text}</div>}

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Available Tables</div>
          <div className="kpi-value">{summary ? summary.available : '--'}</div>
          <div className="kpi-meta">Ready to seat</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Occupied / Reserved</div>
          <div className="kpi-value">
            {summary ? `${summary.occupied} / ${summary.reserved}` : '--'}
          </div>
          <div className="kpi-meta">
            {summary ? `${summary.occupiedSeats + summary.reservedSeats} active guests` : ''}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Pending Cleanup</div>
          <div className="kpi-value">{summary ? summary.pending_cleanup : '--'}</div>
          <div className="kpi-meta">Needs bussing</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Seat Occupancy</div>
          <div className="kpi-value">{summary ? `${summary.occupancyPct}%` : '--'}</div>
          <div className="kpi-meta">
            {summary ? `${summary.availableSeats} / ${summary.totalCapacity} seats free` : ''}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Packing Efficiency</div>
          <div className="kpi-value">{summary ? `${summary.packingEfficiencyPct}%` : '--'}</div>
          <div className="kpi-meta">Guests vs allocated seats</div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Restaurant Floor &amp; Table Layout</h2>
              <p className="card-subtitle">
                Color-coded live table states ({tables.length} tables, {summary?.totalCapacity ?? 200}{' '}
                capacity).
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                style={{ padding: '5px 8px', borderRadius: 6, border: '1px solid var(--border)' }}
              />
              <button type="button" className="btn btn-sm" onClick={() => loadFloor()} disabled={loading}>
                Refresh
              </button>
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              gap: 10,
              marginBottom: 14,
            }}
          >
            <div className="legend">
              {Object.entries(STATUS_LABELS).map(([key, label]) => (
                <span key={key} className={`legend-item legend-${key}`}>
                  {label}
                </span>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)' }}
              >
                <option value="all">All statuses</option>
                {Object.entries(STATUS_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>

              <select
                value={zoneFilter}
                onChange={(e) => setZoneFilter(e.target.value)}
                style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)' }}
              >
                <option value="all">All zones</option>
                {zones.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="floor-grid">
            {filteredTables.map((table) => {
              const isRecommended = packAdvice?.table?.tableId === table.tableId;
              return (
                <div
                  key={table.tableId}
                  className={`table-tile status-${table.status} ${isRecommended ? 'recommended' : ''}`}
                >
                  <div className="table-top">
                    <span>{table.tableId}</span>
                    <span>{STATUS_LABELS[table.status]}</span>
                  </div>
                  <div className="table-zone">
                    {table.zone}
                    {isRecommended ? ' | BEST FIT' : ''}
                  </div>
                  <div className="table-cap">
                    Guests: {table.currentGuests || 0} / {table.capacity}
                  </div>
                  <div className="table-party">
                    {table.currentPartyName || 'Unassigned'}
                  </div>

                  <div className="table-actions">
                    {table.status === 'available' && (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            handleTransition(
                              table.tableId,
                              'occupied',
                              Math.min(packPartySize, table.capacity),
                              walkinName || 'Walk-in Guest',
                            )
                          }
                        >
                          Seat
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            handleTransition(
                              table.tableId,
                              'reserved',
                              Math.min(packPartySize, table.capacity),
                              walkinName || 'Hold',
                            )
                          }
                        >
                          Reserve
                        </button>
                      </>
                    )}
                    {table.status === 'reserved' && (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => handleTransition(table.tableId, 'occupied')}
                        >
                          Seat
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => handleTransition(table.tableId, 'available')}
                        >
                          Release
                        </button>
                      </>
                    )}
                    {table.status === 'occupied' && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleTransition(table.tableId, 'pending_cleanup')}
                      >
                        Bus Table
                      </button>
                    )}
                    {table.status === 'pending_cleanup' && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleTransition(table.tableId, 'available')}
                      >
                        Mark Clean
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Occupancy Packing Advisor</h2>
                <p className="card-subtitle">
                  Best-fit bin packing minimizes wasted seats on the live floor.
                </p>
              </div>
            </div>

            <div className="form-row">
              <div className="field">
                <label htmlFor="pack-size">Walk-in Party Size</label>
                <input
                  id="pack-size"
                  type="number"
                  min={1}
                  max={40}
                  value={packPartySize}
                  onChange={(e) => setPackPartySize(Math.max(1, Number(e.target.value || 1)))}
                />
              </div>
              <div className="field">
                <label htmlFor="walkin-name">Guest / Party Name</label>
                <input
                  id="walkin-name"
                  type="text"
                  placeholder="Walk-in Guest"
                  value={walkinName}
                  onChange={(e) => setWalkinName(e.target.value)}
                />
              </div>
            </div>

            {packAdvice ? (
              <div className="banner banner-info" style={{ marginBottom: 10 }}>
                Optimal table: <strong>{packAdvice.table.tableId}</strong> ({packAdvice.table.zone},{' '}
                {packAdvice.table.capacity} seats) — {packAdvice.packingEfficiencyPct}% pack
                efficiency, {packAdvice.wastedSeats} unused seat(s).
              </div>
            ) : (
              <div className="banner banner-error" style={{ marginBottom: 10 }}>
                No available table currently fits a party of {packPartySize}.
              </div>
            )}

            <button
              type="button"
              className="btn btn-primary"
              disabled={!packAdvice}
              onClick={handleSeatRecommended}
              style={{ width: '100%' }}
            >
              Seat Party at Optimal Table
            </button>
          </div>

          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Capacity (N) &amp; Tables (M) Settings</h2>
                <p className="card-subtitle">
                  Dynamically rebalance floor capacity and table count in DynamoDB.
                </p>
              </div>
            </div>

            <form onSubmit={handleSaveConfig}>
              <div className="form-row">
                <div className="field">
                  <label htmlFor="cfg-n">Total Capacity (N)</label>
                  <input
                    id="cfg-n"
                    type="number"
                    min={1}
                    max={10000}
                    disabled={!canConfigure}
                    value={configN}
                    onChange={(e) => setConfigN(Number(e.target.value))}
                  />
                </div>
                <div className="field">
                  <label htmlFor="cfg-m">Total Tables (M)</label>
                  <input
                    id="cfg-m"
                    type="number"
                    min={1}
                    max={500}
                    disabled={!canConfigure}
                    value={configM}
                    onChange={(e) => setConfigM(Number(e.target.value))}
                  />
                </div>
              </div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={!canConfigure}
                style={{ width: '100%' }}
              >
                {canConfigure
                  ? 'Apply Floor Configuration'
                  : 'Manager or Ops role required to edit N / M'}
              </button>
            </form>
          </div>

          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Run-of-Show Reservations ({date})</h2>
                <p className="card-subtitle">Seat arriving guests or cancel reservations.</p>
              </div>
            </div>

            {(snapshot?.reservations || []).length === 0 ? (
              <p className="card-subtitle">No reservations recorded for {date}.</p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="table-list">
                  <thead>
                    <tr>
                      <th>Guest</th>
                      <th>Slot</th>
                      <th>Table</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshot.reservations.map((r) => (
                      <tr key={r.reservationId}>
                        <td>
                          <strong>{r.guestName}</strong> ({r.partySize})
                        </td>
                        <td>{r.timeslot}</td>
                        <td>{r.tableId}</td>
                        <td>{r.status}</td>
                        <td style={{ display: 'flex', gap: 6 }}>
                          {r.status === 'confirmed' && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => handleSeatReservation(r.reservationId)}
                            >
                              Seat
                            </button>
                          )}
                          {['confirmed', 'seated'].includes(r.status) && (
                            <button
                              type="button"
                              className="btn btn-sm btn-danger"
                              onClick={() => handleCancelReservation(r.reservationId)}
                            >
                              Cancel
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
