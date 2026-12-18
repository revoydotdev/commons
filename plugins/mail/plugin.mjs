/**
 * Commons mail integration plugin.
 *
 * Provides reply-relay address helpers, mailbox provisioning effects, and
 * mail-admin reconciliation across the preview, SMTP, and Mailgun transports.
 *
 * @license AGPL-3.0-or-later
 */

import net from 'node:net';

const PLUGIN_ID = 'mail';
const CAPABILITIES = Object.freeze(['cap-mail-admin']);
const DEFAULT_RELAY_DOMAIN = 'example.org';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isThenable(value) {
  return value !== null && typeof value === 'object' && typeof value.then === 'function';
}

function mergeConfig(config, ctx) {
  const base = isPlainObject(config) ? config : {};
  const contextConfig = ctx && isPlainObject(ctx.config) ? ctx.config : {};
  return { ...base, ...contextConfig };
}

function makeEffects(pluginId, effects) {
  const list = effects.map((effect) => ({ pluginId, ...effect }));
  Object.defineProperties(list, {
    pluginId: { value: pluginId, enumerable: false },
    effects: { get: () => list, enumerable: false },
    jobs: { get: () => list, enumerable: false },
  });
  return list;
}

function normalizeDomain(value) {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase().replace(/^@+/, '').replace(/\.+$/, '');
}

function relayDomainFor(cfg) {
  const nestedRelay = isPlainObject(cfg.relay) ? cfg.relay.domain || cfg.relay.relayDomain : undefined;
  const nestedReply = isPlainObject(cfg.reply) ? cfg.reply.domain || cfg.reply.relayDomain : undefined;
  const raw =
    cfg.relayDomain ||
    cfg.replyDomain ||
    nestedRelay ||
    nestedReply ||
    cfg.mailDomain ||
    cfg.relayMailDomain ||
    cfg.domain ||
    cfg.emailDomain ||
    DEFAULT_RELAY_DOMAIN;
  const domain = normalizeDomain(raw);
  return domain || DEFAULT_RELAY_DOMAIN;
}

function isValidToken(token) {
  if (typeof token !== 'string') return false;
  if (token.length === 0) return false;
  if (/[\s@<>]/.test(token)) return false;
  if (/[\r\n]/.test(token)) return false;
  return true;
}

function buildReplyAddressWith(cfg, token) {
  const raw = typeof token === 'string' ? token.trim() : token;
  if (!isValidToken(raw)) {
    throw new TypeError('reply token must be a non-empty string without whitespace or "@"');
  }
  return `reply+${raw}@${relayDomainFor(cfg)}`;
}

function parseReplyAddressWith(cfg, address) {
  if (typeof address !== 'string') return null;
  let value = address.trim();
  if (!value) return null;
  value = value.replace(/^mailto:/i, '').trim();
  const angle = value.match(/<\s*([^<>]+)\s*>/);
  if (angle) value = angle[1].trim();
  value = value.replace(/^"|"$/g, '').trim();
  const at = value.lastIndexOf('@');
  if (at <= 0 || at === value.length - 1) return null;
  const local = value.slice(0, at).trim();
  const domain = normalizeDomain(value.slice(at + 1));
  const expectedDomain = relayDomainFor(cfg);
  if (!domain || domain !== expectedDomain) return null;
  if (!/^reply\+/i.test(local)) return null;
  const token = local.slice('reply+'.length);
  if (!isValidToken(token)) return null;
  return token;
}

function groupName(entry) {
  if (typeof entry === 'string') return entry;
  if (isPlainObject(entry)) return entry.cn || entry.name || entry.displayName || entry.id || '';
  return '';
}

function memberToEmail(raw, key) {
  let source = raw;
  if (typeof source === 'string') {
    if (key && !source.includes('@') && key.includes('@')) return normalizeEmail(key);
    return normalizeEmail(source);
  }
  if (Array.isArray(source)) return key ? normalizeEmail(key) : null;
  if (!isPlainObject(source)) return key ? normalizeEmail(key) : null;
  const email =
    source.email ||
    source.mail ||
    source.emailAddress ||
    source.mailAddress ||
    source.address ||
    (typeof source.local === 'string' && typeof source.domain === 'string'
      ? `${source.local}@${source.domain}`
      : undefined) ||
    (key && key.includes('@') ? key : undefined);
  return normalizeEmail(email);
}

