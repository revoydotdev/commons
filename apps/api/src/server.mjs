#!/usr/bin/env node
/**
 * Plinth API CLI entrypoint.
 * Reads PORT (default 5000) and HOST (default 127.0.0.1) and starts the app.
 * @license AGPL-3.0-or-later
 */

import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

import { createPlinthApp } from './app.mjs';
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
  const configJson = env.PLINTH_CONFIG;
  if (typeof configJson === 'string' && configJson.trim().startsWith('{')) {
    return JSON.parse(configJson);
  }
  const configPath = env.PLINTH_CONFIG_PATH;
  if (typeof configPath === 'string' && configPath.trim() !== '') {
    const raw = await readFile(configPath, 'utf8');
    return JSON.parse(raw);
  }
  return {
    org: {
      name: env.ORG_NAME ?? env.PLINTH_ORG_NAME ?? 'Plinth Organization',
      shortName: env.ORG_SHORT_NAME ?? env.PLINTH_ORG_SHORT_NAME ?? 'Plinth',
      slug: env.ORG_SLUG ?? env.PLINTH_ORG_SLUG ?? 'plinth',
      domain: env.ORG_DOMAIN ?? env.PLINTH_ORG_DOMAIN ?? 'example.org',
      portalUrl: env.ORG_PORTAL_URL ?? env.PLINTH_ORG_PORTAL_URL ?? 'https://portal.example.org',
      cloudUrl: env.ORG_CLOUD_URL ?? env.PLINTH_ORG_CLOUD_URL ?? 'https://cloud.example.org',
    },
    policy: env.PLINTH_POLICY ? JSON.parse(env.PLINTH_POLICY) : undefined,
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
 *   PLINTH_ADMIN_TOKEN[_FILE]            admin routes (AI grants)
 *   PLINTH_COMPUTE_SERVICE_TOKEN[_FILE]  pool callers under /api/compute/
 *   PLINTH_COMPUTE_NODE_TOKENS[_FILE]    JSON object { "<nodeId>": "<token>" }
 */
export async function loadSecretsFromEnv(env = process.env) {
  const rawNodes = await secretFrom(env, 'PLINTH_COMPUTE_NODE_TOKENS');
  let nodeTokens = {};
  if (rawNodes) {
    const parsed = JSON.parse(rawNodes);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)
      || !Object.values(parsed).every((t) => typeof t === 'string' && t.length >= 16)) {
      throw new Error('PLINTH_COMPUTE_NODE_TOKENS must be a JSON object of nodeId to token (16+ characters)');
    }
    nodeTokens = parsed;
  }
  return {
    adminToken: await secretFrom(env, 'PLINTH_ADMIN_TOKEN'),
    computeServiceToken: await secretFrom(env, 'PLINTH_COMPUTE_SERVICE_TOKEN'),
    nodeTokens,
  };
}

export async function main(env = process.env) {
  const port = Number.parseInt(env.PORT ?? '5000', 10);
  const host = env.HOST ?? '127.0.0.1';
  const config = await loadConfigFromEnv(env);
  const enabledPlugins = parseEnabledPlugins(env.PLINTH_ENABLED_PLUGINS ?? '');

  const secrets = await loadSecretsFromEnv(env);
  let dbPool = null;
  let query;
  const databaseUrl = typeof env.DATABASE_URL === 'string' ? env.DATABASE_URL.trim() : '';
  if (databaseUrl) {
    dbPool = createDbPool({ connectionString: databaseUrl });
    await runAllMigrations(dbPool, { enabledPlugins });
    query = (sql, params) => dbPool.query(sql, params);
  }

  const app = createPlinthApp({ config, enabledPlugins, query, secrets });
  const server = await app.start(Number.isFinite(port) ? port : 5000, host);
  const address = typeof server.address === 'function' ? server.address() : null;
  const boundPort = address && typeof address === 'object' ? address.port : port;
  console.log(
    JSON.stringify({
      event: 'plinth.api.listening',
      host,
      port: boundPort,
      enabledPlugins: app.ctx.enabledPlugins,
    }),
  );

  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    console.log(JSON.stringify({ event: 'plinth.api.shutting_down', signal }));
    try {
      await app.close();
      if (dbPool && typeof dbPool.close === 'function') await dbPool.close();
      process.exitCode = 0;
    } catch (error) {
      console.error(JSON.stringify({ event: 'plinth.api.close_failed', message: String(error?.message ?? error) }));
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
      JSON.stringify({ event: 'plinth.api.start_failed', message: String(error?.message ?? error) }),
    );
    process.exitCode = 1;
  });
}
