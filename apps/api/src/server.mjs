#!/usr/bin/env node
/**
 * Commons API CLI entrypoint.
 * Reads PORT (default 5000) and HOST (default 127.0.0.1) and starts the app.
 * @license AGPL-3.0-or-later
 */

import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

import { createCommonsApp } from './app.mjs';
import { createDbPool } from './db/pool.mjs';
import { runAllMigrations } from './db/migrate.mjs';

function parseEnabledPlugins(value) {
  if (value === undefined || value.trim() === '') {
    return ['nocodb', 'nextcloud', 'mail'];
  }
  if (value.trim().toLowerCase() === 'none') return [];
  return value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

export async function loadConfigFromEnv(env = process.env) {
  const configJson = env.COMMONS_CONFIG;
  if (typeof configJson === 'string' && configJson.trim().startsWith('{')) {
    return JSON.parse(configJson);
  }
  const configPath = env.COMMONS_CONFIG_PATH;
  if (typeof configPath === 'string' && configPath.trim() !== '') {
    const raw = await readFile(configPath, 'utf8');
    return JSON.parse(raw);
  }
  return {
    org: {
      name: env.ORG_NAME ?? env.COMMONS_ORG_NAME ?? 'Commons Organization',
      shortName: env.ORG_SHORT_NAME ?? env.COMMONS_ORG_SHORT_NAME ?? 'Commons',
      slug: env.ORG_SLUG ?? env.COMMONS_ORG_SLUG ?? 'commons',
      domain: env.ORG_DOMAIN ?? env.COMMONS_ORG_DOMAIN ?? 'example.org',
      portalUrl: env.ORG_PORTAL_URL ?? env.COMMONS_ORG_PORTAL_URL ?? 'https://portal.example.org',
      cloudUrl: env.ORG_CLOUD_URL ?? env.COMMONS_ORG_CLOUD_URL ?? 'https://cloud.example.org',
    },
    policy: env.COMMONS_POLICY ? JSON.parse(env.COMMONS_POLICY) : undefined,
  };
}

async function secretFrom(env, name) {
  const direct = env[name];
  if (typeof direct === 'string' && direct.trim() !== '') return direct.trim();
  const file = env[`${name}_FILE`];
  if (typeof file === 'string' && file.trim() !== '') return (await readFile(file.trim(), 'utf8')).trim();
  return null;
}

/**
 * Secrets stay out of the org config (which is echoed in part by /api/config/public).
 *   COMMONS_ADMIN_TOKEN[_FILE]            admin routes (AI grants)
 *   COMMONS_COMPUTE_SERVICE_TOKEN[_FILE]  pool callers under /api/compute/
 *   COMMONS_COMPUTE_NODE_TOKENS[_FILE]    JSON object { "<nodeId>": "<token>" }
 *   COMMONS_VIEWER_TOKENS[_FILE]          JSON object { "<username>": "<token>" } for /graphql bearers
 *   COMMONS_SESSION_SECRET[_FILE]         JWT signing key for portal sign-in (32+ characters)
 */
export async function loadSecretsFromEnv(env = process.env) {
  const rawNodes = await secretFrom(env, 'COMMONS_COMPUTE_NODE_TOKENS');
  let nodeTokens = {};
  if (rawNodes) {
    const parsed = JSON.parse(rawNodes);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)
      || !Object.values(parsed).every((t) => typeof t === 'string' && t.length >= 16)) {
      throw new Error('COMMONS_COMPUTE_NODE_TOKENS must be a JSON object of nodeId to token (16+ characters)');
    }
    nodeTokens = parsed;
  }
  const rawViewers = await secretFrom(env, 'COMMONS_VIEWER_TOKENS');
  let viewerTokens = {};
  if (rawViewers) {
    const parsed = JSON.parse(rawViewers);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)
      || !Object.values(parsed).every((t) => typeof t === 'string' && t.length >= 16)) {
      throw new Error('COMMONS_VIEWER_TOKENS must be a JSON object of username to token (16+ characters)');
    }
    viewerTokens = parsed;
  }
  const sessionSecret = await secretFrom(env, 'COMMONS_SESSION_SECRET');
  if (sessionSecret && sessionSecret.length < 32) {
    throw new Error('COMMONS_SESSION_SECRET must be at least 32 characters');
  }
  return {
    sessionSecret,
    viewerTokens,
    adminToken: await secretFrom(env, 'COMMONS_ADMIN_TOKEN'),
    computeServiceToken: await secretFrom(env, 'COMMONS_COMPUTE_SERVICE_TOKEN'),
    nodeTokens,
  };
}

