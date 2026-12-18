/**
 * Commons NocoDB SSO bridge — zero-prompt SSO bridge for NocoDB OSS.
 *
 * Sits behind nginx forward-auth (Authelia). On a request, reads the
 * Remote-User / Remote-Email / Remote-Groups headers from nginx, then:
 *
 *   1. Computes a deterministic NocoDB password for that email
 *      (HMAC-SHA256 of email with NOCODB_SSO_SHARED_SECRET).
 *   2. Tries POST /api/v1/auth/user/signin to NocoDB with email + that pw.
 *   3. If sign-in fails (user doesn't exist or has a different pw):
 *        a) If user is missing, do an admin-API invite (creates the user
 *           with a random pw + invite_token).
 *        b) Inject a reset_password_token directly into nc_users_v2 with
 *           a 5-minute expiry.
 *        c) POST /api/v1/auth/password/reset/<token> with the deterministic
 *           password to set it.
 *        d) Retry the sign-in.
 *   4. Set the resulting NocoDB JWT as the `nc_xc_auth` cookie, domain-scoped
 *      to the configured cookie domain with Path=/.
 *   5. Return a tiny HTML page that ALSO writes the token into
 *      localStorage (NocoDB's SPA reads it from there) and redirects to
 *      ?next= (default /nocodb/).
 *
 * Error handling: any failure surfaces a plain-text error to the user
 * with a "Try Again" link so they can retry or fall back to manual login
 * at /nocodb/, allowing NocoDB to select the current workspace/base route.
 *
 * No external HTTP framework — Node http + lazy pg import + global fetch.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { URL, pathToFileURL } from 'node:url';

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
  const cookieDomain = String(env.COOKIE_DOMAIN || `.${orgDomain}`);
  const parsedPort = Number.parseInt(env.PORT || '5050', 10);
  const port =
    Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort < 65536 ? parsedPort : 5050;
  const nocodbBaseId = String(env.NOCODB_BASE_ID || '').trim();
  const nocodbWorkspaceId = String(env.NOCODB_WORKSPACE_ID || '').trim();
  const nocodbHome =
    String(env.NOCODB_HOME_PATH || '').trim() ||
    `/${nocodbWorkspaceId || 'workspace'}/${nocodbBaseId || 'base'}`;
  const normalizedHome = nocodbHome.startsWith('/') ? nocodbHome : `/${nocodbHome}`;
  const capabilityPrefix = String(env.CAPABILITY_PREFIX || 'cap-').trim().toLowerCase() || 'cap-';
  const nocodbBase = String(env.NOCODB_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');

  return {
    port,
    host: String(env.HOST || '127.0.0.1'),
    nocodbBase,
    nocodbWorkspaceId,
    nocodbBaseId,
    nocodbAdminTok: String(env.NOCODB_API_TOKEN || ''),
    ncDbUrl: String(env.NOCODB_DATABASE_URL || ''),
    ssoSecret: String(env.NOCODB_SSO_SHARED_SECRET || ''),
    orgDomain,
    portalUrl,
    cookieDomain,
    cookieSecure: String(env.COOKIE_SECURE ?? 'true').toLowerCase() === 'true',
    defaultNext: String(env.DEFAULT_NEXT || '/nocodb/'),
    // Identity binding (see verifyBinding). nginx's /_nocodb_bind subrequest lands
    // on GET /verify; the bridge asks Authelia who the browser is right now.
    autheliaAuthzUrl: String(
      env.AUTHELIA_AUTHZ_URL || 'http://127.0.0.1:9091/api/authz/auth-request'
    ),
    // Authorize against the same URL (and therefore the same Authelia rule,
    // including the capability gate) that guards the SSO entry, rather than
    // the arbitrary /api/v1/... path being proxied, which may match a looser rule.
    authzOriginalUrl: String(env.NOCODB_AUTHZ_ORIGINAL_URL || `${portalUrl}/api/nocodb-sso`),
    // NocoDB derives the workspace from the FIRST path segment of the URL, so
    // under the /nocodb/ subpath the SPA asks for a workspace literally named
    // "nocodb", gets ERR_WORKSPACE_NOT_FOUND, and dies before it can canonicalise
    // itself to the workspace-rooted path. Landing people on that path directly
    // is what keeps the dashboard reachable.
    nocodbHome: normalizedHome,
    adminGroup: String(env.ADMIN_GROUP || 'admins'),
    capabilityPrefix,
  };
}

/**
 * Return a list of fatal configuration problems (empty when valid).
 */
export function validateConfig(config) {
  const errors = [];
  if (!config.ssoSecret) errors.push('NOCODB_SSO_SHARED_SECRET is required');
  if (!config.ncDbUrl) errors.push('NOCODB_DATABASE_URL is required');
  return errors;
}

export const cfg = parseConfig();

// Load pg lazily so importing this module (e.g. for config/syntax tests) does
// not require the native/database dependency to be installed yet.
let poolPromise = null;
function getPool() {
  if (!poolPromise) {
    poolPromise = import('pg').then(
      ({ default: pg }) => new pg.Pool({ connectionString: cfg.ncDbUrl, max: 4 })
    );
  }
  return poolPromise;
}

