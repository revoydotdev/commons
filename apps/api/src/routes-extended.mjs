/**
 * Commons Extended API Routes — auth/SSO, webmail, listserv fanout, and forum status.
 *
 * The router composes with `createCommonsApp`: it returns a callable handler that
 * answers the extended `/api/*` routes and resolves to `true` when a request was
 * handled (or `false` so the caller can delegate to the core app). The handler is
 * also exposed as `.handler`.
 *
 * @license AGPL-3.0-or-later
 * Copyright SL Revoy / Commons contributors
 */

const MAX_BODY_BYTES = 1024 * 1024;
const TOKEN_FIELDS = [
  'accessToken',
  'refreshToken',
  'idToken',
  'tokenType',
  'expiresIn',
  'expiresAt',
  'accessExpiresAt',
  'refreshExpiresAt',
];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function httpError(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function errorStatus(error) {
  if (error && Number.isInteger(error.status) && error.status >= 400 && error.status < 600) {
    return error.status;
  }
  if (error && Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode < 600) {
    return error.statusCode;
  }
  if (error && (error.name === 'ValidationError' || error.name === 'BadRequestError' || error.name === 'TypeError')) {
    return 400;
  }
  if (error && (error.name === 'UnauthorizedError' || error.code === 'UNAUTHORIZED' || error.code === 'UNAUTHENTICATED')) {
    return 401;
  }
  if (error && (error.name === 'ForbiddenError' || error.code === 'FORBIDDEN')) {
    return 403;
  }
  if (error && (error.name === 'NotFoundError' || error.code === 'NOT_FOUND')) {
    return 404;
  }
  if (error && (error.name === 'ConflictError' || error.code === 'CONFLICT')) {
    return 409;
  }
  return 500;
}

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body === undefined ? null : body);
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    ...extraHeaders,
  };
  res.writeHead(status, headers);
  res.end(payload);
}

function methodNotAllowed(res, allowed) {
  sendJson(
    res,
    405,
    { error: 'method_not_allowed', allowed },
    { allow: allowed.join(', ') },
  );
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let settled = false;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        finish(reject, httpError(413, 'PAYLOAD_TOO_LARGE', 'request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (size === 0) {
        finish(resolve, {});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!isPlainObject(parsed)) {
          finish(reject, httpError(400, 'INVALID_BODY', 'request body must be a JSON object'));
          return;
        }
        finish(resolve, parsed);
      } catch {
        finish(reject, httpError(400, 'INVALID_JSON', 'request body is not valid JSON'));
      }
    });
    req.on('error', (error) => finish(reject, error));
  });
}

function serializeCookieOptions(name, value, options) {
  const attrs = [`${name}=${value === undefined || value === null ? '' : String(value)}`];
  if (!isPlainObject(options)) {
    if (typeof options === 'string' && options.trim()) attrs.push(options.trim());
    return attrs.join('; ');
  }
  if (options.path) attrs.push(`Path=${options.path}`);
  if (options.domain) attrs.push(`Domain=${options.domain}`);
  if (options.maxAge !== undefined && options.maxAge !== null) attrs.push(`Max-Age=${Math.floor(Number(options.maxAge))}`);
  if (options.expires !== undefined && options.expires !== null) {
    const date = options.expires instanceof Date ? options.expires : new Date(options.expires);
    if (!Number.isNaN(date.getTime())) attrs.push(`Expires=${date.toUTCString()}`);
  }
  if (options.httpOnly) attrs.push('HttpOnly');
  if (options.secure) attrs.push('Secure');
  if (options.sameSite !== undefined && options.sameSite !== null && options.sameSite !== false) {
    const raw = String(options.sameSite).toLowerCase();
    const mapped = raw === 'strict' ? 'Strict' : raw === 'none' ? 'None' : raw === 'lax' ? 'Lax' : String(options.sameSite);
    attrs.push(`SameSite=${mapped}`);
  }
  if (options.priority) attrs.push(`Priority=${options.priority}`);
  if (options.partitioned) attrs.push('Partitioned');
  if (options.attributes !== undefined) {
    const extra = options.attributes;
    if (typeof extra === 'string' && extra.trim()) attrs.push(extra.trim());
    else if (isPlainObject(extra)) {
      for (const [key, val] of Object.entries(extra)) {
        if (val === true) attrs.push(key);
        else if (val !== false && val !== undefined && val !== null) attrs.push(`${key}=${val}`);
      }
    }
  }
  return attrs.join('; ');
}