function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value
    .trim()
    .replace(/^mailto:/i, '')
    .replace(/^</, '')
    .replace(/>$/, '')
    .toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

function entriesOf(source) {
  if (source === null || source === undefined) return [];
  if (Array.isArray(source)) return source.map((raw) => ({ raw }));
  if (typeof source === 'string') return [{ raw: source }];
  if (isPlainObject(source)) {
    for (const key of ['members', 'users', 'mailboxes', 'accounts', 'list', 'items']) {
      if (Array.isArray(source[key])) return entriesOf(source[key]);
      if (isPlainObject(source[key])) return entriesOf(source[key]);
    }
    if (Array.isArray(source.email) || typeof source.email === 'string') return [{ raw: source }];
    if (isPlainObject(source.data)) return entriesOf(source.data);
    return Object.entries(source).map(([key, raw]) => ({ raw, key }));
  }
  return [];
}

function normalizedEmailsFromSource(source) {
  const emails = [];
  const seen = new Set();
  for (const { raw, key } of entriesOf(source)) {
    let value = raw;
    if (Array.isArray(value)) {
      if (key && key.includes('@')) {
        const email = normalizeEmail(key);
        if (email && !seen.has(email)) {
          seen.add(email);
          emails.push(email);
        }
      }
      continue;
    }
    if (isPlainObject(value)) {
      if (value.active === false || value.disabled === true || value.suspended === true) continue;
    }
    const email = memberToEmail(value, key);
    if (email && !seen.has(email)) {
      seen.add(email);
      emails.push(email);
    }
  }
  return emails;
}

function normalizeMailboxSource(source) {
  if (source === null || source === undefined) return [];
  if (isPlainObject(source)) {
    if (Array.isArray(source.mailboxes)) return normalizeMailboxSource(source.mailboxes);
    if (Array.isArray(source.accounts)) return normalizeMailboxSource(source.accounts);
    if (Array.isArray(source.users)) return normalizeMailboxSource(source.users);
    if (isPlainObject(source.data)) return normalizeMailboxSource(source.data);
  }
  return normalizedEmailsFromSource(source);
}

function pickIntendedSource(cfg, ctx) {
  const container = isPlainObject(ctx) ? ctx : {};
  const intended = isPlainObject(container.intended) ? container.intended : undefined;
  for (const value of [
    container.intended,
    container.intendedMembers,
    container.members,
    container.mailboxesIntended,
    intended && intended.members,
    intended && intended.mailboxes,
    cfg.intended,
    cfg.members,
  ]) {
    if (value !== undefined && value !== null) {
      if (isPlainObject(value) && typeof value.listMembers === 'function') return value.listMembers();
      return value;
    }
  }
  if (isPlainObject(container.identity) && typeof container.identity.listMembers === 'function') {
    return container.identity.listMembers();
  }
  return undefined;
}

function pickObservedSource(cfg, ctx) {
  const container = isPlainObject(ctx) ? ctx : {};
  const observed = isPlainObject(container.observed) ? container.observed : undefined;
  const mail = isPlainObject(container.mail) ? container.mail : undefined;
  for (const value of [
    container.observedMailboxes,
    container.mailboxes,
    container.observed,
    mail && mail.mailboxes,
    mail && mail.accounts,
    cfg.observedMailboxes,
    cfg.observed,
  ]) {
    if (value !== undefined && value !== null) {
      if (isPlainObject(value) && typeof value.listMailboxes === 'function') {
        return value.listMailboxes();
      }
      return value;
    }
  }
  return undefined;
}

function resolveTransport(cfg) {
  const rawTransport = cfg.transport ?? cfg.mailTransport ?? cfg.driver ?? cfg.provider;
  if (isPlainObject(rawTransport)) {
    const name =
      rawTransport.type || rawTransport.name || rawTransport.kind || rawTransport.driver || 'preview';
    return { transport: String(name).trim().toLowerCase(), section: rawTransport };
  }
  let transport = rawTransport;
  if (typeof transport !== 'string' || !transport.trim()) {
    if (cfg.mailgun || cfg.mailgunApiKey || cfg.mailgunDomain || cfg.mailgunKey) transport = 'mailgun';
    else if (cfg.smtp || cfg.smtpHost || cfg.host) transport = 'smtp';
    else transport = 'preview';
  }
  transport = String(transport).trim().toLowerCase();
  const section = isPlainObject(cfg[transport]) ? cfg[transport] : {};
  return { transport, section };
}

