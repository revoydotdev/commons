// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
/**
 * POST /graphql: the unified gateway.
 *
 * The schema is composed once, lazily, from the interfaces the registry resolved: for each
 * provider we import plugins/<id>/graphql.mjs when it exists, and every
 * plugins/<dir>/graphql-links.mjs is offered to the gateway, which loads a link module only when
 * all interfaces it requires are enabled. A plugin joins the API by adding those files; nothing
 * here names a plugin. start() awaits ready(), so a broken schema module stops startup.
 *
 *   POST /graphql   { query, variables?, operationName? } as application/json
 *   GET  /graphql   a small query page, only when config.gateway.playground is true (default off)
 *
 * The viewer comes from `sessions.authenticate(req)` (apps/api/src/sessions.mjs): the <slug>.sid
 * cookie, trusted-proxy forward-auth headers, a bearer access JWT, or a bearer static token from
 * secrets.viewerTokens, in that order. Cookie auth also needs the X-CSRF-Token header (403 CSRF).
 * Without `sessions`, only static bearer tokens are read; options.resolveViewer(req) overrides both.
 * A credential that matches nothing is a 401, never a silent downgrade to anonymous.
 * No CORS headers are ever sent, so browsers cannot make credentialed cross-origin calls.
 */
import { Buffer } from 'node:buffer';
import { readdir, stat } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { createGateway } from '../../../packages/gateway/src/index.mjs';
import { bearerToken, matchToken } from './auth-tokens.mjs';

const DEFAULT_PLUGINS_DIR = fileURLToPath(new URL('../../../plugins/', import.meta.url));

function send(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(payload);
}

const exists = (file) => stat(file).then((s) => s.isFile(), () => false);

/**
 * Import the GraphQL modules that belong to the providers the registry resolved.
 * @returns {Promise<{ schemaModules: object[], linkModules: object[] }>}
 */
