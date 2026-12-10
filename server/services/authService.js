import crypto from 'node:crypto';

const COOKIE_NAME = 'floorops_session';
const SESSION_TTL_SECONDS = 12 * 60 * 60;

/**
 * Role-based access control (RBAC) for FloorOps:
 * - public: View 2 (Reservation View) and public availability / guest booking endpoints
 * - host / manager: View 1 (Restaurant View)
 * - ops: View 1 + Observability Console
 */
export class AuthService {
  constructor(config) {
    this.secret = config.authSecret;
    this.managerPasscode = config.managerPasscode;
    this.opsPasscode = config.opsPasscode;
  }

  authenticate({ role, passcode, name }) {
    const requestedRole = (role || '').toLowerCase();
    if (!['host', 'manager', 'ops'].includes(requestedRole)) {
      return { ok: false, error: 'Role must be one of: host, manager, ops' };
    }

    const expected = requestedRole === 'ops' ? this.opsPasscode : this.managerPasscode;
    if (!passcode || !constantTimeMatch(String(passcode), String(expected))) {
      return { ok: false, error: 'Invalid credentials for requested role' };
    }

    const payload = {
      sub: name?.trim() || `${requestedRole}-user`,
      role: requestedRole,
      exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
    };
    const token = this.signToken(payload);
    return { ok: true, user: payload, token };
  }

  signToken(payload) {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', this.secret).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  }

  verifyToken(token) {
    if (!token || typeof token !== 'string' || !token.includes('.')) {
      return null;
    }
    const [encoded, sig] = token.split('.');
    if (!encoded || !sig) return null;

    const expectedSig = crypto
      .createHmac('sha256', this.secret)
      .update(encoded)
      .digest('base64url');

    if (!constantTimeMatch(sig, expectedSig)) {
      return null;
    }

    try {
      const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
      if (!payload?.exp || payload.exp < Math.floor(Date.now() / 1000)) {
        return null;
      }
      return payload;
    } catch {
      return null;
    }
  }

  extractUser(req) {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice('Bearer '.length).trim();
      const verified = this.verifyToken(token);
      if (verified) return verified;
    }

    const cookies = parseCookies(req.headers.cookie || '');
    if (cookies[COOKIE_NAME]) {
      return this.verifyToken(cookies[COOKIE_NAME]);
    }
    return null;
  }

  attachUser = (req, _res, next) => {
    req.user = this.extractUser(req);
    next();
  };

  requireRole(allowedRoles) {
    return (req, res, next) => {
      const user = req.user || this.extractUser(req);
      if (!user) {
        return res.status(401).json({
          error: 'Authentication required',
          code: 'UNAUTHORIZED',
          requiredRoles: allowedRoles,
        });
      }
      if (!allowedRoles.includes(user.role)) {
        return res.status(403).json({
          error: `Role '${user.role}' does not have permission for this resource`,
          code: 'FORBIDDEN',
          requiredRoles: allowedRoles,
        });
      }
      req.user = user;
      next();
    };
  }

  setSessionCookie(res, token) {
    const parts = [
      `${COOKIE_NAME}=${encodeURIComponent(token)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${SESSION_TTL_SECONDS}`,
    ];
    if (process.env.NODE_ENV === 'production') {
      parts.push('Secure');
    }
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  clearSessionCookie(res) {
    res.setHeader(
      'Set-Cookie',
      `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
    );
  }
}

function constantTimeMatch(a, b) {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}
