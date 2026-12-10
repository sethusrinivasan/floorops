import React, { useEffect, useState } from 'react';
import { api } from './api/client.js';
import { ReservationView } from './components/ReservationView.jsx';
import { RestaurantView } from './components/RestaurantView.jsx';
import { ObservabilityConsole } from './components/ObservabilityConsole.jsx';
import { LoginModal } from './components/LoginModal.jsx';

const PATH_TO_VIEW = {
  '/': 'reservation',
  '/reservations': 'reservation',
  '/restaurant': 'restaurant',
  '/observability': 'observability',
};

const VIEW_TO_PATH = {
  reservation: '/',
  restaurant: '/restaurant',
  observability: '/observability',
};

export function App() {
  const [view, setView] = useState(() => PATH_TO_VIEW[window.location.pathname] || 'reservation');
  const [user, setUser] = useState(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginRole, setLoginRole] = useState('manager');

  useEffect(() => {
    api.getSession().then((res) => setUser(res.user)).catch(() => {});
  }, []);

  useEffect(() => {
    const onPop = () => {
      setView(PATH_TO_VIEW[window.location.pathname] || 'reservation');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  function switchView(nextView) {
    setView(nextView);
    const nextPath = VIEW_TO_PATH[nextView] || '/';
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
    }
  }

  function openLogin(defaultRole = 'manager') {
    setLoginRole(defaultRole);
    setLoginOpen(true);
  }

  async function handleLogout() {
    await api.logout().catch(() => {});
    setUser(null);
  }

  return (
    <div>
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">FO</div>
          <div>
            <div className="brand-title">FloorOps</div>
            <div className="brand-sub">Restaurant Run-of-Show &amp; Reservation Platform</div>
          </div>
        </div>

        <nav className="nav-tabs" aria-label="Primary Views">
          <button
            type="button"
            className={`nav-tab ${view === 'reservation' ? 'active' : ''}`}
            onClick={() => switchView('reservation')}
          >
            Reservation View
          </button>
          <button
            type="button"
            className={`nav-tab ${view === 'restaurant' ? 'active' : ''}`}
            onClick={() => switchView('restaurant')}
          >
            Restaurant View
            <span className="nav-tab-lock">[Staff]</span>
          </button>
          <button
            type="button"
            className={`nav-tab ${view === 'observability' ? 'active' : ''}`}
            onClick={() => switchView('observability')}
          >
            Observability Console
            <span className="nav-tab-lock">[Ops]</span>
          </button>
        </nav>

        <div className="auth-controls">
          <span className="role-pill">
            {user ? `${user.sub} (${user.role})` : 'Public Guest'}
          </span>
          {user ? (
            <button type="button" className="btn btn-sm" onClick={handleLogout}>
              Sign Out
            </button>
          ) : (
            <button type="button" className="btn btn-sm btn-primary" onClick={() => openLogin('manager')}>
              Staff Sign In
            </button>
          )}
        </div>
      </header>

      <main>
        {view === 'reservation' && <ReservationView />}
        {view === 'restaurant' && <RestaurantView user={user} onOpenLogin={openLogin} />}
        {view === 'observability' && <ObservabilityConsole user={user} onOpenLogin={openLogin} />}
      </main>

      <LoginModal
        open={loginOpen}
        initialRole={loginRole}
        onClose={() => setLoginOpen(false)}
        onSuccess={(u) => setUser(u)}
      />
    </div>
  );
}
export default App;
