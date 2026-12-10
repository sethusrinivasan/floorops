import express from 'express';

export function createAuthRouter({ authService, metrics }) {
  const router = express.Router();

  router.get('/session', (req, res) => {
    res.json({ user: req.user || null });
  });

  router.post('/login', (req, res) => {
    const { role, passcode, name } = req.body || {};
    const result = authService.authenticate({ role, passcode, name });
    if (!result.ok) {
      metrics?.log('WARN', 'auth', 'Failed login attempt', { role });
      return res.status(401).json({ error: result.error, code: 'INVALID_CREDENTIALS' });
    }

    authService.setSessionCookie(res, result.token);
    metrics?.log('INFO', 'auth', 'Authenticated staff session', {
      role: result.user.role,
      sub: result.user.sub,
    });
    return res.json({ user: result.user, token: result.token });
  });

  router.post('/logout', (_req, res) => {
    authService.clearSessionCookie(res);
    res.json({ ok: true });
  });

  return router;
}