function normalizeStatus(value) {
  if (typeof value !== 'string') return null;
  const status = value.trim().toLowerCase();
  if (status === 'healthy' || status === 'up' || status === 'pass') return 'ok';
  if (status === 'unhealthy' || status === 'error' || status === 'fail') return 'down';
  if (['ok', 'degraded', 'down', 'unknown'].includes(status)) return status;
  return null;
}

function normalizeProbeOutcome(result, name) {
  if (result === true) return { name, status: 'ok' };
  if (result === false) return { name, status: 'down', message: 'probe returned false' };
  if (typeof result === 'string') {
    const status = normalizeStatus(result);
    return { name, status: status || 'ok', message: status ? undefined : result };
  }
  if (result === null || result === undefined) return { name, status: 'ok' };
  if (isPlainObject(result)) {
    const explicit = normalizeStatus(result.status);
    if (explicit) {
      return {
        name: typeof result.name === 'string' && result.name ? result.name : name,
        status: explicit,
        ...(result.message ? { message: String(result.message) } : {}),
      };
    }
    if (result.ok === false || result.success === false) {
      return { name, status: 'down', ...(result.message ? { message: String(result.message) } : {}) };
    }
    if (typeof result.ok === 'boolean') return { name, status: result.ok ? 'ok' : 'down' };
    if (typeof result.statusCode === 'number') {
      return {
        name,
        status: result.statusCode >= 200 && result.statusCode < 400 ? 'ok' : 'down',
        message: `HTTP ${result.statusCode}`,
      };
    }
  }
  return { name, status: 'ok' };
}

function healthReport(probes, details = {}) {
  const counts = { ok: 0, degraded: 0, down: 0, unknown: 0 };
  const severity = { ok: 0, unknown: 1, degraded: 2, down: 3 };
  let worst = 'ok';
  for (const probe of probes) {
    counts[probe.status] = (counts[probe.status] || 0) + 1;
    if (severity[probe.status] > severity[worst]) worst = probe.status;
  }
  return {
    pluginId: PLUGIN_ID,
    status: probes.length === 0 ? 'unknown' : worst,
    probes,
    total: probes.length,
    counts,
    summary: probes.map((probe) => `${probe.name}: ${probe.status}`).join('; '),
    checkedAt: new Date().toISOString(),
    details,
  };
}

function tcpProbe(host, port, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.createConnection({ host, port });
    const finish = (ok, message) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ok, message });
    };
    socket.setTimeout(timeoutMs, () =>
      finish(false, `connection to ${host}:${port} timed out after ${timeoutMs}ms`),
    );
    socket.once('connect', () => finish(true, `reachable ${host}:${port}`));
    socket.once('error', (error) => finish(false, String((error && error.message) || error)));
  });
}

const PROVIDES = Object.freeze([
  Object.freeze({ interface: 'mail/v1', kind: 'upstream-adapter' }),
]);

const SOVEREIGNTY = Object.freeze({
  runsOn: 'mixed',
  upstream: Object.freeze({
    name: 'Stalwart Mail Server',
    license: 'AGPL-3.0',
    project: 'https://github.com/stalwartlabs/stalwart',
  }),
  dataLocation: 'Mailboxes in the self-hosted mail server; reply-relay tokens in the portal database',
  externalServices: Object.freeze([
    Object.freeze({
      name: 'Mailgun',
      purpose: 'Outbound relay and inbound routing when the mailgun transport is configured',
      dataShared: Object.freeze(['message content', 'recipient addresses']),
      optional: true,
      defaultEnabled: false,
      exitPath:
        'Switch the transport to smtp with a self-hosted or other relay and repoint MX records; mail already delivered stays in local mailboxes.',
    }),
  ]),
  exitPath:
    'Mailboxes are standard IMAP; export with an IMAP sync tool or copy the mail store. Reply tokens are rows in the portal database.',
});

