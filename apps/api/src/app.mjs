/**
 * Composition-only Commons API application.
 * Wires @commons/core, the four Commons modules, and the allowlisted plugins.
 * @license AGPL-3.0-or-later
 */

import { createServer } from 'node:http';
import { Buffer } from 'node:buffer';

import {
  aggregateHealth,
  normalizeHealthStatus,
  resolvePolicyConfig,
} from '../../../packages/core/src/index.mjs';
import { createJobQueue } from '../../../packages/core/src/jobs.mjs';
import { createCommandBus } from '../../../packages/core/src/commands.mjs';
import { createInMemoryIdentityAdapter } from '../../../packages/core/src/identity.mjs';

import { createMembershipModule } from '../../../modules/membership/server.mjs';
import { createDirectoryModule } from '../../../modules/directory/server.mjs';
import { createCmsModule } from '../../../modules/cms/server.mjs';
import { createOpsModule } from '../../../modules/ops/server.mjs';
import { createUsageLedger, buildSovereigntyReport } from '../../../packages/core/src/sovereignty.mjs';
import { createSovereigntyRoutes } from './routes-sovereignty.mjs';
import { createCapabilityRegistry } from '../../../packages/core/src/registry.mjs';
import { createAiGovernance } from '../../../packages/core/src/ai-governance.mjs';
import { validateCapabilityProviders } from '../../../packages/core/src/config.mjs';
import { createComputePlugin } from '../../../plugins/compute/plugin.mjs';
import { createTablesPlugin } from '../../../plugins/tables/plugin.mjs';
import { createComputeRoutes } from './routes-compute.mjs';
import { createGrantRoutes } from './routes-grants.mjs';
import { createGraphqlRoutes } from './routes-graphql.mjs';
import { matchToken } from './auth-tokens.mjs';
import { createSessionResolver } from './sessions.mjs';
import { createExtendedRouter } from './routes-extended.mjs';
import { createAuthModule } from '../../../modules/auth/server.mjs';
import { createWebmailModule } from '../../../modules/webmail/server.mjs';
import { createListservModule } from '../../../modules/webmail/listserv.mjs';

import { createNocodbPlugin } from '../../../plugins/nocodb/plugin.mjs';
import { createNextcloudPlugin } from '../../../plugins/nextcloud/plugin.mjs';
import { createMailPlugin } from '../../../plugins/mail/plugin.mjs';
import { createLearningMoodlePlugin } from '../../../plugins/learning/plugin.mjs';

const MAX_BODY_BYTES = 1024 * 1024;

const PLUGIN_FACTORIES = Object.freeze({
  nocodb: createNocodbPlugin,
  nextcloud: createNextcloudPlugin,
  mail: createMailPlugin,
  'learning-moodle': createLearningMoodlePlugin,
});

const PUBLIC_ORG_KEYS = Object.freeze([
  'name',
  'shortName',
  'slug',
  'domain',
  'portalUrl',
  'cloudUrl',
]);

function firstNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return '';
}

/**
 * Accept both `{ org: { ... }, policy }` (contract config) and flat configs
 * supplied from environment variables or legacy examples. Extra keys are
 * preserved for dependency modules/plugins.
 */
export function normalizeConfig(config = {}) {
  const input = config && typeof config === 'object' ? config : {};
  const source = input.org && typeof input.org === 'object' ? input.org : input;

  const name = firstNonEmpty(source.name, source.orgName, 'Commons Organization');
  const slug = firstNonEmpty(source.slug, source.orgSlug, 'example');
  const domain = firstNonEmpty(source.domain, source.orgDomain, 'example.org');
  const shortName = firstNonEmpty(source.shortName, source.orgShortName, name);
  const portalUrl = firstNonEmpty(
    source.portalUrl,
    source.portal_url,
    `https://portal.${domain}`,
  );
  const cloudUrl = firstNonEmpty(
    source.cloudUrl,
    source.cloud_url,
    `https://cloud.${domain}`,
  );

  const org = { name, shortName, slug, domain, portalUrl, cloudUrl };
  const policy = resolvePolicyConfig(input.policy);

  return {
    ...input,
    org,
    policy,
    // Keep flat aliases for modules that read flat config fields.
    name,
    shortName,
    slug,
    domain,
    portalUrl,
    cloudUrl,
  };
}