function serializeCookieObject(cookie, forcedName) {
  if (cookie && typeof cookie === 'object' && typeof cookie.toString === 'function' && cookie.toString !== Object.prototype.toString) {
    const text = String(cookie);
    if (text.includes('=') && !text.startsWith('[object')) return [text];
  }
  if (typeof cookie === 'string') return [cookie];
  if (!isPlainObject(cookie)) return [];
  const name = cookie.name ?? cookie.key ?? forcedName;
  if (typeof name !== 'string' || !name) return [];
  const value = cookie.value ?? cookie.val ?? '';
  const rest = {};
  for (const [key, val] of Object.entries(cookie)) {
    if (['name', 'key', 'value', 'val', 'options', 'attributes'].includes(key)) continue;
    rest[key] = val;
  }
  const options = {
    ...rest,
    ...(isPlainObject(cookie.options) ? cookie.options : {}),
    ...(isPlainObject(cookie.attrs) && !isPlainObject(cookie.attributes) ? { attributes: cookie.attrs } : {}),
  };
  if (cookie.attributes !== undefined && options.attributes === undefined) options.attributes = cookie.attributes;
  return [serializeCookieOptions(name, value, options)];
}

function collectCookieHeaders(raw) {
  if (raw === undefined || raw === null) return [];
  if (typeof raw === 'string') return [raw];
  if (Array.isArray(raw)) return raw.flatMap((item) => collectCookieHeaders(item));
  if (!isPlainObject(raw)) return [];
  if (typeof raw.name === 'string' && 'value' in raw) return serializeCookieObject(raw);
  for (const key of [
    'cookies',
    'setCookie',
    'setCookies',
    'setCookieHeaders',
    'set-cookie',
    'set_cookie',
    'cookieHeaders',
    'headers',
    'items',
  ]) {
    if (raw[key] !== undefined) return collectCookieHeaders(raw[key]);
  }
  const headers = [];
  for (const [name, value] of Object.entries(raw)) {
    if (isPlainObject(value)) headers.push(...serializeCookieObject(value, name));
    else if (typeof value === 'string' || typeof value === 'number') {
      headers.push(...serializeCookieObject({ name, value: String(value) }));
    }
  }
  return headers;
}

async function buildCookies(auth, tokens) {
  if (typeof auth.buildSessionCookies !== 'function') return [];
  const raw = await auth.buildSessionCookies(tokens);
  return collectCookieHeaders(raw);
}

function pickTokens(result) {
  if (!isPlainObject(result)) return result;
  if (isPlainObject(result.tokens)) return result.tokens;
  if (isPlainObject(result.session) && (Object.keys(result.session).some((k) => TOKEN_FIELDS.includes(k)) || isPlainObject(result.session.tokens))) {
    return isPlainObject(result.session.tokens) ? result.session.tokens : result.session;
  }
  if (isPlainObject(result.tokenSet)) return result.tokenSet;
  if (isPlainObject(result.bundle)) return result.bundle;
  return result;
}

function isAuthFailure(result) {
  if (result === null || result === undefined || result === false) return true;
  if (!isPlainObject(result)) return false;
  if (result.ok === false || result.authenticated === false || result.success === false) return true;
  if (result.error && !result.user && !result.profile && !result.tokens && !result.accessToken && !result.refreshToken) {
    return true;
  }
  return false;
}

function authPayload(result, tokens) {
  if (!isPlainObject(result)) {
    return { ok: true, ...(isPlainObject(tokens) ? { tokens } : {}) };
  }
  const payload = { ...result, ok: true };
  if (isPlainObject(tokens)) {
    payload.tokens = tokens;
    for (const field of TOKEN_FIELDS) {
      if (payload[field] === undefined && tokens[field] !== undefined) payload[field] = tokens[field];
    }
  }
  const user = result.user ?? result.profile ?? result.member ?? result.principal ?? null;
  if (user !== null && payload.user === undefined) payload.user = user;
  return payload;
}

function parseCookieHeader(header) {
  const map = new Map();
  if (typeof header !== 'string' || !header.trim()) return map;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) map.set(name, value);
  }
  return map;
}

