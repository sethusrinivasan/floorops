import React, { useState } from 'react';
import { api } from '../api/client.js';

export function LoginModal({ open, initialRole = 'manager', onClose, onSuccess }) {
  const [role, setRole] = useState(initialRole);
  const [name, setName] = useState('');
  const [passcode, setPasscode] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const data = await api.login({ role, passcode, name });
      onSuccess(data.user);
      setPasscode('');
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Staff Sign In">
      <div className="modal">
        <div className="card-header">
          <div>
            <h2 className="card-title">Staff Role Sign In</h2>
            <p className="card-subtitle">
              Authenticate for Restaurant View (host/manager) or Observability Console (ops).
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        {error && <div className="banner banner-error" style={{ marginBottom: 12 }}>{error}</div>}

        <form onSubmit={handleSubmit}>
          <div className="field" style={{ marginBottom: 10 }}>
            <label htmlFor="login-role">Role</label>
            <select
              id="login-role"
              value={role}
              onChange={(e) => setRole(e.target.value)}
            >
              <option value="manager">Manager (Restaurant View + Config)</option>
              <option value="host">Host (Restaurant Floor View)</option>
              <option value="ops">Ops / SRE (Restaurant + Observability Console)</option>
            </select>
          </div>

          <div className="field" style={{ marginBottom: 10 }}>
            <label htmlFor="login-name">Staff Name (optional)</label>
            <input
              id="login-name"
              type="text"
              placeholder="e.g. Alex"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="field" style={{ marginBottom: 14 }}>
            <label htmlFor="login-passcode">Role Passcode</label>
            <input
              id="login-passcode"
              type="password"
              required
              placeholder="Enter role passcode"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? 'Signing in...' : 'Sign In'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