/**
 * Sign-in settings that are not secret.
 *   COMMONS_COOKIE_SLUG        cookie name prefix (default: the org slug)
 *   COMMONS_COOKIE_DOMAIN      cookie Domain (default: the org domain)
 *   COMMONS_COOKIE_SECURE      "false" drops the Secure flag (plain-http development only)
 *   COMMONS_TRUST_FORWARD_AUTH "true" to accept Authelia Remote-* headers from trusted peers
 *   COMMONS_TRUSTED_PROXIES    comma list of peer IPs or IPv4 CIDRs allowed to set them
 */
export function loadAuthOptionsFromEnv(env = process.env) {
  const enabled = String(env.COMMONS_TRUST_FORWARD_AUTH ?? '').trim().toLowerCase() === 'true';
  const addresses = String(env.COMMONS_TRUSTED_PROXIES ?? '').split(',').map((a) => a.trim()).filter(Boolean);
  if (enabled && addresses.length === 0) {
    throw new Error('COMMONS_TRUST_FORWARD_AUTH=true needs COMMONS_TRUSTED_PROXIES (the reverse proxy address)');
  }
  const cookie = {};
  if (env.COMMONS_COOKIE_SLUG?.trim()) cookie.slug = env.COMMONS_COOKIE_SLUG.trim();
  if (env.COMMONS_COOKIE_DOMAIN?.trim()) cookie.domain = env.COMMONS_COOKIE_DOMAIN.trim();
  if (String(env.COMMONS_COOKIE_SECURE ?? '').trim().toLowerCase() === 'false') cookie.secure = false;
  return { cookie, trustedProxy: { enabled, addresses } };
}

export async function main(env = process.env) {
  const port = Number.parseInt(env.PORT ?? '5000', 10);
  const host = env.HOST ?? '127.0.0.1';
  const config = await loadConfigFromEnv(env);
  const enabledPlugins = parseEnabledPlugins(env.COMMONS_ENABLED_PLUGINS ?? '');

  const secrets = await loadSecretsFromEnv(env);
  let dbPool = null;
  let query;
  const databaseUrl = typeof env.DATABASE_URL === 'string' ? env.DATABASE_URL.trim() : '';
  if (databaseUrl) {
    dbPool = createDbPool({ connectionString: databaseUrl });
    await runAllMigrations(dbPool, { enabledPlugins });
    query = (sql, params) => dbPool.query(sql, params);
  }

  const auth = loadAuthOptionsFromEnv(env);
  if (!secrets.sessionSecret) {
    console.warn(JSON.stringify({ event: 'commons.api.sign_in_disabled', reason: 'COMMONS_SESSION_SECRET is not set' }));
  }
  const app = createCommonsApp({ config, enabledPlugins, query, secrets, auth });
  const server = await app.start(Number.isFinite(port) ? port : 5000, host);
  const address = typeof server.address === 'function' ? server.address() : null;
  const boundPort = address && typeof address === 'object' ? address.port : port;
  console.log(
    JSON.stringify({
      event: 'commons.api.listening',
      host,
      port: boundPort,
      enabledPlugins: app.ctx.enabledPlugins,
    }),
  );

  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    console.log(JSON.stringify({ event: 'commons.api.shutting_down', signal }));
    try {
      await app.close();
      if (dbPool && typeof dbPool.close === 'function') await dbPool.close();
      process.exitCode = 0;
    } catch (error) {
      console.error(JSON.stringify({ event: 'commons.api.close_failed', message: String(error?.message ?? error) }));
      process.exitCode = 1;
    }
  };

  process.on('SIGTERM', () => {
    shutdown('SIGTERM').catch(() => {});
  });
  process.on('SIGINT', () => {
    shutdown('SIGINT').catch(() => {});
  });

  return { app, server };
}

const isMain =
  typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main().catch((error) => {
    console.error(
      JSON.stringify({ event: 'commons.api.start_failed', message: String(error?.message ?? error) }),
    );
    process.exitCode = 1;
  });
}
