/**
 * Commons ↔ Lemmy SSO bridge.
 *
 * Zero-prompt SSO bridge for Lemmy: sits behind nginx forward-auth (Authelia)
 * on the forum vhost and is reached only through the forward-auth block.
 *
 * WHY THIS EXISTS: Lemmy 0.19.x has no OIDC/SSO support. Rather than wait for
 * upstream, this bridge drives Lemmy's ordinary login/register API with a
 * deterministic password derived from the member's directory identity.
 *
 * THIS FILE IS DISPOSABLE BY DESIGN. When Lemmy ships real OIDC support,
 * register Lemmy as an Authelia OIDC client and delete this service.
 *
 * FLOW
 *   nginx auth_request → Authelia (one_factor + required capability group)
 *     → GET /?next=... with Remote-Email / Remote-User / Remote-Groups
 *       → POST /api/v3/user/login   (deterministic password)
 *       → on failure: POST /api/v3/user/register, then login
 *       → Set-Cookie: jwt=… ; 302 to the forum
 *
 * The cookie alone is sufficient: a request carrying `Cookie: jwt=<token>`
 * renders fully authenticated while an anonymous one is bounced to /signup.
 * No client-side interstitial is needed.
 */

// Zero runtime dependencies: node:http + node:crypto + global fetch.
//
// ESM rather than CommonJS on purpose: the repo copy lives under a
// "type": "module" package, and ESM is the one form that runs identically in
// both the repo and a bare deployment directory.
import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

/**
 * Parse and normalise bridge configuration from an environment object.
 * Pure: no I/O, no process.exit, safe to unit test.
 */
export function parseConfig(env = process.env) {
  const orgDomain =
    String(env.ORG_DOMAIN || 'example.org')
      .trim()
      .replace(/^\.+/, '')
      .toLowerCase() || 'example.org';
  const portalUrl = String(env.PORTAL_URL || `https://portal.${orgDomain}`).replace(/\/+$/, '');
  const publicOrigin = String(env.LEMMY_PUBLIC_ORIGIN || `https://forum.${orgDomain}`).replace(
    /\/+$/,
    ''
  );
  const capabilityPrefix = String(env.CAPABILITY_PREFIX || 'cap-').trim().toLowerCase() || 'cap-';
  const parsedPort = Number(env.PORT || 5051);
  const port =
    Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort < 65536 ? parsedPort : 5051;
  const lemmyBase = String(env.LEMMY_URL || env.LEMMY_BASE_URL || 'http://127.0.0.1:8536').replace(
    /\/+$/,
    ''
  );

  return {
    port,
    host: String(env.HOST || '127.0.0.1'),
    lemmyBase,
    publicOrigin,
    ssoSecret: String(env.LEMMY_SSO_SHARED_SECRET || ''),
    requiredCap: String(env.LEMMY_REQUIRED_CAP || `${capabilityPrefix}forum`).toLowerCase(),
    portalBounce: String(env.PORTAL_BOUNCE_URL || `${portalUrl}/login`),
    autheliaAuthzUrl: String(
      env.AUTHELIA_AUTHZ_URL || 'http://127.0.0.1:9091/api/authz/auth-request'
    ),
    adminGroup: String(env.ADMIN_GROUP || 'admins'),
    capabilityPrefix,
    orgDomain,
    portalUrl,
  };
}

/**
 * Return a list of fatal configuration problems (empty when valid).
 */
export function validateConfig(config) {
  const errors = [];
  if (!config.ssoSecret) errors.push('LEMMY_SSO_SHARED_SECRET is required');
  return errors;
}

export const cfg = parseConfig();

const log = (level, msg, extra) =>
  console.log(JSON.stringify({ level, msg, ...extra, t: new Date().toISOString() }));

/**
 * Gmail treats a.b@gmail.com and ab@gmail.com as one account, and a directory
 * can hold both spellings for the same human — the NocoDB bridge had to merge
 * duplicate rows for exactly this reason. Canonicalize before any lookup so
 * one person can never end up with two forum identities.
 */
export function canonicalizeEmail(email) {
  const raw = String(email || '')
    .trim()
    .toLowerCase();
  const at = raw.lastIndexOf('@');
  if (at < 0) return raw;
  let local = raw.slice(0, at);
  const domain = raw.slice(at + 1);
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.replace(/\./g, '');
    const plus = local.indexOf('+');
    if (plus > 0) local = local.slice(0, plus);
  }
  return `${local}@${domain}`;
}

/**
 * Stable per (directory uid, secret). The member never sees or types this — it
 * exists only so the bridge can drive Lemmy's ordinary login endpoint.
 *
 * Keyed on the directory UID, NOT the email. The UID is the directory's
 * immutable primary key; email is not. Keying on email meant that anything
 * writing the directory's mail attribute for an existing user would mint them
 * a second forum account and orphan their posting history.
 *
 * Rotating LEMMY_SSO_SHARED_SECRET invalidates every derived password, which is
 * the documented break-glass.
 */