function pluginConfigFor(config, id) {
  const nested = config?.plugins;
  if (nested && typeof nested === 'object' && nested[id] && typeof nested[id] === 'object') {
    return nested[id];
  }
  const direct = config?.[id];
  if (direct && typeof direct === 'object') return direct;
  return config ?? {};
}

function buildPluginContext(config, pluginId, pluginConfig) {
  return Object.freeze({
    orgSlug: config.org.slug,
    pluginId,
    config: Object.freeze({ ...pluginConfig }),
  });
}

function selectEnabledPlugins(config, enabledPlugins, providedPlugins, factories = PLUGIN_FACTORIES) {
  const requested = Array.isArray(enabledPlugins) ? enabledPlugins : [];
  const enabledIds = [];
  const seen = new Set();
  for (const raw of requested) {
    if (typeof raw !== 'string') continue;
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    if (!Object.prototype.hasOwnProperty.call(factories, id)) continue;
    seen.add(id);
    enabledIds.push(id);
  }

  const provided = new Map();
  if (Array.isArray(providedPlugins)) {
    for (const plugin of providedPlugins) {
      if (plugin && typeof plugin.id === 'string') provided.set(plugin.id, plugin);
    }
  } else if (providedPlugins && typeof providedPlugins === 'object') {
    for (const [id, plugin] of Object.entries(providedPlugins)) {
      if (plugin && typeof plugin === 'object') {
        provided.set(typeof plugin.id === 'string' ? plugin.id : id, plugin);
      }
    }
  }

  const pluginConfigs = new Map();
  const pluginList = [];
  const pluginMap = new Map();
  for (const id of enabledIds) {
    const pconfig = pluginConfigFor(config, id);
    const plugin = provided.get(id) ?? factories[id](pconfig);
    pluginConfigs.set(id, pconfig);
    pluginList.push(plugin);
    pluginMap.set(id, plugin);
  }
  return { enabledIds, pluginConfigs, pluginList, pluginMap };
}

function normalizeReportToProbes(report, name) {
  if (typeof report === 'string') {
    return [{ name, status: normalizeHealthStatus(report) }];
  }
  if (!report || typeof report !== 'object') {
    return [{ name, status: 'unknown' }];
  }
  if (Array.isArray(report.probes) && report.probes.length > 0) {
    return report.probes.map((probe, index) => {
      const probeName = typeof probe?.name === 'string' && probe.name ? probe.name : `probe-${index}`;
      return {
        ...(typeof probe === 'object' && probe ? probe : {}),
        name: `${name}:${probeName}`,
        status: normalizeHealthStatus(probe?.status),
      };
    });
  }
  return [{ name, status: normalizeHealthStatus(report.status) }];
}

function publicConfig(config, enabledIds) {
  const org = {};
  for (const key of PUBLIC_ORG_KEYS) {
    org[key] = config.org[key];
  }
  return {
    org,
    plugins: [...enabledIds],
    enabledPlugins: [...enabledIds],
  };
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
  if (error && (error.name === 'ValidationError' || error.name === 'BadRequestError')) {
    return 400;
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
    'cache-control': 'no-store',
    ...extraHeaders,
  };
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, headers);
  res.end(payload);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  const payload = typeof text === 'string' ? text : String(text ?? '');
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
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
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          finish(
            reject,
            httpError(400, 'INVALID_BODY', 'request body must be a JSON object'),
          );
          return;
        }
        finish(resolve, parsed);
      } catch {
        finish(reject, httpError(400, 'INVALID_JSON', 'request body is not valid JSON'));
      }
    });
    req.on('error', (error) => {
      finish(reject, error);
    });
  });
}

function methodNotAllowed(res, allowed) {
  sendJson(
    res,
    405,
    { error: 'method_not_allowed', allowed },
    { allow: allowed.join(', ') },
  );
}

/**
 * Create a Commons API application.
 * @param {{
 *   config: object,
 *   enabledPlugins?: string[],
 *   identity?: object,
 *   plugins?: object[] | Record<string, object>,
 *   jobs?: object,
 *   commands?: object,
 * }} options
 */