// Gmail treats "a.b.c@gmail.com" and "abc@gmail.com" as the same mailbox, and
// Authelia/Google can hand us either spelling. Collapse to a single canonical
// form so we don't create duplicate nc_users_v2 rows or skew reset-token
// lookups against an already-activated row that was stored dot-free.
export function canonicalizeEmail(email) {
  const s = String(email || '')
    .toLowerCase()
    .trim();
  const at = s.lastIndexOf('@');
  if (at < 0) return s;
  const local = s.slice(0, at);
  const domain = s.slice(at + 1);
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    return local.replace(/\./g, '') + '@gmail.com';
  }
  return s;
}

// Stable correlation without retaining a user's email/username in journald.
// Keying the digest prevents an offline dictionary attack on common addresses.
function auditSubject(email) {
  return crypto
    .createHmac('sha256', cfg.ssoSecret)
    .update(`audit:${canonicalizeEmail(email)}`)
    .digest('hex')
    .slice(0, 16);
}

function deterministicPassword(email) {
  // 32 base64 chars from HMAC-SHA256(email, secret). Stable per (email, secret) pair.
  return (
    crypto
      .createHmac('sha256', cfg.ssoSecret)
      .update(canonicalizeEmail(email))
      .digest('base64')
      .replace(/[+/=]/g, '')
      .slice(0, 32) + 'Aa1!'
  ); // append complexity for NocoDB pw policy
}

async function signin(email, password) {
  const r = await fetch(`${cfg.nocodbBase}/api/v1/auth/user/signin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const body = await r.json().catch(() => ({}));
  // NocoDB's signin response sets a `refresh_token` HttpOnly cookie that the
  // SPA later uses on /auth/token/refresh to mint new access tokens. Without
  // that cookie in the user's browser, the SPA's bootstrap refresh call 400s
  // and the SPA falls back to its own login form. Capture the full Set-Cookie
  // list so the bridge handler can re-emit them to the browser verbatim.
  // undici's getSetCookie() returns an array; fall back to parsing the raw
  // 'set-cookie' header for older Node builds.
  let setCookies = [];
  try {
    setCookies =
      typeof r.headers.getSetCookie === 'function'
        ? r.headers.getSetCookie()
        : [r.headers.get('set-cookie')].filter(Boolean);
  } catch {
    /* non-fatal */
  }
  return { ok: r.ok && !!body.token, token: body.token, status: r.status, body, setCookies };
}

async function inviteUser(email, caps) {
  if (!cfg.nocodbBaseId || !cfg.nocodbAdminTok) {
    return { ok: false, reason: 'admin_api_not_configured' };
  }
  // NocoDB's invite API expects a *base-level* role from the enum
  // {no-access, commenter, editor, guest, owner, viewer, creator, inherit}.
  // Post-gate, the only callers here hold the creator or super capability —
  // both map to base role 'creator'. The *org-level* role
  // (org-level-creator / ',super' / viewer) is stored in nc_users_v2.roles
  // and kept in sync by the portal's sync service after the user is created.
  // Project-role mapping from portal capability: viewer capability → viewer
  // (read-only), creator/super → creator. nc_users_v2.roles (org-level) is
  // synced separately after provisioning.
  const superCap = `${cfg.capabilityPrefix}nocodb-super`;
  const creatorCap = `${cfg.capabilityPrefix}nocodb-creator`;
  const roles = caps && (caps.includes(superCap) || caps.includes(creatorCap)) ? 'creator' : 'viewer';
  const r = await fetch(`${cfg.nocodbBase}/api/v1/db/meta/projects/${cfg.nocodbBaseId}/users`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'xc-token': cfg.nocodbAdminTok,
    },
    body: JSON.stringify({ email, roles }),
  });
  if (!r.ok && r.status !== 400) {
    const txt = await r.text().catch(() => '');
    return { ok: false, reason: 'invite_failed', status: r.status, body: txt.slice(0, 200) };
  }
  return { ok: true };
}

// Match against nc_users_v2 by canonical local-part (Gmail-safe). Returns the
// stored email verbatim so callers can hand it back to NocoDB's own APIs —
// NocoDB is strict about matching the exact stored spelling on some paths.
async function findUserByCanonical(email) {
  const pool = await getPool();
  const canon = canonicalizeEmail(email);
  const at = canon.lastIndexOf('@');
  const local = canon.slice(0, at);
  const domain = canon.slice(at + 1);
  if (domain === 'gmail.com') {
    const r = await pool.query(
      `SELECT id, email FROM nc_users_v2
        WHERE LOWER(REPLACE(SPLIT_PART(email, '@', 1), '.', '')) = $1
          AND LOWER(SPLIT_PART(email, '@', 2)) IN ('gmail.com','googlemail.com')
        ORDER BY (invite_token IS NULL) DESC, created_at ASC
        LIMIT 1`,
      [local]
    );
    return r.rowCount ? r.rows[0] : null;
  }
  const r = await pool.query(
    `SELECT id, email FROM nc_users_v2 WHERE LOWER(email) = LOWER($1) LIMIT 1`,
    [canon]
  );
  return r.rowCount ? r.rows[0] : null;
}

async function injectResetToken(userId) {
  const pool = await getPool();
  const token = crypto.randomBytes(24).toString('hex');
  const res = await pool.query(
    `UPDATE nc_users_v2
        SET reset_password_token = $1,
            reset_password_expires = NOW() + INTERVAL '5 minutes'
      WHERE id = $2
      RETURNING id`,
    [token, userId]
  );
  if (res.rowCount === 0) return { ok: false, reason: 'user_not_in_nocodb_db' };
  return { ok: true, token };
}

async function setPasswordViaResetToken(token, password) {
  const r = await fetch(
    `${cfg.nocodbBase}/api/v1/auth/password/reset/${encodeURIComponent(token)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    }
  );
  if (!r.ok) {
    const body = await r.text().catch(() => '');
    return { ok: false, status: r.status, body: body.slice(0, 200) };
  }
  return { ok: true };
}