function deterministicPassword(uid) {
  const base = crypto
    .createHmac('sha256', cfg.ssoSecret)
    .update(String(uid).toLowerCase())
    .digest('base64')
    .replace(/[+/=]/g, '')
    .slice(0, 32);
  return `${base}Aa1!`; // satisfy any complexity policy
}

/**
 * Lemmy usernames are restricted to [A-Za-z0-9_] and are immutable once set.
 *
 * Derived from the uid so the forum handle matches the member's identity
 * everywhere else in the stack. Directory uids permit `.` and `-`, which Lemmy
 * does not, so those fold to `_` — meaning `a.b` and `a-b` would collide. The
 * caller walks suffixes for exactly that case.
 */
export function deriveUsername(uid) {
  let base = String(uid)
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  if (base.length < 3) base = `${base}_commons`;
  return base.slice(0, 20);
}

async function lemmyFetch(path, init = {}) {
  const res = await fetch(`${cfg.lemmyBase}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

async function login(usernameOrEmail, password) {
  const r = await lemmyFetch('/api/v3/user/login', {
    method: 'POST',
    body: JSON.stringify({ username_or_email: usernameOrEmail, password }),
  });
  return { ok: Boolean(r.body?.jwt), jwt: r.body?.jwt, status: r.status, error: r.body?.error };
}

async function register(username, email, password) {
  const r = await lemmyFetch('/api/v3/user/register', {
    method: 'POST',
    body: JSON.stringify({
      username,
      email,
      password,
      password_verify: password,
      show_nsfw: false,
    }),
  });
  return { ok: Boolean(r.body?.jwt), jwt: r.body?.jwt, status: r.status, error: r.body?.error };
}

/**
 * Sign the member in, creating the Lemmy account on first visit.
 *
 * Just-in-time rather than at portal signup: no dormant accounts for members who
 * never open the forum, no extra failure mode bolted onto the signup path, and
 * it self-heals for anyone provisioned while the forum was down.
 */
async function ensureSignedIn(uid, rawEmail) {
  const email = canonicalizeEmail(rawEmail);
  const password = deterministicPassword(uid);
  const base = deriveUsername(uid);

  // Returning member: log in by the uid-derived username. Suffixed accounts
  // (see below) are covered by the same walk.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const username = attempt === 0 ? base : `${base.slice(0, 17)}_${attempt + 1}`;
    const r = await login(username, password);
    if (r.ok) return { ok: true, jwt: r.jwt, username, created: false };

    // Stop at the first username that does not exist — beyond it there is
    // nothing to find, and continuing would probe accounts belonging to others.
    const reg = await register(username, email, password);
    if (reg.ok) {
      log('info', 'provisioned lemmy account', { uid, username });
      return { ok: true, jwt: reg.jwt, username, created: true };
    }
    const err = String(reg.error || '');

    // This username is taken but did not accept our derived password, and the
    // email is already on some account: the name belongs to a different member
    // (uid collision after charset folding) or the shared secret was rotated.
    // Walk to the next suffix; the loop bound stops runaway probing.
    if (/user_already_exists|username|email_already_exists/i.test(err)) {
      log('warn', 'lemmy username unavailable, trying next suffix', { uid, username, error: err });
      continue;
    }

    log('error', 'lemmy register failed', { uid, username, status: reg.status, error: err });
    return { ok: false, reason: err || 'register_failed' };
  }

  log('error', 'exhausted username suffixes', {
    uid,
    base,
    hint: 'uid collision, or LEMMY_SSO_SHARED_SECRET was rotated',
  });
  return { ok: false, reason: 'username_collision' };
}

/**
 * Only allow same-origin relative paths through ?next=, so the SSO entry point
 * cannot be used as an open redirect.
 */
export function safeNext(next) {
  const raw = String(next || '/');
  if (!raw.startsWith('/') || raw.startsWith('//')) return '/';
  return raw;
}

// ---- Identity binding -------------------------------------------------------
//
// The `jwt` cookie is a bearer credential for whoever it was minted for, and
// nginx used to forward it to lemmy-ui whenever it was merely non-empty. On a
// shared computer member B logging in after member A (jwt is a session cookie,
// so it survives until the browser is closed, and portal logout cannot reach a
// host-only cookie on the forum subdomain) was shown A's forum session at the
// forum root. At mint time we therefore also set `commons_forum_sub` =
// HMAC(secret, directory uid), and nginx sends every request through GET
// /verify, which asks Authelia who the browser is NOW and requires the tag to
// match. A mismatch is a 401, which nginx turns into a trip back through
// /forum-sso so the jwt is re-minted for the current member.
const JWT_COOKIE = 'jwt';
const BIND_COOKIE = 'commons_forum_sub';

function bindTag(uid) {
  return crypto
    .createHmac('sha256', cfg.ssoSecret)
    .update(`bind:${String(uid).toLowerCase()}`)
    .digest('hex');
}

function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

function tagsEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Status for nginx's auth_request: 204 allow, 401 re-bridge, 403 pass-through
 * of Authelia's "signed in but no required capability". Throws if Authelia is
 * unreachable (the caller answers 503, so the perimeter fails closed).
 */
async function verifyBinding(headers, fetchFn = fetch) {
  const cookies = headers.cookie || '';
  const r = await fetchFn(cfg.autheliaAuthzUrl, {
    headers: {
      Cookie: cookies,
      'X-Original-Method': String(headers['x-original-method'] || 'GET'),
      'X-Original-URL': String(headers['x-original-url'] || `${cfg.publicOrigin}/`),
      'X-Forwarded-Method': String(headers['x-original-method'] || 'GET'),
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': new URL(cfg.publicOrigin).host,
      'X-Forwarded-URI': String(headers['x-forwarded-uri'] || '/'),
      'X-Forwarded-For': String(headers['x-real-ip'] || '127.0.0.1'),
    },
    redirect: 'manual',
  });
  if (r.status === 403) return 403;
  if (r.status !== 200) return 401;
  // No jwt yet: nothing to bind. The vhost sends such a request to /forum-sso.
  if (!readCookie(cookies, JWT_COOKIE)) return 204;
  const uid = r.headers.get('remote-user');
  if (!uid) return 401;
  return tagsEqual(readCookie(cookies, BIND_COOKIE), bindTag(uid)) ? 204 : 401;
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, cfg.publicOrigin);

    if (url.pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // nginx auth_request subrequest (location = /_forum_bind), loopback only.
    if (url.pathname === '/verify') {
      let status = 503;
      try {
        status = await verifyBinding(req.headers);
      } catch (err) {
        log('error', 'bind verify failed', { error: err.message });
      }
      res.writeHead(status, { 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    const uid = req.headers['remote-user'];
    const email = req.headers['remote-email'];
    const groups = String(req.headers['remote-groups'] || '')
      .split(',')
      .map(g => g.trim().toLowerCase())
      .filter(Boolean);

    // nginx should never route an unauthenticated request here, but the headers
    // are this service's only input — re-check rather than trust the perimeter.
    //
    // Remote-User (the directory uid) is the identity key, so a request missing
    // it is unusable: proceeding on Remote-Email alone would key the account on
    // a mutable attribute, which is precisely what this design avoids.
    if (!uid || !email) {
      log('warn', 'request missing identity headers', {
        path: url.pathname,
        hasUid: Boolean(uid),
        hasEmail: Boolean(email),
      });
      res.writeHead(302, { Location: cfg.portalBounce });
      res.end();
      return;
    }

    if (!groups.includes(cfg.requiredCap.toLowerCase())) {
      log('warn', 'member lacks required capability', {
        uid,
        email,
        requiredCap: cfg.requiredCap,
      });
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<!doctype html><meta charset="utf-8"><title>Forum access required</title>' +
          '<p>Your account does not currently include forum access. ' +
          'If you think that is a mistake, contact an administrator.</p>'
      );
      return;
    }

    try {
      const result = await ensureSignedIn(uid, email);
      if (!result.ok) {
        res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<!doctype html><meta charset="utf-8"><title>Forum sign-in failed</title>' +
            '<p>Could not sign you in to the forum. This has been logged; please try again shortly.</p>'
        );
        return;
      }

      // Host-only cookie on the forum subdomain. Lemmy's SSR UI reads `jwt`.
      //
      // Deliberately a SESSION cookie — no Max-Age, no Expires.
      //
      // Lemmy 0.19.x's JWTs carry no `exp` claim (payload is {sub, iss, iat}),
      // so a token is valid forever and Lemmy offers no way to invalidate one.
      // A long-lived cookie would therefore be an unrevocable credential sitting
      // on disk. Access is really enforced at the nginx/Authelia perimeter, which
      // re-checks the required capability on EVERY request, but the cookie
      // should not outlive the session that authorised minting it.
      //
      // Costs nothing in UX: the vhost bounces any cookie-less request back
      // through /forum-sso, so a new token is minted transparently.
      const cookie = [
        `jwt=${result.jwt}`,
        'Path=/',
        'HttpOnly',
        'Secure',
        'SameSite=Lax',
      ].join('; ');

      // Same session-cookie attributes; ties the jwt to this member (see verifyBinding).
      const bindCookie = [
        `${BIND_COOKIE}=${bindTag(uid)}`,
        'Path=/',
        'HttpOnly',
        'Secure',
        'SameSite=Lax',
      ].join('; ');

      res.writeHead(302, {
        'Set-Cookie': [cookie, bindCookie],
        Location: `${cfg.publicOrigin}${safeNext(url.searchParams.get('next'))}`,
        'Cache-Control': 'no-store',
      });
      res.end();
    } catch (err) {
      log('error', 'sso handler threw', { error: err.message });
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Internal error');
    }
  });
}

export function main() {
  const errors = validateConfig(cfg);
  if (errors.length) {
    for (const e of errors) console.error(`FATAL: ${e} — refusing to start.`);
    process.exit(1);
  }
  const server = createServer();
  server.listen(cfg.port, cfg.host, () => {
    log('info', 'commons-forum-sso listening', {
      port: cfg.port,
      host: cfg.host,
      lemmy: cfg.lemmyBase,
    });
  });
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
  process.on('SIGINT', () => server.close(() => process.exit(0)));
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main();
}