export function createCommonsApp({
  config,
  enabledPlugins = ['nocodb', 'nextcloud', 'mail'],
  identity,
  plugins,
  jobs: injectedJobs,
  commands: injectedCommands,
  usageLedger: injectedLedger,
  manifests: injectedManifests,
  sovereignty: sovereigntyOptions = {},
  query,
  secrets = {},
  aiGovernance: injectedGovernance,
  gateway: gatewayOptions = {},
  auth: authOptions = {},
} = {}) {
  const resolvedConfig = normalizeConfig(config);
  const providersCheck = validateCapabilityProviders(resolvedConfig.capabilityProviders);
  if (!providersCheck.ok) {
    throw new Error(`invalid capabilityProviders: ${providersCheck.errors.join('; ')}`);
  }
  const usageLedger = injectedLedger ?? createUsageLedger();
  const aiGovernance = injectedGovernance ?? createAiGovernance({ policy: resolvedConfig.policy });
  const nodeTokens = { ...(secrets.nodeTokens ?? {}) };
  let computePlugin = null;

  // Plugins that need app-owned dependencies (ledger, grants, database).
  const factories = {
    ...PLUGIN_FACTORIES,
    compute(pconfig) {
      const known = ['requiredCapabilities', 'leaseSec', 'jobTimeoutMs', 'maxAttempts', 'ownerPreference'];
      const settings = Object.fromEntries(known.filter((k) => pconfig?.[k] !== undefined).map((k) => [k, pconfig[k]]));
      computePlugin = createComputePlugin({
        ...settings,
        usageSink: usageLedger,
        grants: { check: ({ groupId, capability }) => aiGovernance.getGrant(groupId, capability) },
        authenticateNode: (credential, registration) =>
          matchToken({ [registration?.nodeId]: nodeTokens[registration?.nodeId] }, credential) !== null,
      });
      return computePlugin;
    },
    'tables-native'() {
      if (typeof query !== 'function') {
        throw new Error('the tables-native plugin needs a database: pass options.query (set DATABASE_URL)');
      }
      return createTablesPlugin({ query });
    },
  };
  const identityAdapter = identity ?? createInMemoryIdentityAdapter();
  const jobs = injectedJobs ?? createJobQueue();
  const commands = injectedCommands ?? createCommandBus();

  const { enabledIds, pluginConfigs, pluginList, pluginMap } = selectEnabledPlugins(
    resolvedConfig,
    enabledPlugins,
    plugins,
    factories,
  );
  if (!computePlugin) computePlugin = pluginMap.get('compute') ?? null;

  const registry = createCapabilityRegistry({
    plugins: pluginList,
    capabilityProviders: resolvedConfig.capabilityProviders ?? {},
  });

  const membership = createMembershipModule({
    identity: identityAdapter,
    jobs,
    commands,
  });
  const directory = createDirectoryModule({
    config: resolvedConfig,
    identity: identityAdapter,
  });
  const cms = createCmsModule({ commands });
  function registryManifests() {
    // One manifest per enabled plugin, listing only the interfaces the registry selected it for.
    // A plugin selected for nothing still appears (it is running), with its declared provides.
    const selected = new Map();
    for (const entry of registry.describe().interfaces) {
      if (!entry.provider) continue;
      const list = selected.get(entry.provider.pluginId) ?? [];
      list.push({ interface: entry.interface, kind: entry.provider.kind });
      selected.set(entry.provider.pluginId, list);
    }
    return pluginList.map((p) => ({
      id: p.id,
      contractVersion: p.contractVersion,
      provides: selected.get(p.id) ?? p.provides,
      sovereignty: p.sovereignty,
    }));
  }
  function sovereigntyReport() {
    const manifests = injectedManifests ?? registryManifests();
    return buildSovereigntyReport({ manifests, usage: usageLedger, ...sovereigntyOptions });
  }
  const sovereigntyRoutes = createSovereigntyRoutes({ getReport: sovereigntyReport });
  const computeRoutes = computePlugin
    ? createComputeRoutes({
        plugin: computePlugin,
        nodeTokens,
        serviceToken: secrets.computeServiceToken ?? null,
        readBody: readJsonBody,
      })
    : null;
  const grantRoutes = createGrantRoutes({
    governance: aiGovernance,
    adminToken: secrets.adminToken ?? null,
    readBody: readJsonBody,
  });
  // Sign-in. Needs secrets.sessionSecret (32+ characters); without it there is no /api/auth/* and
  // no cookie or JWT credential, and only static bearer tokens identify anyone.
  // authOptions: { cookie: { slug, domain, secure }, trustedProxy: { enabled, addresses } }.
  const sessionSecret = typeof secrets.sessionSecret === 'string' ? secrets.sessionSecret : '';
  if (sessionSecret && sessionSecret.length < 32) {
    throw new Error('secrets.sessionSecret must be at least 32 characters');
  }
  const cookieOpts = authOptions.cookie ?? {};
  const authModule = sessionSecret
    ? createAuthModule({
        config: {
          ...resolvedConfig,
          slug: cookieOpts.slug ?? resolvedConfig.org.slug,
          domain: cookieOpts.domain ?? resolvedConfig.org.domain,
          secure: cookieOpts.secure !== false,
        },
        identity: identityAdapter,
        secret: sessionSecret,
      })
    : null;
  const sessions = createSessionResolver({
    auth: authModule,
    slug: cookieOpts.slug ?? resolvedConfig.org.slug,
    policy: resolvedConfig.policy,
    identity: identityAdapter,
    viewerTokens: secrets.viewerTokens ?? {},
    adminToken: secrets.adminToken ?? null,
    trustedProxy: authOptions.trustedProxy ?? {},
  });
  const graphqlRoutes = createGraphqlRoutes({
    sessions,
    registry,
    policy: resolvedConfig.policy,
    aiGovernance,
    sovereignty: () => sovereigntyReport(),
    usageSink: usageLedger,
    identity: identityAdapter,
    secrets,
    config: resolvedConfig.gateway ?? {},
    options: gatewayOptions,
    readBody: readJsonBody,
  });
  const ops = createOpsModule({
    jobs,
    commands,
    plugins: pluginList,
    identity: identityAdapter,
    sovereignty: sovereigntyReport,
  });

  const extendedRouter = createExtendedRouter({
    auth: authModule ?? {},
    webmail: createWebmailModule({ mailPlugin: pluginMap.get('mail') ?? null, commands, jobs }),
    listserv: createListservModule({ jobs, directory }),
    forumPlugin: pluginMap.get('forum') ?? null,
    resolveSession: async (req) => (await sessions.authenticate(req)).session ?? null,
  });

  /**
   * Access rules for the extended routes. /api/auth/* is open (login has no session yet; refresh
   * and logout carry their own cookies). Forum status needs any signed-in member. Webmail and
   * listserv are admin-only: a group-admin session or COMMONS_ADMIN_TOKEN as a bearer token.
   * Returns null to allow, else a response to send.
   */
  async function extendedDenial(req, pathname) {
    if (pathname.startsWith('/api/auth/')) return null;
    const result = await sessions.authenticate(req);
    const adminOnly = pathname.startsWith('/api/webmail/') || pathname.startsWith('/api/listserv/');
    if (adminOnly ? !sessions.isAdmin(result, req) : result.state !== 'ok') {
      return result.state === 'ok'
        ? { status: 403, body: { error: 'forbidden', message: 'administrator access required' } }
        : { status: 401, body: { error: 'unauthenticated', message: 'authentication required' } };
    }
    const problem = result.state === 'ok' ? sessions.csrfProblem(req, result) : null;
    return problem ? { status: 403, body: { error: 'csrf', message: problem } } : null;
  }
  const isExtendedPath = (p) => p.startsWith('/api/auth/') || p.startsWith('/api/webmail/')
    || p.startsWith('/api/listserv/') || p === '/api/plugins/forum/status';

  const contexts = new Map();
  for (const id of enabledIds) {
    contexts.set(id, buildPluginContext(resolvedConfig, id, pluginConfigs.get(id)));
  }

  async function collectHealth() {
    const probes = [];

    try {
      const identityHealth =
        typeof identityAdapter.health === 'function' ? await identityAdapter.health() : 'unknown';
      probes.push(...normalizeReportToProbes(identityHealth, 'identity'));
    } catch {
      probes.push({ name: 'identity', status: 'down' });
    }

    for (const id of enabledIds) {
      const plugin = pluginMap.get(id);
      try {
        const report =
          plugin && typeof plugin.health === 'function'
            ? await plugin.health(contexts.get(id))
            : 'unknown';
        probes.push(...normalizeReportToProbes(report, `plugin:${id}`));
      } catch {
        probes.push({ name: `plugin:${id}`, status: 'down' });
      }
    }

    try {
      const report = typeof ops.health === 'function' ? await ops.health() : 'unknown';
      probes.push(...normalizeReportToProbes(report, 'ops'));
    } catch {
      probes.push({ name: 'ops', status: 'down' });
    }

    if (probes.length === 0) {
      probes.push({ name: 'ops', status: 'unknown' });
    }

    // ADR-002: a required interface with no provider, or a degraded provider, shows up here.
    try {
      const report = await registry.health();
      probes.push(...normalizeReportToProbes(report, 'registry'));
    } catch {
      probes.push({ name: 'registry', status: 'down' });
    }

    const aggregate = aggregateHealth(probes);
    return {
      ...aggregate,
      checkedAt: new Date().toISOString(),
    };
  }

  async function pluginStatus(id) {
    if (!pluginMap.has(id)) return null;
    const plugin = pluginMap.get(id);
    let report;
    try {
      report =
        plugin && typeof plugin.health === 'function'
          ? await plugin.health(contexts.get(id))
          : { status: 'unknown', probes: [] };
    } catch {
      report = { status: 'down', probes: [{ name: id, status: 'down' }] };
    }

    if (typeof report === 'string') {
      return {
        id,
        enabled: true,
        status: normalizeHealthStatus(report),
        probes: [],
      };
    }
    if (!report || typeof report !== 'object') {
      return {
        id,
        enabled: true,
        status: 'unknown',
        probes: [],
      };
    }
    const probes = Array.isArray(report.probes)
      ? report.probes.map((probe) => ({
          ...probe,
          status: normalizeHealthStatus(probe?.status),
        }))
      : [];
    return {
      ...report,
      id,
      enabled: true,
      status: normalizeHealthStatus(report.status),
      probes,
    };
  }

  async function metricsText() {
    let text;
    try {
      text = typeof ops.metricsPrometheus === 'function' ? await ops.metricsPrometheus() : '';
    } catch {
      text = '';
    }
    if (typeof text !== 'string' || text.trim().length === 0) {
      text = [
        '# HELP commons_up API process is running.',
        '# TYPE commons_up gauge',
        'commons_up 1',
        '',
      ].join('\n');
    }
    return text.endsWith('\n') ? text : `${text}\n`;
  }

  async function route(req, res) {
    const method = (req.method ?? 'GET').toUpperCase();
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      throw httpError(400, 'INVALID_URL', 'invalid request URL');
    }
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (pathname === '/api/healthz') {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']);
      const report = await collectHealth();
      return sendJson(res, report.status === 'ok' ? 200 : 503, report);
    }

    if (isExtendedPath(pathname) && (authModule || !pathname.startsWith('/api/auth/'))) {
      const denial = await extendedDenial(req, pathname);
      if (denial) return sendJson(res, denial.status, denial.body);
      if (await extendedRouter(req, res)) return;
    }

    if (await sovereigntyRoutes(req, res, pathname)) return;
    if (computeRoutes && (await computeRoutes(req, res, pathname))) return;
    if (await grantRoutes(req, res, pathname, url)) return;
    if (await graphqlRoutes(req, res, pathname)) return;

    if (pathname === '/api/metrics') {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']);
      const text = await metricsText();
      return sendText(res, 200, text, 'text/plain; version=0.0.4; charset=utf-8');
    }

    if (pathname === '/api/config/public') {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']);
      return sendJson(res, 200, publicConfig(resolvedConfig, enabledIds));
    }

    if (pathname === '/api/members') {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']);
      const members =
        typeof membership.listMembers === 'function'
          ? await membership.listMembers()
          : await identityAdapter.listMembers();
      return sendJson(res, 200, members);
    }

    if (pathname === '/api/membership/apply') {
      if (method !== 'POST') return methodNotAllowed(res, ['POST']);
      const body = await readJsonBody(req);
      const result = await membership.apply(body);
      return sendJson(res, 201, result);
    }

    if (pathname === '/api/membership/approve') {
      if (method !== 'POST') return methodNotAllowed(res, ['POST']);
      const body = await readJsonBody(req);
      const id = body.id ?? body.applicationId;
      if (!id) throw httpError(400, 'VALIDATION_ERROR', 'id is required');
      const actor = body.actor ?? { role: 'admin' };
      const result = await membership.approve(id, actor);
      return sendJson(res, 200, result);
    }

    if (pathname === '/api/cms/blocks') {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']);
      const page = url.searchParams.get('page') ?? undefined;
      const blocks = await cms.listBlocks(page);
      return sendJson(res, 200, blocks);
    }

    const cmsBlockMatch = pathname.match(/^\/api\/cms\/blocks\/([^/]+)\/(draft|publish)$/);
    if (cmsBlockMatch) {
      let key;
      try {
        key = decodeURIComponent(cmsBlockMatch[1]);
      } catch {
        throw httpError(400, 'INVALID_KEY', 'invalid block key');
      }
      if (!key) throw httpError(400, 'INVALID_KEY', 'block key is required');
      const action = cmsBlockMatch[2];
      if (action === 'draft') {
        if (method !== 'PUT') return methodNotAllowed(res, ['PUT']);
        const body = await readJsonBody(req);
        if (typeof body.html !== 'string') {
          throw httpError(400, 'VALIDATION_ERROR', 'html is required');
        }
        const actor = body.actor ?? { role: 'admin' };
        const result = await cms.saveDraft(key, body.html, actor);
        return sendJson(res, 200, result);
      }
      if (method !== 'POST') return methodNotAllowed(res, ['POST']);
      const body = await readJsonBody(req);
      const actor = body.actor ?? { role: 'admin' };
      const result = await cms.publish(key, actor);
      return sendJson(res, 200, result);
    }

    if (pathname === '/api/ops/summary') {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']);
      const summary = await ops.summary();
      return sendJson(res, 200, summary);
    }

    if (pathname === '/api/ops/reconcile') {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']);
      const result = await ops.reconcileAll();
      return sendJson(res, 200, result);
    }

    const pluginStatusMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/status$/);
    if (pluginStatusMatch) {
      if (method !== 'GET') return methodNotAllowed(res, ['GET']);
      let id;
      try {
        id = decodeURIComponent(pluginStatusMatch[1]);
      } catch {
        throw httpError(400, 'INVALID_PLUGIN_ID', 'invalid plugin id');
      }
      const status = await pluginStatus(id);
      if (!status) {
        return sendJson(res, 404, { error: 'plugin_not_enabled', plugin: id });
      }
      return sendJson(res, 200, status);
    }

    return sendJson(res, 404, { error: 'not_found' });
  }

  async function handler(req, res) {
    try {
      await route(req, res);
    } catch (error) {
      const status = errorStatus(error);
      if (res.headersSent) {
        res.end();
        return;
      }
      if (status >= 500) {
        sendJson(res, 500, { error: 'internal_error' });
        return;
      }
      sendJson(res, status, {
        error: error?.code && typeof error.code === 'string' ? error.code.toLowerCase() : 'request_error',
        message: typeof error?.message === 'string' ? error.message : 'request failed',
      });
    }
  }

  let server = null;

  async function start(port = 0, host = '127.0.0.1') {
    if (server) return server;
    await graphqlRoutes.ready(); // a broken schema module stops startup, not the first request
    server = createServer((req, res) => {
      handler(req, res).catch(() => {
        if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' });
        else res.end();
      });
    });
    await new Promise((resolve, reject) => {
      const onError = (error) => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
    return server;
  }

  async function close() {
    if (!server) return;
    const current = server;
    server = null;
    await new Promise((resolve, reject) => {
      current.close((error) => (error ? reject(error) : resolve()));
      if (typeof current.closeAllConnections === 'function') {
        current.closeAllConnections();
      }
    });
  }

  const ctx = {
    config: resolvedConfig,
    enabledPlugins: [...enabledIds],
    plugins: pluginList,
    pluginMap,
    contexts,
    identity: identityAdapter,
    jobs,
    commands,
    membership,
    directory,
    cms,
    ops,
    usageLedger,
    aiGovernance,
    registry,
    modules: { membership, directory, cms, ops },
    policy: resolvedConfig.policy,
  };

  return { handler, start, close, ctx };
}

export default createCommonsApp;
