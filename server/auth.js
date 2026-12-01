import crypto from 'node:crypto';

const COOKIE_NAME = 'zek_session';
const MAX_AGE_SECONDS = 90 * 24 * 60 * 60; // 90 days on mobile phone

// Brute-force protection (per app instance):
//  - per client IP: max 5 failed attempts per 15 minutes
//  - global: max 20 failed attempts per 15 minutes across ALL IPs, so an attacker
//    rotating IPs (e.g. IPv6 ranges) still cannot brute-force the PIN.
// Phones that already hold a valid 90-day session cookie are never affected.
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED_PER_IP = 5;
const MAX_FAILED_GLOBAL = 20;
const MAX_TRACKED_IPS = 5000;

// Express is configured with `trust proxy = 1` (Cloud Run's front end is the one
// trusted hop), so req.ip is the address Google appended as the LAST
// X-Forwarded-For entry. Never read the first entry: the client controls it.
function getClientIp(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function createLoginRateLimiter() {
  const byIp = new Map();
  let globalFailures = []; // timestamps

  const prune = (now) => {
    globalFailures = globalFailures.filter((t) => now - t < WINDOW_MS);
    for (const [ip, entry] of byIp) {
      if (now - entry.firstAt > WINDOW_MS) byIp.delete(ip);
    }
  };

  return {
    check(ip) {
      const now = Date.now();
      prune(now);
      if (globalFailures.length >= MAX_FAILED_GLOBAL) {
        const retrySec = Math.ceil((WINDOW_MS - (now - globalFailures[0])) / 1000);
        return { blocked: true, retrySec };
      }
      const entry = byIp.get(ip);
      if (entry && entry.count >= MAX_FAILED_PER_IP) {
        const retrySec = Math.ceil((WINDOW_MS - (now - entry.firstAt)) / 1000);
        return { blocked: true, retrySec };
      }
      return { blocked: false };
    },
    recordFailure(ip) {
      const now = Date.now();
      globalFailures.push(now);
      const entry = byIp.get(ip);
      if (entry) {
        entry.count += 1;
      } else if (byIp.size < MAX_TRACKED_IPS) {
        byIp.set(ip, { count: 1, firstAt: now });
      }
    },
    clear(ip) {
      byIp.delete(ip);
    },
  };
}

function getSecret(pin) {
  return (
    process.env.SESSION_SECRET ||
    crypto.createHash('sha256').update(`zek-fitness-v2:${pin}`).digest('hex')
  );
}

function signToken(payload, secret) {
  const hmac = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${hmac}`;
}

function verifyToken(token, secret) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return false;
  const idx = token.lastIndexOf('.');
  const payload = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;

  const exp = Number(payload);
  return Number.isFinite(exp) && Date.now() < exp;
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

export function createAuthHandlers() {
  const getPin = () => (process.env.APP_PIN || '').trim();
  const limiter = createLoginRateLimiter();

  const isAuthenticated = (req) => {
    const pin = getPin();
    if (!pin) return true;
    const cookies = parseCookies(req.headers.cookie || '');
    return verifyToken(cookies[COOKIE_NAME], getSecret(pin));
  };

  const securityHeaders = (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none';"
    );
    next();
  };

  const middleware = (req, res, next) => {
    if (!getPin()) return next();
    if (
      req.path === '/health' ||
      req.path === '/auth/status' ||
      req.path === '/auth/login' ||
      req.path === '/auth/logout'
    ) {
      return next();
    }
    if (isAuthenticated(req)) return next();
    return res.status(401).json({ error: 'Oturum kilidi açık değil. Lütfen şifrenizi girin.' });
  };

  const statusHandler = (req, res) => {
    const pin = getPin();
    res.json({
      required: Boolean(pin),
      authenticated: isAuthenticated(req),
    });
  };

  const loginHandler = (req, res) => {
    const pin = getPin();
    if (!pin) {
      return res.json({ ok: true });
    }

    const ip = getClientIp(req);
    const rate = limiter.check(ip);
    if (rate.blocked) {
      return res.status(429).json({
        error: `Çok fazla hatalı deneme. Lütfen ${Math.ceil(rate.retrySec / 60)} dk sonra tekrar deneyin.`,
      });
    }

    const candidate = String(req.body?.pin || '').trim();
    const a = Buffer.from(candidate);
    const b = Buffer.from(pin);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      limiter.recordFailure(ip);
      return res.status(401).json({ error: 'Hatalı PIN / Şifre.' });
    }

    limiter.clear(ip);
    const exp = String(Date.now() + MAX_AGE_SECONDS * 1000);
    const token = signToken(exp, getSecret(pin));
    const isProdHttps =
      process.env.NODE_ENV === 'production' &&
      (req.secure || req.headers['x-forwarded-proto'] === 'https');
    const secureFlag = isProdHttps ? '; Secure' : '';
    res.setHeader(
      'Set-Cookie',
      `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${MAX_AGE_SECONDS}; HttpOnly; SameSite=Strict${secureFlag}`
    );
    return res.json({ ok: true });
  };

  const logoutHandler = (_req, res) => {
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict`);
    res.json({ ok: true });
  };

  return { securityHeaders, middleware, statusHandler, loginHandler, logoutHandler };
}