function refreshTokenFromCookie(req) {
  const cookies = parseCookieHeader(req.headers?.cookie);
  for (const [name, value] of cookies) {
    if (/refresh/i.test(name) && value) return decodeURIComponentSafe(value);
  }
  return undefined;
}

function decodeURIComponentSafe(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function forwardAuthHeaders(headers = {}) {
  const view = { ...headers };
  for (const name of [
    'remote-email',
    'remote-user',
    'remote-name',
    'remote-groups',
    'x-forwarded-email',
    'x-forwarded-user',
    'x-forwarded-preferred-username',
    'x-forwarded-groups',
  ]) {
    const canonical = name
      .split('-')
      .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part))
      .join('-');
    if (view[name] !== undefined && view[canonical] === undefined) view[canonical] = view[name];
  }
  return view;
}

function normalizeSessionResult(result) {
  if (result === null || result === undefined || result === false) return null;
  if (typeof result === 'string') return result.trim() ? { email: result.trim() } : null;
  if (result === true) return {};
  if (!isPlainObject(result)) return null;
  if (result.authenticated === false || result.ok === false || result.authorized === false) return null;
  if (!result.authenticated && !result.user && !result.profile && !result.email && !result.username && !result.member) {
    const meaningful = Object.keys(result).some((key) => !['ok', 'authenticated', 'authorized'].includes(key));
    if (!meaningful && !result.authenticated && !result.ok) return null;
  }
  return result;
}

function findPlugin(forumPlugin) {
  if (!forumPlugin) return null;
  if (typeof forumPlugin === 'function' && typeof forumPlugin.health !== 'function') {
    return forumPlugin();
  }
  return forumPlugin;
}

/**
 * Create the extended API router.
 * @param {{
 *   auth?: object,
 *   webmail?: object,
 *   listserv?: object,
 *   forumPlugin?: object,
 *   context?: object,
 *   fallback?: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => unknown,
 * }} options
 * @returns {((req: object, res: object, next?: Function) => Promise<boolean>) & { handler: Function, routes: string[] }}
 */