// After a successful bridge sign-in, clear any stale NocoDB invite_token so
// the account isn't perpetually marked "pending invite". NocoDB sets this at
// invite time and normally clears it when the user follows the email-invite
// link and sets a password — but SSO users never do that, so the token lingers
// forever, which the admin UI surfaces as "unactivated" and breaks any code
// path that filters activated users.
async function clearInviteToken(userId) {
  try {
    const pool = await getPool();
    await pool.query(
      `UPDATE nc_users_v2 SET invite_token = NULL
        WHERE id = $1 AND invite_token IS NOT NULL`,
      [userId]
    );
  } catch (e) {
    console.warn('clearInviteToken failed:', e.message);
  }
}

// Mirror the user's NocoDB capability groups onto nc_users_v2.roles + the
// configured workspace's workspace_user.roles. The portal's sync service does
// the same job for users who already exist in nc_users_v2, but on first SSO
// the user is created here and the portal sync skipped them.
//
// Mapping:
//   <prefix>nocodb-super   → org='org-level-creator,super'  ws='workspace-level-owner'
//   <prefix>nocodb-creator → org='org-level-creator'        ws='workspace-level-creator'
//   <prefix>nocodb-viewer  → org='org-level-viewer'         ws='workspace-level-viewer'
function rolesFromCaps(caps) {
  const set = new Set();
  for (const cap of caps || []) {
    const c = String(cap).trim().toLowerCase();
    if (c.startsWith(cfg.capabilityPrefix)) {
      set.add(c.slice(cfg.capabilityPrefix.length));
    }
  }
  if (set.has('nocodb-super'))
    return { org: 'org-level-creator,super', ws: 'workspace-level-owner' };
  if (set.has('nocodb-creator'))
    return { org: 'org-level-creator', ws: 'workspace-level-creator' };
  return { org: 'org-level-viewer', ws: 'workspace-level-viewer' };
}

async function syncOrgRole(userId, caps) {
  const { org, ws } = rolesFromCaps(caps);
  try {
    const pool = await getPool();
    await pool.query(
      `UPDATE nc_users_v2 SET roles = $1
        WHERE id = $2 AND (roles IS DISTINCT FROM $1)`,
      [org, userId]
    );
    if (cfg.nocodbWorkspaceId) {
      await pool.query(
        `INSERT INTO workspace_user (fk_workspace_id, fk_user_id, roles, invite_accepted, created_at, updated_at)
         VALUES ($1, $2, $3, true, now(), now())
         ON CONFLICT (fk_workspace_id, fk_user_id)
         DO UPDATE SET roles = EXCLUDED.roles, invite_accepted = true, updated_at = now()
                   WHERE workspace_user.roles IS DISTINCT FROM EXCLUDED.roles`,
        [cfg.nocodbWorkspaceId, userId, ws]
      );
    }
  } catch (e) {
    console.warn('syncOrgRole failed (non-fatal):', e.message);
  }
}

async function ensureSignedIn(rawEmail, caps) {
  // canon is our stable identity key; storedEmail is whatever the DB row
  // actually holds (may still have dots). NocoDB's own APIs canonicalize
  // internally on some endpoints, but we pass the stored form to avoid
  // surprises and to match what the user sees in the UI.
  const canon = canonicalizeEmail(rawEmail);
  const password = deterministicPassword(canon);

  const existing = await findUserByCanonical(canon);
  const emailForApi = existing ? existing.email : canon;

  let s = await signin(emailForApi, password);
  if (s.ok) {
    if (existing) {
      await clearInviteToken(existing.id);
      await syncOrgRole(existing.id, caps);
    }
    return { ok: true, token: s.token, path: 'direct-signin', upstreamCookies: s.setCookies };
  }

  // Sign-in failed. If the user isn't in nc_users_v2 at all, provision via
  // admin-API invite. Skip the invite if they're already present — the
  // endpoint can still dispatch a "you've been invited" email even when it
  // ultimately rejects the duplicate, and we never want that for an
  // existing user.
  if (!existing) {
    const inv = await inviteUser(canon, caps);
    if (!inv.ok && inv.reason !== 'admin_api_not_configured') {
      console.warn('invite step warned:', inv);
    }
  }

  // Re-resolve to get the user id (either freshly invited or pre-existing).
  const row = existing || (await findUserByCanonical(canon));
  if (!row) return { ok: false, reason: 'user_not_found_after_invite' };

  const reset = await injectResetToken(row.id);
  if (!reset.ok) return { ok: false, reason: 'reset_token_inject_failed', detail: reset.reason };

  const setPw = await setPasswordViaResetToken(reset.token, password);
  if (!setPw.ok) return { ok: false, reason: 'reset_password_endpoint_failed', detail: setPw };

  s = await signin(row.email, password);
  if (!s.ok) return { ok: false, reason: 'signin_after_reset_failed', detail: s.body };
  await clearInviteToken(row.id);
  await syncOrgRole(row.id, caps);
  return { ok: true, token: s.token, path: 'reset-and-signin', upstreamCookies: s.setCookies };
}