export async function discoverModules({ registry, pluginsDir = DEFAULT_PLUGINS_DIR }) {
  const schemaModules = [];
  const linkModules = [];
  const seenDirs = new Set();
  for (const entry of registry.describe().interfaces) {
    if (!entry.provider) continue;
    const pluginId = entry.provider.pluginId;
    if (seenDirs.has(pluginId)) continue;
    seenDirs.add(pluginId);
    // A plugin's directory is usually its id ("compute"); "tables-native" lives in "tables".
    for (const dir of new Set([pluginId, pluginId.split('-')[0]])) {
      const file = path.join(pluginsDir, dir, 'graphql.mjs');
      if (!(await exists(file))) continue;
      const loaded = await import(pathToFileURL(file).href);
      const found = loaded.schemaModules ?? [loaded.schemaModule ?? loaded.default].filter(Boolean);
      for (const mod of found) {
        if (registry.resolve(mod.interface)?.id === pluginId) schemaModules.push(mod);
      }
      break;
    }
  }
  let dirs = [];
  try {
    dirs = (await readdir(pluginsDir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch {
    dirs = [];
  }
  for (const dir of dirs) {
    const file = path.join(pluginsDir, dir, 'graphql-links.mjs');
    if (!(await exists(file))) continue;
    const loaded = await import(pathToFileURL(file).href);
    linkModules.push(...(loaded.linkModules ?? [loaded.linkModule ?? loaded.default].filter(Boolean)));
  }
  return { schemaModules, linkModules };
}

/** Default viewer resolution: bearer token -> username -> identity adapter groups. */
export function createTokenViewerResolver({ tokens = {}, identity }) {
  return async function resolveViewer(req) {
    const presented = bearerToken(req);
    if (presented === null) {
      return typeof req.headers?.authorization === 'string' ? undefined : null;
    }
    const username = matchToken(tokens, presented);
    if (username === null) return undefined;
    const members = typeof identity?.listMembers === 'function' ? await identity.listMembers() : [];
    const member = members.find((m) => m.username === username && m.active !== false);
    if (!member) return undefined;
    return { id: member.username, displayName: member.displayName ?? member.username, groups: member.groups ?? [] };
  };
}

const PLAYGROUND = `<!doctype html>
<meta charset="utf-8"><title>Commons GraphQL</title>
<style>body{font:14px system-ui;margin:2rem;max-width:60rem}textarea,input{width:100%;font:13px ui-monospace,monospace}textarea{height:12rem}pre{background:#f4f4f4;padding:1rem;overflow:auto}</style>
<h1>Commons GraphQL (development)</h1>
<input id="token" placeholder="Bearer token (optional)" autocomplete="off">
<textarea id="q">{ capabilities { interface status } }</textarea>
<p><button id="go">Run</button></p><pre id="out"></pre>
<script>
document.getElementById('go').onclick = async () => {
  const t = document.getElementById('token').value.trim();
  const r = await fetch('/graphql', { method: 'POST', headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}) },
    body: JSON.stringify({ query: document.getElementById('q').value }) });
  document.getElementById('out').textContent = JSON.stringify(await r.json(), null, 2);
};
</script>`;

export function createGraphqlRoutes({
  registry,
  policy,
  aiGovernance,
  sovereignty,
  usageSink,
  identity,
  sessions = null,
  secrets = {},
  config = {},
  options = {},
  readBody,
  logger,
}) {
  let gatewayPromise = null;
  function ready() {
    gatewayPromise ??= (async () => {
      const found = await discoverModules({ registry, pluginsDir: options.pluginsDir });
      return createGateway({
        registry,
        schemaModules: [...found.schemaModules, ...(options.schemaModules ?? [])],
        linkModules: [...found.linkModules, ...(options.linkModules ?? [])],
        policy,
        aiGovernance,
        sovereignty,
        usageSink,
        introspection: config.introspection ?? process.env.NODE_ENV !== 'production',
        limits: config.limits,
        publicFields: config.publicFields,
        ...((options.logger ?? logger) ? { logger: options.logger ?? logger } : {}),
      });
    })();
    return gatewayPromise;
  }
  const resolveViewer = options.resolveViewer ?? createTokenViewerResolver({ tokens: secrets.viewerTokens, identity });
  const playground = config.playground === true;

  async function handle(req, res, pathname) {
    if (pathname !== '/graphql') return false;
    const method = (req.method ?? 'GET').toUpperCase();
    if (method === 'GET' && playground) {
      const payload = PLAYGROUND;
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': Buffer.byteLength(payload),
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
      });
      res.end(payload);
      return true;
    }
    if (method !== 'POST') {
      send(res, 405, { error: 'method_not_allowed', allowed: ['POST'] }, { allow: 'POST' });
      return true;
    }
    // A JSON content type forces browsers to preflight cross-origin calls, which keeps this CSRF-safe.
    if (!/^application\/json\b/i.test(req.headers?.['content-type'] ?? '')) {
      send(res, 415, { error: 'unsupported_media_type', message: 'send application/json' });
      return true;
    }
    const gateway = await ready();
    let viewer;
    let auth = null;
    if (sessions && !options.resolveViewer) {
      auth = await sessions.authenticate(req);
      if (auth.state === 'ok') viewer = auth.viewer;
      else viewer = auth.state === 'anonymous' ? null : undefined;
    } else {
      viewer = await resolveViewer(req);
    }
    if (viewer === undefined) {
      send(res, 401, { errors: [{ message: 'Authentication required', extensions: { code: 'UNAUTHENTICATED' } }] }, { 'www-authenticate': 'Bearer' });
      return true;
    }
    const body = await readBody(req);
    if (auth?.state === 'ok') {
      // Only an operation that can change state needs the double-submit token; the word
      // "mutation" must appear in any document that holds one.
      const problem = sessions.csrfProblem(req, auth, { mutation: /\bmutation\b/i.test(String(body.query ?? '')) });
      if (problem) {
        send(res, 403, { errors: [{ message: problem, extensions: { code: 'CSRF' } }] });
        return true;
      }
    }
    const result = await gateway.execute({
      query: body.query,
      variables: body.variables,
      operationName: typeof body.operationName === 'string' ? body.operationName : undefined,
      viewer,
    });
    send(res, result.data === undefined ? 400 : 200, result);
    return true;
  }

  handle.ready = ready;
  return handle;
}
