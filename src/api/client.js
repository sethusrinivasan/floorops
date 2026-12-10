/**
 * Thin API client for FloorOps backend endpoints.
 * Automatically attaches session cookies and supports Idempotency-Key headers.
 */
async function request(path, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  const res = await fetch(path, {
    credentials: 'include',
    ...options,
    headers,
  });

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }

  if (!res.ok) {
    const err = new Error(data?.error || `Request failed with status ${res.status}`);
    err.status = res.status;
    err.code = data?.code;
    throw err;
  }

  return data;
}

export const api = {
  // Auth
  getSession: () => request('/api/auth/session'),
  login: (payload) =>
    request('/api/auth/login', { method: 'POST', body: JSON.stringify(payload) }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),

  // Public Reservation View & Partner Feed
  getAvailability: (date, partySize) =>
    request(
      `/api/public/availability?date=${encodeURIComponent(date)}&partySize=${encodeURIComponent(partySize)}`,
    ),
  bookPublicReservation: (payload, idempotencyKey) =>
    request('/api/public/reservations', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
      body: JSON.stringify(payload),
    }),
  getPublicReservation: (reservationId) =>
    request(`/api/public/reservations/${encodeURIComponent(reservationId)}`),
  cancelPublicReservation: (reservationId) =>
    request(`/api/public/reservations/${encodeURIComponent(reservationId)}/cancel`, {
      method: 'POST',
    }),

  // Restaurant View (Secured: host, manager, ops)
  getFloor: (date) =>
    request(`/api/restaurant/floor?date=${encodeURIComponent(date)}`),
  getPackAdvisor: (date, timeslot, partySize) =>
    request(
      `/api/restaurant/pack-advisor?date=${encodeURIComponent(date)}&timeslot=${encodeURIComponent(timeslot || '')}&partySize=${encodeURIComponent(partySize)}`,
    ),
  updateConfig: (payload) =>
    request('/api/restaurant/config', { method: 'PUT', body: JSON.stringify(payload) }),
  transitionTable: (tableId, payload) =>
    request(`/api/restaurant/tables/${encodeURIComponent(tableId)}/transition`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  seatReservation: (reservationId) =>
    request(`/api/restaurant/reservations/${encodeURIComponent(reservationId)}/seat`, {
      method: 'POST',
    }),
  cancelRestaurantReservation: (reservationId) =>
    request(`/api/restaurant/reservations/${encodeURIComponent(reservationId)}/cancel`, {
      method: 'POST',
    }),

  // Observability Console (Secured: ops)
  getMetrics: () => request('/api/observability/metrics'),
  getLogs: ({ sinceSeq = 0, level = 'ALL', search = '' } = {}) =>
    request(
      `/api/observability/logs?sinceSeq=${sinceSeq}&level=${encodeURIComponent(level)}&search=${encodeURIComponent(search)}`,
    ),
};