// Landing paths whose first segment is not a workspace id. Each one boots the
// SPA into a workspace lookup that cannot succeed, so they all resolve to the
// canonical home instead of being passed through.
const NOCODB_HOMELESS_ENTRY = new Set([
  '/nocodb',
  '/nocodb/',
  '/nocodb/dashboard',
  '/nocodb/dashboard/',
]);

export function safeNocodbNext(next, home = cfg.nocodbHome) {
  if (typeof next !== 'string' || next.startsWith('//')) return home;

  // Two shapes are legitimate: the historical subpath (bookmarks, portal
  // tiles, the SSO return cookie) and the workspace-rooted path the SPA
  // canonicalises itself to and nginx already proxies.
  const isSubpath = next.startsWith('/nocodb/');
  const isWorkspaceRooted =
    next === home ||
    next.startsWith(`${home}/`) ||
    next.startsWith(`${home.split('/').slice(0, 2).join('/')}/`);
  if (!isSubpath && !isWorkspaceRooted) return home;

  if (NOCODB_HOMELESS_ENTRY.has(next)) return home;

  return next.replace(/[^A-Za-z0-9._~!$&'()*+,;=:@/?-]/g, '');
}

function htmlBody(token, next, isRecovery = false) {
  // The NocoDB SPA looks for `xc-auth-token` in localStorage on bootstrap;
  // setting it server-side via the inline script is the only way to skip
  // the SPA's own login form on the first visit per session.
  //
  // Defensive state reset: users with lingering tokens from before a
  // token_version rotation (e.g. a password change, or the bridge's
  // post-signin reset path) carry a stale xc-auth-token that NocoDB will
  // reject with "Token Expired" on every API call. The SPA's handling of
  // that state is to show its own login form, where the user then types an
  // old manual password and hits "invalid credentials". Clearing all
  // xc-auth / nc-prefixed state from localStorage + sessionStorage before
  // we write the fresh token makes this flow idempotent: whatever cached
  // identity the browser had, it's replaced atomically.
  const safeNext = safeNocodbNext(next);
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Signing you in to NocoDB...</title></head>
<body style="font-family:sans-serif;background:#0b0b0e;color:#eee;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:1.5rem;box-sizing:border-box;">
<div id="signing">
<p>Signing you in to NocoDB...</p>
<p style="font-size:0.85em;opacity:0.6;">Auto-redirecting in a moment. <a href="${safeNext}" style="color:#7aa">Click here</a> if you aren't redirected.</p>
</div>
<div id="blocked" style="display:none;max-width:34rem;line-height:1.5;">
<h2 style="margin:0 0 0.75rem;">Your browser is blocking the NocoDB sign-in</h2>
<p>We signed you in, but this page needs to store a small sign-in token in your
browser and your browser wouldn't let it. That is what happens with a
private / incognito window, Brave "Shields", or a strict privacy extension —
and without it NocoDB shows its own login screen where your portal password
will not work.</p>
<p style="margin:0 0 0.4rem;"><strong>To get in:</strong></p>
<ul style="margin:0 0 1rem;padding-left:1.2rem;">
<li>Open the site in a <strong>normal (non-private) window</strong>, and</li>
<li>turn off <strong>Brave Shields</strong> for this site (or pause a privacy/ad-block extension), then</li>
<li>click <strong>Database</strong> in the member portal again.</li>
</ul>
<p style="font-size:0.85em;opacity:0.7;">Still stuck after that? Contact your administrator and mention "NocoDB sign-in blocked by browser storage" — this exact screen — and we'll sort it.</p>
</div>
<div id="skewed" style="display:none;max-width:34rem;line-height:1.5;">
<h2 style="margin:0 0 0.75rem;">This device's clock is wrong</h2>
<p>We signed you in successfully, but your device's clock is <strong id="skew-amount">off</strong>,
and NocoDB checks whether your sign-in has expired using <em>this device's</em> clock rather than
ours. Against a clock that far off, the sign-in we just issued already looks expired, so NocoDB
would send you straight to its own login screen — where your portal password does not work.</p>
<p style="margin:0 0 0.4rem;"><strong>To get in:</strong></p>
<ul style="margin:0 0 1rem;padding-left:1.2rem;">
<li>Open your device's date &amp; time settings and turn on <strong>set time automatically</strong>
(and <strong>set time zone automatically</strong>), then</li>
<li>confirm the clock is right at <a href="https://time.is" style="color:#7aa">time.is</a>, then</li>
<li>click <strong>Database</strong> in the member portal again.</li>
</ul>
<p style="font-size:0.85em;opacity:0.7;">On a VPN? Some corporate VPNs block the time-sync service
(NTP), which leaves a wrong clock uncorrected. If the clock will not hold, disconnect the VPN
briefly, let it sync, then reconnect. Still stuck? Contact your administrator and mention
"NocoDB device clock skew" — this exact screen — and we'll sort it.</p>
</div>
<script>
  var TOKEN = ${JSON.stringify(token)};
  var NEXT = ${JSON.stringify(safeNext)};
  // This page was generated at this server instant. Comparing it against the
  // browser's Date.now() measures the device's absolute clock error — the
  // handoff itself is sub-second, so anything large is real skew, not transit.
  var SERVER_NOW = ${JSON.stringify(Date.now())};
  var HANDOFF_AT_KEY = 'commons-nocodb-sso-handoff-at';
  var RECOVER_COUNT_KEY = 'commons-nocodb-sso-recover-count';
  // A cold NocoDB bundle took ~118s merely to begin SPA initialization at
  // 350kbps + 500ms latency. Five minutes covers that supported slow path;
  // success clears the marker immediately, so it does not widen logout scope.
  var HANDOFF_WINDOW_MS = 300000;
  var IS_RECOVERY = ${JSON.stringify(isRecovery)};
  var wrote = false;
  try {
    // Purge stale NocoDB identity from previous sessions so a bumped
    // token_version doesn't leave the SPA stuck on its login form.
    for (var i = localStorage.length - 1; i >= 0; i--) {
      var k = localStorage.key(i);
      if (k && (k.indexOf('xc-') === 0 || k.indexOf('nc-') === 0 || k.indexOf('nocodb') === 0)) {
        localStorage.removeItem(k);
      }
    }
    for (var j = sessionStorage.length - 1; j >= 0; j--) {
      var sk = sessionStorage.key(j);
      if (sk && (sk.indexOf('xc-') === 0 || sk.indexOf('nc-') === 0 || sk.indexOf('nocodb') === 0)) {
        sessionStorage.removeItem(sk);
      }
    }
    // NocoDB >=0.300 renamed the SPA's localStorage key from 'xc-auth-token'
    // to 'xc-token'. Writing both keeps backwards-compat with older builds
    // and insulates us from the next rename — only cost is two extra string
    // entries in localStorage, and either key being stale is harmless after
    // the purge above.
    localStorage.setItem('xc-token', TOKEN);
    localStorage.setItem('xc-auth-token', TOKEN);
    // Some NocoDB builds read the SPA's auth token from the persisted
    // 'nocodb-gui-v2' state object ('.token'), NOT the standalone
    // xc-token / xc-auth-token keys above. Without this the SPA boots with a
    // null token and drops the freshly-SSO'd user on its own /signin form
    // (where their portal password fails — SSO users have no NocoDB password).
    // The purge above already removed any prior copy, so seed a fresh object;
    // Pinia hydrates an authenticated session from it on first paint.
    try {
      var _gv = JSON.parse(localStorage.getItem('nocodb-gui-v2') || '{}');
      _gv.token = TOKEN;
      localStorage.setItem('nocodb-gui-v2', JSON.stringify(_gv));
    } catch (_e) {
      localStorage.setItem('nocodb-gui-v2', JSON.stringify({ token: TOKEN }));
    }
    // Mark this tab as being in an active SSO handoff. The nginx-injected SPA
    // guard uses this short-lived marker to distinguish NocoDB's slow-boot
    // token race from a deliberate logout. Keep the retry counter across a
    // recovery handoff, but reset it for a genuinely new Database click.
    // These keys intentionally do not begin with xc-, nc-, or nocodb: the
    // targeted purge above must not reset the bounded retry count and create
    // an infinite redirect loop.
    var previousHandoffAt = Number(sessionStorage.getItem(HANDOFF_AT_KEY));
    if (!IS_RECOVERY
      || !Number.isFinite(previousHandoffAt)
      || Date.now() - previousHandoffAt >= HANDOFF_WINDOW_MS
      || Date.now() < previousHandoffAt) {
      sessionStorage.removeItem(RECOVER_COUNT_KEY);
    }
    var handoffAt = String(Date.now());
    sessionStorage.setItem(HANDOFF_AT_KEY, handoffAt);
    // Verify the write actually persisted. A private window (localStorage
    // quota 0), Brave Shields, or a privacy extension can make setItem throw
    // OR silently no-op — the old code swallowed that and redirected anyway,
    // stranding the user on NocoDB's /signin with a valid cookie but no SPA
    // token. Read back the ONE key the SPA actually boots from and confirm
    // it round-trips.
    var back = JSON.parse(localStorage.getItem('nocodb-gui-v2') || '{}');
    wrote = back && back.token === TOKEN
      && localStorage.getItem('xc-token') === TOKEN
      && localStorage.getItem('xc-auth-token') === TOKEN
      && sessionStorage.getItem(HANDOFF_AT_KEY) === handoffAt;
  } catch (e) { wrote = false; }
  // NocoDB's own signedIn getter gates its router on
  // jwtPayload.exp > Date.now()/1000 -- the DEVICE's clock, strict, with no
  // tolerance. A device clock far enough ahead makes every token we mint look
  // already-expired in the browser, so the SPA bounces to its own /signin
  // while the server happily answers 200 to /auth/user/me and
  // /auth/token/refresh. Retrying cannot help: each fresh token is born
  // expired too. Ask NocoDB's exact question here, before the handoff, and
  // explain rather than redirect into that dead end.
  //
  // Deriving the check from the token's own exp means there is no arbitrary
  // threshold and no false positives: a skew small enough to still leave the
  // token valid on arrival is a skew that does not break anything.
  function tokenLooksExpiredLocally() {
    try {
      var part = String(TOKEN).split('.')[1];
      if (!part) return false;
      var b64 = part.replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      var exp = JSON.parse(atob(b64)).exp;
      if (typeof exp !== 'number' || !isFinite(exp)) return false;
      // Require the token to still be valid a minute out: it has to survive the
      // redirect and the SPA's boot, not merely this instant.
      return !(exp > (Date.now() / 1000) + 60);
    } catch (e) {
      // Undecodable token: fall through to the existing behaviour rather than
      // inventing a failure. This page is on the critical path for every user.
      return false;
    }
  }
  function describeSkew() {
    var ms = Date.now() - SERVER_NOW;
    var mins = Math.round(Math.abs(ms) / 60000);
    var h = Math.floor(mins / 60), m = mins % 60;
    var parts = [];
    if (h) parts.push(h + (h === 1 ? ' hour' : ' hours'));
    if (m || !h) parts.push(m + (m === 1 ? ' minute' : ' minutes'));
    return parts.join(' ') + ' ' + (ms >= 0 ? 'ahead of' : 'behind') + ' the real time';
  }
  var skewed = false;
  if (wrote) {
    try {
      if (tokenLooksExpiredLocally()) {
        document.getElementById('skew-amount').textContent = describeSkew();
        document.getElementById('signing').style.display = 'none';
        document.getElementById('skewed').style.display = 'block';
        skewed = true;
      }
    } catch (e) { skewed = false; }
  }
  if (wrote && !skewed) {
    // 250ms gives Safari/Firefox enough time to commit the localStorage
    // write before the navigation unloads the page. 100ms was occasionally
    // racing on cold tabs under heavy load.
    setTimeout(function(){ window.location.replace(NEXT); }, 250);
  } else if (!wrote) {
    // Storage is blocked: redirecting would only dump the user on /signin.
    // Show them why and what to do instead.
    document.getElementById('signing').style.display = 'none';
    document.getElementById('blocked').style.display = 'block';
  }
</script>
</body></html>`;
}

function errorBody(reason, detail) {
  const text = JSON.stringify({ reason, detail }, null, 2).replace(/[<>]/g, '');
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>NocoDB SSO error</title></head>
<body style="font-family:sans-serif;padding:2rem;">
<h2>Couldn't auto-sign you into NocoDB</h2>
<p>You can still open NocoDB at <a href="/nocodb/">/nocodb/</a>.</p>
<p><a href="javascript:history.back()">Try again</a></p>
<details><summary>Technical details</summary><pre>${text}</pre></details>
</body></html>`;
}

function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]
  );
}