export function createMailPlugin(config = {}) {
  const baseConfig = isPlainObject(config) ? config : {};

  const plugin = {
    id: PLUGIN_ID,
    contractVersion: 2,
    provides: PROVIDES,
    sovereignty: SOVEREIGNTY,
    capabilities: CAPABILITIES,

    buildReplyAddress(token) {
      return buildReplyAddressWith(baseConfig, token);
    },

    parseReplyAddress(address) {
      return parseReplyAddressWith(baseConfig, address);
    },

    onUserProvisioned(context, member = {}) {
      const cfg = mergeConfig(baseConfig, context);
      const normalized = member && typeof member === 'object' ? member : {};
      const email =
        normalizeEmail(normalized.email || normalized.mail || normalized.emailAddress) ||
        (typeof normalized.username === 'string' && normalized.username.includes('@')
          ? normalizeEmail(normalized.username)
          : null);
      const username = normalized.username || normalized.userName || normalized.login;
      const identifier = email || username || normalized.id || 'unknown';
      const groups = Array.isArray(normalized.groups) ? normalized.groups : [];
      const capabilities = Array.isArray(normalized.capabilities) ? normalized.capabilities : [];
      const { transport } = resolveTransport(cfg);
      const effects = [
        {
          type: 'mail.mailbox.provision',
          payload: {
            email,
            username: username || null,
            displayName: normalized.displayName || username || email || identifier,
            groups,
            capabilities,
            transport,
            ensureMailbox: true,
            preserveExisting: true,
            destructive: false,
          },
          idempotencyKey: `mail:mailbox:${identifier}`,
          pluginId: PLUGIN_ID,
        },
      ];
      if (Array.isArray(normalized.silos) && normalized.silos.length > 0) {
        effects.push({
          type: 'mail.alias.sync',
          payload: {
            email,
            aliases: normalized.silos.map((silo) =>
              String(silo).includes('@') ? String(silo).toLowerCase() : String(silo).toLowerCase(),
            ),
            mode: 'ensure',
            destructive: false,
          },
          idempotencyKey: `mail:aliases:${identifier}`,
          pluginId: PLUGIN_ID,
        });
      }
      return makeEffects(PLUGIN_ID, effects);
    },

    reconcile(context = {}) {
      const cfg = mergeConfig(baseConfig, context);
      let intendedRaw = pickIntendedSource(cfg, context);
      let observedRaw = pickObservedSource(cfg, context);
      const invoke = (value) => (typeof value === 'function' ? value(context) : value);
      try {
        intendedRaw = invoke(intendedRaw);
        observedRaw = invoke(observedRaw);
      } catch (error) {
        if (isThenable(intendedRaw) || isThenable(observedRaw)) {
          return Promise.all([Promise.resolve(intendedRaw), Promise.resolve(observedRaw)]).then(
            ([intended, observed]) => buildMailReport(cfg, intended, observed),
          );
        }
        throw error;
      }
      if (isThenable(intendedRaw) || isThenable(observedRaw)) {
        return Promise.all([Promise.resolve(intendedRaw), Promise.resolve(observedRaw)]).then(
          ([intended, observed]) => buildMailReport(cfg, intended, observed),
        );
      }
      return buildMailReport(cfg, intendedRaw, observedRaw);
    },

    repair(context = {}, drift = {}) {
      const items = Array.isArray(drift)
        ? drift
        : Array.isArray(drift && drift.items)
          ? drift.items
          : [];
      const repaired = [];
      const failed = [];
      const effects = [];
      for (const item of items) {
        if (!isPlainObject(item)) continue;
        if (item.repairable === false) {
          failed.push({ id: item.id || 'unknown', reason: 'item marked non-repairable' });
          continue;
        }
        const fromResource =
          typeof item.resource === 'string' ? item.resource.slice(item.resource.lastIndexOf(':') + 1) : undefined;
        const fromId =
          typeof item.id === 'string' ? item.id.slice(item.id.lastIndexOf(':') + 1) : undefined;
        const email =
          normalizeEmail(item.email) ||
          normalizeEmail(item.address) ||
          normalizeEmail(fromId) ||
          normalizeEmail(fromResource);
        if (!email) {
          failed.push({ id: item.id || 'unknown', reason: 'no mailbox address in drift item' });
          continue;
        }
        if (item.kind === 'extra') {
          effects.push({
            type: 'mail.mailbox.suspend',
            payload: {
              email,
              preserveMailbox: true,
              deleteMessages: false,
              destructive: false,
              mode: 'disable-delivery-only',
            },
            idempotencyKey: `mail:mailbox:suspend:${email}`,
          });
        } else {
          effects.push({
            type: 'mail.mailbox.provision',
            payload: {
              email,
              ensureMailbox: true,
              preserveExisting: true,
              destructive: false,
            },
            idempotencyKey: `mail:mailbox:ensure:${email}`,
          });
        }
        repaired.push(item.id || `mail:mailbox:${email}`);
      }
      return {
        pluginId: PLUGIN_ID,
        repaired,
        failed,
        effects: makeEffects(PLUGIN_ID, effects),
        checkedAt: new Date().toISOString(),
      };
    },

    health(context = {}) {
      const cfg = mergeConfig(baseConfig, context);
      const { transport, section } = resolveTransport(cfg);
      if (!['preview', 'smtp', 'mailgun'].includes(transport)) {
        return healthReport(
          [
            {
              name: 'transport',
              status: 'unknown',
              message: `Unsupported mail transport "${transport}"`,
              details: { transport },
            },
          ],
          { transport },
        );
      }

      const probeFn =
        (section && (section.probe || section.healthProbe)) ||
        cfg.probe ||
        cfg.healthProbe ||
        cfg.transportProbe ||
        (context && context.probe) ||
        (context && context.healthProbe) ||
        (context && context.mail && (context.mail.health || context.mail.ping));
      if (typeof probeFn === 'function') {
        try {
          const result = probeFn(context, {
            pluginId: PLUGIN_ID,
            config: cfg,
            transport,
            section,
          });
          if (isThenable(result)) {
            return Promise.resolve(result)
              .then((value) => {
                const probe = normalizeProbeOutcome(value, 'transport');
                return healthReport(
                  [{ ...probe, details: { ...(probe.details || {}), transport } }],
                  { transport },
                );
              })
              .catch((error) =>
                healthReport(
                  [
                    {
                      name: 'transport',
                      status: 'down',
                      message: String((error && error.message) || error),
                      details: { transport },
                    },
                  ],
                  { transport },
                ),
              );
          }
          const probe = normalizeProbeOutcome(result, 'transport');
          return healthReport(
            [{ ...probe, details: { ...(probe.details || {}), transport } }],
            { transport },
          );
        } catch (error) {
          return healthReport(
            [
              {
                name: 'transport',
                status: 'down',
                message: String((error && error.message) || error),
                details: { transport },
              },
            ],
            { transport },
          );
        }
      }

      if (transport === 'preview') {
        return healthReport(
          [
            {
              name: 'transport',
              // ADR-002: nothing leaves the host, so "ok" would claim mail works when it does not.
              status: 'unknown',
              message: 'Preview transport writes a local outbox only; no mail is delivered',
              details: { transport },
            },
          ],
          { transport },
        );
      }

      if (transport === 'smtp') {
        const host = section.host || cfg.smtpHost || cfg.host || cfg.hostname;
        const portRaw = section.port ?? cfg.smtpPort ?? cfg.port ?? 587;
        const port = Number.parseInt(String(portRaw), 10);
        if (typeof host !== 'string' || !host.trim() || !Number.isInteger(port) || port <= 0 || port > 65535) {
          return healthReport(
            [
              {
                name: 'transport',
                status: 'unknown',
                message: 'SMTP transport requires host and port',
                details: { transport },
              },
            ],
            { transport },
          );
        }
        if (cfg.verify !== true && section.verify !== true) {
          return healthReport(
            [
              {
                name: 'transport',
                status: 'unknown', // configured is not reachable; set verify: true to probe it
                message: `SMTP transport configured for ${host.trim()}:${port} (not probed)`,
                details: { transport, host: host.trim(), port, probed: false },
              },
            ],
            { transport, host: host.trim(), port },
          );
        }
        const timeoutMs =
          typeof cfg.timeoutMs === 'number' && cfg.timeoutMs > 0 ? cfg.timeoutMs : 2000;
        return tcpProbe(host.trim(), port, timeoutMs).then((result) =>
          healthReport(
            [
              {
                name: 'transport',
                status: result.ok ? 'ok' : 'down',
                message: result.message,
                details: { transport, host: host.trim(), port, probed: true },
              },
            ],
            { transport, host: host.trim(), port },
          ),
        );
      }

      // Mailgun
      const apiKey =
        section.apiKey || section.key || cfg.mailgunApiKey || cfg.mailgunKey || cfg.apiKey;
      const domain =
        section.domain ||
        cfg.mailgunDomain ||
        cfg.domain ||
        cfg.relayDomain;
      if (typeof apiKey !== 'string' || !apiKey.trim() || typeof domain !== 'string' || !domain.trim()) {
        return healthReport(
          [
            {
              name: 'transport',
              status: 'unknown',
              message: 'Mailgun transport requires apiKey and domain',
              details: { transport },
            },
          ],
          { transport },
        );
      }
      const domainNormalized = normalizeDomain(domain);
      const url =
        section.endpoint ||
        section.baseUrl ||
        cfg.mailgunEndpoint ||
        `https://api.mailgun.net/v3/domains/${encodeURIComponent(domainNormalized)}`;
      const explicitFetch =
        (section && section.fetch) || cfg.fetch || (context && context.fetch);
      const verify = cfg.verify === true || section.verify === true;
      if (!explicitFetch && !verify) {
        return healthReport(
          [
            {
              name: 'transport',
              status: 'unknown', // configured is not reachable; set verify: true to probe it
              message: `Mailgun transport configured for ${domainNormalized} (not probed)`,
              details: { transport, domain: domainNormalized, probed: false },
            },
          ],
          { transport, domain: domainNormalized },
        );
      }
      const fetchFn = explicitFetch || globalThis.fetch;
      if (typeof fetchFn !== 'function') {
        return healthReport(
          [
            {
              name: 'transport',
              status: 'down',
              message: 'fetch is unavailable',
              details: { transport, url },
            },
          ],
          { transport, url },
        );
      }
      const timeoutMs =
        typeof cfg.timeoutMs === 'number' && cfg.timeoutMs > 0 ? cfg.timeoutMs : 3000;
      let signal;
      try {
        if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
          signal = AbortSignal.timeout(timeoutMs);
        }
      } catch {
        signal = undefined;
      }
      let authorization;
      try {
        authorization = `Basic ${Buffer.from(`api:${apiKey.trim()}`).toString('base64')}`;
      } catch {
        authorization = undefined;
      }
      const request = {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          ...(authorization ? { Authorization: authorization } : {}),
        },
        ...(signal ? { signal } : {}),
      };
      try {
        const response = fetchFn(url, request);
        if (isThenable(response)) {
          return Promise.resolve(response)
            .then((result) => {
              const probe = normalizeProbeOutcome(result, 'transport');
              return healthReport(
                [{ ...probe, details: { ...(probe.details || {}), transport, url } }],
                { transport, url },
              );
            })
            .catch((error) =>
              healthReport(
                [
                  {
                    name: 'transport',
                    status: 'down',
                    message: String((error && error.message) || error),
                    details: { transport, url },
                  },
                ],
                { transport, url },
              ),
            );
        }
        const probe = normalizeProbeOutcome(response, 'transport');
        return healthReport(
          [{ ...probe, details: { ...(probe.details || {}), transport, url } }],
          { transport, url },
        );
      } catch (error) {
        return healthReport(
          [
            {
              name: 'transport',
              status: 'down',
              message: String((error && error.message) || error),
              details: { transport, url },
            },
          ],
          { transport, url },
        );
      }
    },
  };

  return plugin;
}