export function createExtendedRouter({
  auth = {},
  webmail = {},
  listserv = {},
  forumPlugin = null,
  context = {},
  fallback = null,
  resolveSession = null,
} = {}) {
  const forumContext = isPlainObject(context) ? context : {};

  async function route(req, res) {
    const method = (req.method || 'GET').toUpperCase();
    const url = new URL(req.url || '/', 'http://commons.local');
    let pathname = url.pathname || '/';
    if (pathname.length > 1) pathname = pathname.replace(/\/+$/, '');

    // ---- Auth / SSO ------------------------------------------------------
    if (pathname === '/api/auth/login') {
      if (method !== 'POST') return methodNotAllowed(res, ['POST']), true;
      const body = await readJsonBody(req);
      const email = body.email ?? body.username;
      const password = body.password ?? body.pw;
      if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
        throw httpError(400, 'VALIDATION_ERROR', 'email and password are required');
      }
      let result;
      try {
        result = await auth.login(email.trim(), password);
      } catch (error) {
        const explicit = error && (Number.isInteger(error.status) || Number.isInteger(error.statusCode));
        if (explicit && errorStatus(error) >= 500) throw error;
        throw httpError(401, 'INVALID_CREDENTIALS', 'invalid email or password');
      }
      if (isAuthFailure(result)) {
        throw httpError(401, 'INVALID_CREDENTIALS', 'invalid email or password');
      }
      const tokens = pickTokens(result);
      const cookies = await buildCookies(auth, tokens);
      return sendJson(res, 200, authPayload(result, tokens), cookies.length ? { 'set-cookie': cookies } : {}), true;
    }

    if (pathname === '/api/auth/refresh') {
      if (method !== 'POST') return methodNotAllowed(res, ['POST']), true;
      const body = await readJsonBody(req);
      const provided = body.refreshToken ?? body.refresh_token ?? body.token ?? refreshTokenFromCookie(req);
      if (typeof provided !== 'string' || !provided.trim()) {
        throw httpError(400, 'VALIDATION_ERROR', 'refreshToken is required');
      }
      let result;
      try {
        result = await auth.refresh(provided.trim());
      } catch (error) {
        const explicit = error && (Number.isInteger(error.status) || Number.isInteger(error.statusCode));
        if (explicit && errorStatus(error) >= 500) throw error;
        throw httpError(401, 'INVALID_REFRESH_TOKEN', 'refresh token is invalid or expired');
      }
      if (isAuthFailure(result)) {
        throw httpError(401, 'INVALID_REFRESH_TOKEN', 'refresh token is invalid or expired');
      }
      const tokens = pickTokens(result);
      const cookies = await buildCookies(auth, tokens);
      return sendJson(res, 200, authPayload(result, tokens), cookies.length ? { 'set-cookie': cookies } : {}), true;
    }

    if (pathname === '/api/auth/logout') {
      if (method !== 'POST') return methodNotAllowed(res, ['POST']), true;
      let cookies = [];
      if (typeof auth.logoutCookies === 'function') {
        cookies = collectCookieHeaders(await auth.logoutCookies({ refreshToken: refreshTokenFromCookie(req) }));
      }
      return sendJson(res, 200, { ok: true }, cookies.length ? { 'set-cookie': cookies } : {}), true;
    }

    if (pathname === '/api/auth/session') {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']), true;
      let result;
      try {
        result = resolveSession
          ? await resolveSession(req)
          : await auth.verifyForwardAuth(forwardAuthHeaders(req.headers || {}));
      } catch (error) {
        const explicit = error && (Number.isInteger(error.status) || Number.isInteger(error.statusCode));
        if (explicit && errorStatus(error) >= 500) throw error;
        const status = errorStatus(error);
        throw httpError(status === 403 ? 403 : 401, 'UNAUTHENTICATED', 'forward-auth session is not valid');
      }
      const session = normalizeSessionResult(result);
      if (!session) {
        return sendJson(res, 401, { authenticated: false, error: 'unauthenticated' }), true;
      }
      const user = session.user ?? session.profile ?? session.member ?? (session.email ? session : null);
      return sendJson(res, 200, { ...session, authenticated: true, user }), true;
    }

    // ---- Webmail ---------------------------------------------------------
    if (pathname === '/api/webmail/inbox') {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']), true;
      const mailbox = url.searchParams.get('mailbox') ?? undefined;
      const result = await webmail.listInbox(mailbox);
      return sendJson(res, 200, result === undefined ? [] : result), true;
    }

    if (pathname === '/api/webmail/inbound') {
      if (method !== 'POST') return methodNotAllowed(res, ['POST']), true;
      const body = await readJsonBody(req);
      const result = await webmail.receiveMessage(body);
      return sendJson(res, 201, result === undefined ? { ok: true } : result), true;
    }

    if (pathname === '/api/webmail/drafts') {
      if (method === 'GET') {
        const result = await webmail.listDrafts();
        return sendJson(res, 200, result === undefined ? [] : result), true;
      }
      if (method === 'POST') {
        const body = await readJsonBody(req);
        const result = await webmail.saveDraft(body);
        return sendJson(res, 201, result === undefined ? { ok: true, ...body } : result), true;
      }
      return methodNotAllowed(res, ['GET', 'POST']), true;
    }

    const threadReplyMatch = pathname.match(/^\/api\/webmail\/threads\/([^/]+)\/reply$/);
    if (threadReplyMatch) {
      if (method !== 'POST') return methodNotAllowed(res, ['POST']), true;
      const token = decodeURIComponentSafe(threadReplyMatch[1]);
      if (!token.trim()) throw httpError(400, 'INVALID_TOKEN', 'thread token is required');
      const body = await readJsonBody(req);
      const replyBody = body.body ?? body.text;
      if (typeof replyBody !== 'string' || !replyBody.trim()) {
        throw httpError(400, 'VALIDATION_ERROR', 'reply body is required');
      }
      const result = await webmail.replyToThread(token, {
        body: replyBody,
        actor: body.actor,
      });
      if (result === null || result === undefined || result === false) {
        throw httpError(404, 'THREAD_NOT_FOUND', 'thread not found');
      }
      return sendJson(res, 201, result), true;
    }

    const threadMatch = pathname.match(/^\/api\/webmail\/threads\/([^/]+)$/);
    if (threadMatch) {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']), true;
      const token = decodeURIComponentSafe(threadMatch[1]);
      if (!token.trim()) throw httpError(400, 'INVALID_TOKEN', 'thread token is required');
      const result = await webmail.getThread(token);
      if (result === null || result === undefined || result === false) {
        throw httpError(404, 'THREAD_NOT_FOUND', 'thread not found');
      }
      return sendJson(res, 200, result), true;
    }

    // ---- Listserv --------------------------------------------------------
    if (pathname === '/api/listserv/fanout') {
      if (method !== 'POST') return methodNotAllowed(res, ['POST']), true;
      const body = await readJsonBody(req);
      const listName = body.listName ?? body.list;
      const subject = body.subject;
      const messageBody = body.body ?? body.text;
      if (typeof listName !== 'string' || !listName.trim()) {
        throw httpError(400, 'VALIDATION_ERROR', 'listName is required');
      }
      if (typeof subject !== 'string' || !subject.trim()) {
        throw httpError(400, 'VALIDATION_ERROR', 'subject is required');
      }
      if (typeof messageBody !== 'string' || !messageBody.trim()) {
        throw httpError(400, 'VALIDATION_ERROR', 'body is required');
      }
      const result = await listserv.planFanout({
        listName: listName.trim(),
        silo: typeof body.silo === 'string' ? body.silo.trim() : '',
        subject,
        body: messageBody,
        actor: body.actor,
      });
      return sendJson(res, 202, result === undefined ? { ok: true } : result), true;
    }

    // ---- Forum plugin status --------------------------------------------
    if (pathname === '/api/plugins/forum/status') {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']), true;
      const plugin = findPlugin(forumPlugin);
      if (!plugin) {
        return sendJson(res, 404, { error: 'plugin_not_enabled', plugin: 'forum' }), true;
      }
      const id = typeof plugin.id === 'string' && plugin.id ? plugin.id : 'forum';
      let health;
      try {
        health = typeof plugin.health === 'function' ? await plugin.health(forumContext) : { status: 'unknown', probes: [] };
      } catch {
        health = { status: 'down', probes: [{ name: 'forum-api', status: 'down' }] };
      }
      let reconcile = null;
      if (typeof plugin.reconcile === 'function') {
        try {
          reconcile = await plugin.reconcile(forumContext);
        } catch {
          reconcile = null;
        }
      }
      const healthObject = isPlainObject(health) ? health : { status: typeof health === 'string' ? health : 'unknown', probes: [] };
      const status = typeof health === 'string' ? health : healthObject.status ?? 'unknown';
      const probes = Array.isArray(healthObject.probes) ? healthObject.probes : [];
      const payload = {
        ...healthObject,
        id,
        pluginId: healthObject.pluginId ?? id,
        enabled: true,
        status,
        probes,
        health: healthObject,
        reconcile,
      };
      if (reconcile && isPlainObject(reconcile)) {
        if (reconcile.inSync !== undefined) payload.inSync = reconcile.inSync;
        if (reconcile.driftCount !== undefined) payload.driftCount = reconcile.driftCount;
      }
      return sendJson(res, 200, payload), true;
    }

    return false;
  }

  const handler = async (req, res) => {
    try {
      const handled = await route(req, res);
      if (handled) return true;
      if (typeof fallback === 'function') {
        await fallback(req, res);
        return true;
      }
      return false;
    } catch (error) {
      const status = errorStatus(error);
      if (res.headersSent) {
        res.end();
        return true;
      }
      if (status >= 500) {
        sendJson(res, 500, { error: 'internal_error' });
        return true;
      }
      sendJson(res, status, {
        error: error?.code && typeof error.code === 'string' ? error.code.toLowerCase() : 'request_error',
        message: typeof error?.message === 'string' ? error.message : 'request failed',
      });
      return true;
    }
  };

  handler.handler = handler;
  handler.routes = [
    'POST /api/auth/login',
    'POST /api/auth/refresh',
    'POST /api/auth/logout',
    'GET /api/auth/session',
    'GET /api/webmail/inbox',
    'POST /api/webmail/inbound',
    'GET /api/webmail/threads/:token',
    'POST /api/webmail/threads/:token/reply',
    'GET /api/webmail/drafts',
    'POST /api/webmail/drafts',
    'POST /api/listserv/fanout',
    'GET /api/plugins/forum/status',
  ];
  return handler;
}

export default createExtendedRouter;