// ---- Identity binding -------------------------------------------------------
// BEGIN BINDING
//
// nc_xc_auth is a bearer credential for whoever minted it, and nginx injects it
// as `xc-auth` on every NocoDB call without asking who is logged in to the
// portal now. On a shared computer, member B signing in after member A (whose
// 24h nc_xc_auth is still in the browser) was handed A's NocoDB session by any
// direct /nocodb/... bookmark that bypassed this bridge. Equally, after A's
// portal logout the cookie stayed usable because nothing re-checked Authelia.
//
// The fix is to bind the session to the forward-auth identity on EVERY request:
// at mint time we also set `commons_nc_sub` = HMAC(secret, canonical email), and
// nginx sends each NocoDB request through GET /verify, which asks Authelia who
// the browser is now and demands the tag match. Mismatch or dead Authelia
// session => 401 => nginx sends navigations back through the bridge, which
// re-mints for the CURRENT user (and purges the old SPA state).
const BIND_COOKIE = 'commons_nc_sub';
const SESSION_COOKIE = 'nc_xc_auth';

function bindTag(email) {
  return crypto
    .createHmac('sha256', cfg.ssoSecret)
    .update(`bind:${canonicalizeEmail(email)}`)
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

// Returns the HTTP status to give nginx's auth_request: 204 allow, 401 re-bridge.
// A thrown error (Authelia unreachable) becomes 503 in the caller: fail closed.
async function verifyBinding(headers, fetchFn = fetch) {
  const cookies = headers.cookie || '';
  // Nothing to bind: with no session cookie nginx sends no xc-auth, and NocoDB
  // answers as a guest. (Static assets and the sign-in screen pass through.)
  if (!readCookie(cookies, SESSION_COOKIE)) return 204;

  const original = new URL(cfg.authzOriginalUrl);
  const r = await fetchFn(cfg.autheliaAuthzUrl, {
    headers: {
      Cookie: cookies,
      'X-Original-Method': 'GET',
      'X-Original-URL': cfg.authzOriginalUrl,
      'X-Forwarded-Method': 'GET',
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': original.host,
      'X-Forwarded-URI': original.pathname,
      'X-Forwarded-For': String(headers['x-real-ip'] || '127.0.0.1'),
    },
    redirect: 'manual',
  });
  if (r.status !== 200) return 401;
  const email = r.headers.get('remote-email');
  if (!email) return 401;
  return tagsEqual(readCookie(cookies, BIND_COOKIE), bindTag(email)) ? 204 : 401;
}
// END BINDING

export function createServer() {
  return http.createServer(async (req, res) => {
    // Health
    if (req.url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('ok\n');
    }

    // nginx auth_request subrequest (location = /_nocodb_bind). Reached over
    // loopback only, with the browser's Cookie header passed through.
    if (req.url === '/verify') {
      try {
        const status = await verifyBinding(req.headers);
        res.writeHead(status, { 'Cache-Control': 'no-store' });
      } catch (err) {
        console.error('bind verify failed:', String((err && err.message) || err));
        res.writeHead(503, { 'Cache-Control': 'no-store' });
      }
      return res.end();
    }

    // Identity comes from nginx forward-auth (Remote-Email / Remote-User
    // injected via auth_request_set + proxy_set_header). Only those exact names:
    // nginx drops a client-sent Remote-* header because it sets that name itself,
    // but it passes X-Remote-* through untouched, so reading them let any
    // signed-in user with no groups claim the super capability.
    const email = req.headers['remote-email'];
    const groupsRaw = req.headers['remote-groups'] || '';

    if (!email) {
      res.writeHead(401, { 'Content-Type': 'text/plain' });
      return res.end(
        'No identity headers; this endpoint must be reached via nginx forward-auth.\n'
      );
    }

    // NocoDB access is strictly capability-gated. A user must hold the
    // creator, super, or viewer capability (granted via the portal's
    // Permissions Manager) to provision a NocoDB session at all. Existing
    // users without those caps get a friendly 403 and are told how to ask.
    // Remote-Groups is a comma-separated list of directory group CNs.
    const groups = String(groupsRaw)
      .split(',')
      .map(g => g.trim().toLowerCase())
      .filter(Boolean);
    const capPrefix = cfg.capabilityPrefix;
    const capViewer = `${capPrefix}nocodb-viewer`;
    const capCreator = `${capPrefix}nocodb-creator`;
    const capSuper = `${capPrefix}nocodb-super`;
    const hasNocodbCap =
      groups.includes(capCreator) || groups.includes(capSuper) || groups.includes(capViewer);
    if (!hasNocodbCap) {
      console.log(
        JSON.stringify({
          at: new Date().toISOString(),
          subject: auditSubject(email),
          blocked: `no-${capPrefix}nocodb-*`,
        })
      );
      res.writeHead(403, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      return res.end(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>NocoDB access not granted</title></head>
<body style="font-family:sans-serif;background:#0b0b0e;color:#eee;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
<div style="max-width:540px;padding:2rem;line-height:1.55;">
  <h2 style="margin-top:0;">NocoDB access hasn't been granted to your account.</h2>
  <p>NocoDB is gated by the <code>${escapeHtml(capViewer)}</code>, <code>${escapeHtml(capCreator)}</code>, or <code>${escapeHtml(capSuper)}</code> capability. Ask an administrator (group <code>${escapeHtml(cfg.adminGroup)}</code>) to grant one of those in the portal's <a style="color:#7aa" href="${escapeHtml(cfg.portalUrl)}/admin/permissions-manager">Permissions Manager</a>.</p>
  <p style="font-size:0.85em;opacity:0.6;">Signed in as ${escapeHtml(email)}. Once the capability is granted, come back to this URL and you'll be signed in automatically.</p>
</div></body></html>`);
    }

    const url = new URL(req.url, `http://${req.headers.host || 'x'}`);
    const next = url.searchParams.get('next') || cfg.defaultNext;
    const isRecovery = url.searchParams.get('recover') === '1';

    try {
      const r = await ensureSignedIn(String(email).toLowerCase().trim(), groups);
      if (!r.ok) {
        res.writeHead(502, { 'Content-Type': 'text/html' });
        return res.end(errorBody(r.reason, r.detail));
      }

      const sessionCookie = (name, value) =>
        [
          `${name}=${value}`,
          `Path=/`,
          `Domain=${cfg.cookieDomain}`,
          `Max-Age=86400`,
          `HttpOnly`,
          cfg.cookieSecure ? 'Secure' : null,
          `SameSite=Lax`,
        ]
          .filter(Boolean)
          .join('; ');
      const ncXcAuth = sessionCookie(SESSION_COOKIE, r.token);
      const ncBind = sessionCookie(BIND_COOKIE, bindTag(email));

      // Forward NocoDB's own Set-Cookie headers (notably refresh_token) so the
      // SPA's /auth/token/refresh bootstrap call has what it needs.
      //
      // Emit them HOST-ONLY: strip any Domain attribute and add none. NocoDB's
      // /auth/token/refresh is single-use — it consumes the refresh_token and
      // re-issues a rotated one — and its own Set-Cookie carries NO Domain, so
      // the replacement lands host-only. Planting ours domain-scoped therefore
      // created a *second, distinct* cookie record (cookie identity is the
      // name/domain/path triple, and only the domain differed). The browser
      // then sent both, RFC 6265 §5.4 orders equal-path cookies oldest-first so
      // our now-consumed one led, Express's `req.cookies.refresh_token` took
      // that first value, and the refresh 400'd. The SPA reads 400 as "signed
      // out", wipes its token and client-routes to /signin — where an SSO user
      // has no password to give and is stranded.
      //
      // Matching NocoDB's own host-only scoping makes the rotation OVERWRITE
      // our cookie instead of shadowing it. The staleExpiries below still clear
      // the legacy domain-scoped twin, so existing browsers heal on their next
      // SSO rather than needing a manual cookie wipe.
      const upstreamCookies = (r.upstreamCookies || []).map(c =>
        c.replace(/;\s*Domain=[^;]*/i, '')
      );

      // Expire every NocoDB-owned session cookie a *previous* login left behind
      // before we set the fresh ones. The SPA will, on boot, honour a stale
      // refreshToken / nc_token from an earlier session over the token we just
      // seeded — it silently drops our access token and falls back to its own
      // /signin form. Clearing localStorage (above) isn't enough because these
      // are HttpOnly cookies JS can't touch; only the server can expire them.
      // We DON'T touch the Authelia session cookie, so portal SSO stays intact.
      // Expiries go first; the fresh nc_xc_auth + forwarded refresh_token below
      // share the same name/path and therefore win (later Set-Cookie replaces
      // earlier for the same key). Never expire the camelCase `refreshToken`
      // cookie: that belongs to the member portal on this shared origin, and
      // deleting it forces admins to re-authenticate after opening NocoDB.
      const expireCookie = (name, path, domainScoped = true) =>
        [
          `${name}=`,
          `Path=${path}`,
          domainScoped ? `Domain=${cfg.cookieDomain}` : null,
          `Max-Age=0`,
          `HttpOnly`,
          cfg.cookieSecure ? 'Secure' : null,
          `SameSite=Lax`,
        ]
          .filter(Boolean)
          .join('; ');
      // A stale session cookie survives along TWO independent axes, and a
      // leftover on EITHER one shadows the fresh token we set at
      // (name, Domain=…, Path=/):
      //
      //   scope: a domain-scoped cookie record and a host-only record are
      //          distinct cookies with the same name.
      //   path:  `$cookie_nc_xc_auth` in nginx (the header we inject as
      //          `xc-auth` on every NocoDB data call) returns the FIRST
      //          nc_xc_auth the browser sends, and RFC 6265 §5.4 sends
      //          longer-Path cookies first. A leftover nc_xc_auth at Path=/api
      //          or /nocodb therefore OUTRANKS our Path=/ one on an /api/v1/*
      //          or /nocodb/* request — nginx forwards the stale token, NocoDB
      //          answers 401/guest, and the SPA client-routes to its own /signin.
      //
      // Expiring only Path=/ (as before) closed the scope axis for the root
      // path but left the path axis open. Clear every (name × path × scope) a
      // prior build could have planted so exactly one record — ours — can ever
      // win. Paths are the union of what NocoDB and past bridge builds have
      // used: nc_xc_auth is bridge-owned (historically Path=/, but a deeper
      // leftover must not be trusted), nc_token is NocoDB's own (Path=/api),
      // refresh_token rides Path=/. An expiry must match the exact Path the
      // stale cookie was set with, so we sweep the superset. We only touch
      // snake_case NocoDB cookies — never the portal's camelCase `refreshToken`
      // on this shared origin, and never the Authelia session cookie.
      const STALE_COOKIE_PATHS = {
        nc_xc_auth: ['/', '/api', '/nocodb', '/dashboard'],
        commons_nc_sub: ['/'],
        nc_token: ['/', '/api'],
        refresh_token: ['/', '/api'],
      };
      const staleExpiries = Object.entries(STALE_COOKIE_PATHS).flatMap(([name, paths]) =>
        paths.flatMap(path => [expireCookie(name, path, true), expireCookie(name, path, false)])
      );

      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        // Do not add Clear-Site-Data here: this bridge shares the portal origin,
        // so "storage" would erase the portal's sessionStorage credentials.
        // htmlBody already removes only NocoDB-prefixed browser state above.
        'Set-Cookie': [...staleExpiries, ncXcAuth, ncBind, ...upstreamCookies],
      });
      res.end(htmlBody(r.token, next, isRecovery));
      // The portal builds this URL as ...&handoff=${Date.now()}, so comparing
      // it to our own clock measures the device's absolute clock error for
      // free — no beacon, no client round-trip. This is the signal that catches
      // a fast browser clock: every token we minted is born expired against
      // NocoDB's client-side exp check while the server keeps answering 200.
      //
      // Advisory only: a reloaded or bookmarked URL carries a stale handoff and
      // reads as negative skew, so treat sustained POSITIVE skew as the signal
      // and never gate anything on this value. The authoritative check is in
      // htmlBody, which reads the token's own exp against the live device clock.
      let clockSkewMs = null;
      const handoffRaw = Number(url.searchParams.get('handoff'));
      if (Number.isFinite(handoffRaw) && handoffRaw > 0) {
        clockSkewMs = handoffRaw - Date.now();
      }
      console.log(
        JSON.stringify({
          at: new Date().toISOString(),
          subject: auditSubject(email),
          path: r.path,
          ...(clockSkewMs !== null ? { clockSkewMs } : {}),
        })
      );
    } catch (err) {
      console.error('bridge error:', err);
      res.writeHead(500, { 'Content-Type': 'text/html' });
      res.end(errorBody('exception', String((err && err.message) || err).slice(0, 300)));
    }
  });
}

export async function main() {
  const errors = validateConfig(cfg);
  if (errors.length) {
    for (const e of errors) console.error(`FATAL: ${e}`);
    process.exit(1);
  }
  const server = createServer();
  server.listen(cfg.port, cfg.host, () => {
    console.log(`commons-nocodb-sso listening on ${cfg.host}:${cfg.port}`);
  });
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
  process.on('SIGINT', () => server.close(() => process.exit(0)));
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main();
}