function buildMailReport(cfg, intendedSource, observedSource) {
  const intended = normalizedEmailsFromSource(intendedSource);
  const observed = normalizeMailboxSource(observedSource);
  const intendedSet = new Set(intended);
  const observedSet = new Set(observed);
  const items = [];

  for (const email of intended) {
    if (!observedSet.has(email)) {
      items.push({
        id: `mail:mailbox:${email}`,
        kind: 'missing',
        resource: `mail:mailbox:${email}`,
        message: `Missing mailbox for ${email}`,
        expected: email,
        actual: null,
        repairable: true,
        email,
      });
    }
  }
  if (intended.length > 0) {
    for (const email of observed) {
      if (!intendedSet.has(email)) {
        items.push({
          id: `mail:mailbox:${email}`,
          kind: 'extra',
          resource: `mail:mailbox:${email}`,
          message: `Observed mailbox ${email} has no intended member`,
          expected: null,
          actual: email,
          repairable: true,
          email,
        });
      }
    }
  }
  items.sort((a, b) => a.id.localeCompare(b.id));
  return {
    pluginId: PLUGIN_ID,
    status: items.length === 0 ? 'clean' : 'drift',
    driftCount: items.length,
    items,
    inSync: items.length === 0,
    summary:
      items.length === 0
        ? 'Mailboxes match intended members'
        : `${items.length} mail mailbox drift item(s) detected`,
    checkedAt: new Date().toISOString(),
  };
}

export default createMailPlugin;
