/**
 * lldap + Authelia identity adapter. Directory reads/writes run over lldap's
 * HTTP GraphQL endpoint; `health()` probes Authelia's health endpoint and
 * fails closed to `unknown` on missing configuration, timeouts, or transport
 * errors so an unanswered probe can never report `ok`.
 * @license AGPL-3.0-or-later
 */

import { normalizeHealthStatus, aggregateHealth } from './health.mjs';
import { parsePrincipalFromGroups } from './policy.mjs';

const DEFAULT_TIMEOUT_MS = 2000;

const LIST_USERS_QUERY = `
query ListUsers {
  users {
    id
    username
    email
    displayName
    groups { name }
  }
}`.trim();

const AUTHENTICATE_MUTATION = `
mutation Authenticate($username: String!, $password: String!) {
  authenticate(username: $username, password: $password) {
    id
    username
    email
    displayName
    groups { name }
  }
}`.trim();

const CREATE_USER_MUTATION = `
mutation ProvisionUser($username: String!, $email: String!, $displayName: String!, $groups: [String!]!) {
  createUser(user: { id: $username, email: $email, displayName: $displayName, groups: $groups }) {
    id
    username
    email
    displayName
    groups { name }
  }
}`.trim();

const SET_GROUPS_MUTATION = `
mutation SetGroups($username: String!, $groups: [String!]!) {
  setGroups(username: $username, groups: $groups) {
    id
    username
    email
    displayName
    groups { name }
  }
}`.trim();

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const url = new URL(value.trim());
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.length > 0;
  } catch {
    return false;
  }
}

function trimTrailingSlashes(url) {
  return url.trim().replace(/\/+$/, '');
}

function graphqlEndpoint(lldapUrl) {
  const base = trimTrailingSlashes(lldapUrl);
  if (/\/graphql$/i.test(base)) return base;
  if (/\/api$/i.test(base)) return `${base}/graphql`;
  return `${base}/api/graphql`;
}

function autheliaHealthEndpoint(autheliaUrl) {
  const base = trimTrailingSlashes(autheliaUrl);
  if (/\/api\/health$/i.test(base)) return base;
  return `${base}/api/health`;
}

function normalizeGroups(groups) {
  if (groups === null || groups === undefined) return [];
  if (typeof groups === 'string') return groups.trim() ? [groups.trim()] : [];
  if (!groups[Symbol.iterator] || typeof groups === 'object' && typeof groups[Symbol.iterator] !== 'function') {
    return [];
  }
  const names = [];
  for (const group of groups) {
    if (typeof group === 'string') {
      if (group.trim()) names.push(group.trim());
    } else if (isPlainObject(group)) {
      const name = group.name ?? group.displayName ?? group.id;
      if (typeof name === 'string' && name.trim()) names.push(name.trim());
      else if (typeof name === 'number') names.push(String(name));
    }
  }
  return [...new Set(names)];
}

function errorMessage(error) {
  if (error instanceof Error) return error.message || error.name || 'Error';
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && typeof error.message === 'string') return error.message;
  return 'unknown error';
}

function mapUser(raw) {
  if (!isPlainObject(raw)) return null;
  const usernameRaw = raw.username ?? raw.userName ?? raw.id ?? '';
  const username = String(usernameRaw).trim();
  if (!username) return null;
  const email = typeof raw.email === 'string' ? raw.email.trim().toLowerCase() : '';
  const displayName = typeof raw.displayName === 'string' && raw.displayName.trim()
    ? raw.displayName.trim()
    : username;
  const groups = normalizeGroups(raw.groups);
  const principal = parsePrincipalFromGroups(groups);
  const id = raw.id !== undefined && raw.id !== null ? String(raw.id) : `usr_${username}`;
  return {
    id,
    username,
    email,
    displayName,
    groups,
    role: principal.role,
    silos: [...principal.silos],
    capabilities: [...principal.capabilities],
    active: typeof raw.active === 'boolean' ? raw.active : true,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : undefined,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
  };
}

/**
 * Race a fetch operation against a hard timeout. Resolves to a tagged outcome
 * and always aborts the underlying request on timeout.
 * @template T
 * @param {number} timeoutMs
 * @param {(signal: AbortSignal) => Promise<T>} operation
 * @returns {Promise<{ timedOut: true } | { error: unknown } | { value: T }>}
 */
async function raceTimeout(timeoutMs, operation) {
  const controller = new AbortController();
  let timer;
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => {
      try {
        controller.abort();
      } catch {
        // ignore abort failures
      }
      resolve({ timedOut: true });
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      Promise.resolve()
        .then(() => operation(controller.signal))
        .then(
          (value) => ({ value }),
          (error) => ({ error }),
        ),
      timeoutPromise,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Create an lldap + Authelia identity adapter.
 * @param {{
 *   lldapUrl?: string,
 *   autheliaUrl?: string,
 *   baseDn?: string,
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 *   now?: () => number
 * }} [config]
 */
export function createLldapAutheliaAdapter(config = {}) {
  const cfg = isPlainObject(config) ? config : {};
  const lldapUrl = isHttpUrl(cfg.lldapUrl) ? cfg.lldapUrl.trim() : '';
  const autheliaUrl = isHttpUrl(cfg.autheliaUrl) ? cfg.autheliaUrl.trim() : '';
  const baseDn = typeof cfg.baseDn === 'string' ? cfg.baseDn.trim() : '';
  const fetchFn = typeof cfg.fetchImpl === 'function' ? cfg.fetchImpl : globalThis.fetch;
  const timeoutMs = typeof cfg.timeoutMs === 'number' && Number.isFinite(cfg.timeoutMs) && cfg.timeoutMs > 0
    ? cfg.timeoutMs
    : DEFAULT_TIMEOUT_MS;
  const now = typeof cfg.now === 'function' ? cfg.now : () => Date.now();

  function endpoint() {
    if (!lldapUrl || typeof fetchFn !== 'function') {
      throw new Error('lldap adapter is not configured');
    }
    return graphqlEndpoint(lldapUrl);
  }

  async function graphql(query, variables = {}) {
    const url = endpoint();
    const outcome = await raceTimeout(timeoutMs, (signal) =>
      fetchFn(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({ query, variables }),
        signal,
      }),
    );
    if (outcome.timedOut) throw new Error('lldap GraphQL request timed out');
    if ('error' in outcome) throw new Error(`lldap GraphQL request failed: ${errorMessage(outcome.error)}`);
    const response = outcome.value;
    if (!response) throw new Error('lldap GraphQL request returned no response');
    const ok = typeof response.ok === 'boolean'
      ? response.ok
      : typeof response.status === 'number'
        ? response.status >= 200 && response.status < 300
        : true;
    if (!ok) {
      throw new Error(`lldap GraphQL request returned status ${response.status ?? 'unknown'}`);
    }
    let payload;
    try {
      payload = typeof response.json === 'function' ? await response.json() : response;
    } catch (error) {
      throw new Error(`lldap GraphQL response was not valid JSON: ${errorMessage(error)}`);
    }
    if (isPlainObject(payload) && Array.isArray(payload.errors) && payload.errors.length > 0) {
      const first = payload.errors[0];
      const message = isPlainObject(first) && typeof first.message === 'string'
        ? first.message
        : 'GraphQL error';
      throw new Error(`lldap GraphQL error: ${message}`);
    }
    if (isPlainObject(payload) && payload.data !== undefined) return payload.data;
    return payload;
  }

  function extractUsers(data) {
    if (Array.isArray(data)) return data;
    if (!isPlainObject(data)) return [];
    if (Array.isArray(data.users)) return data.users;
    if (Array.isArray(data.listUsers)) return data.listUsers;
    if (isPlainObject(data.data) && Array.isArray(data.data.users)) return data.data.users;
    return [];
  }

  async function listMembers() {
    if (!lldapUrl || typeof fetchFn !== 'function') return [];
    try {
      const data = await graphql(LIST_USERS_QUERY, {});
      return extractUsers(data)
        .map(mapUser)
        .filter(Boolean)
        .sort((a, b) => a.username.localeCompare(b.username));
    } catch {
      return [];
    }
  }

  function findProfile(data, keys) {
    if (!isPlainObject(data)) return null;
    for (const key of keys) {
      if (!(key in data)) continue;
      const value = data[key];
      if (isPlainObject(value)) {
        if (isPlainObject(value.user)) {
          const mapped = mapUser(value.user);
          if (mapped) return mapped;
        }
        const mapped = mapUser(value);
        if (mapped) return mapped;
      }
    }
    return null;
  }

  async function authenticate(email, password) {
    if (!lldapUrl || typeof fetchFn !== 'function') return null;
    if (typeof email !== 'string' || !email.trim()) return null;
    if (typeof password !== 'string' || password.length === 0) return null;
    const normalizedEmail = email.trim().toLowerCase();
    try {
      const data = await graphql(AUTHENTICATE_MUTATION, {
        username: normalizedEmail,
        password,
      });
      if (!isPlainObject(data)) return null;
      const result = data.authenticate ?? data.login ?? data.auth ?? null;
      if (result === false || result === null || result === undefined) return null;
      const profile = findProfile(data, ['authenticate', 'login', 'auth']);
      if (profile) return profile;

      const claimed = result === true
        || (isPlainObject(result) && (
          result.ok === true
          || result.success === true
          || typeof result.token === 'string'
        ));
      if (!claimed) return null;

      // The auth mutation confirmed the credential but returned no profile
      // fields; resolve the member record from the directory.
      const members = await listMembers();
      return members.find((member) => member.email === normalizedEmail || member.username.toLowerCase() === normalizedEmail) || {
        id: `usr_${normalizedEmail}`,
        username: normalizedEmail.split('@')[0] || normalizedEmail,
        email: normalizedEmail,
        displayName: normalizedEmail.split('@')[0] || normalizedEmail,
        groups: [],
        role: 'none',
        silos: [],
        capabilities: [],
        active: true,
      };
    } catch {
      return null;
    }
  }

  async function provisionUser(input) {
    if (!isPlainObject(input)) throw new TypeError('provisionUser expects an object');
    const username = typeof input.username === 'string' ? input.username.trim() : '';
    if (!username) throw new TypeError('username must be a non-empty string');
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (!email || !/^[^\s@]+@[^\s@]+$/.test(email)) {
      throw new TypeError('email must be a valid email address');
    }
    const displayName = typeof input.displayName === 'string' && input.displayName.trim()
      ? input.displayName.trim()
      : username;
    const groups = normalizeGroups(input.groups);
    const variables = { username, email, displayName, groups };
    if (typeof input.password === 'string' && input.password.length > 0) {
      variables.password = input.password;
    }
    const data = await graphql(CREATE_USER_MUTATION, variables);
    const profile = findProfile(data, ['createUser', 'provisionUser', 'user']);
    if (profile) return profile;
    const principal = parsePrincipalFromGroups(groups);
    return {
      id: `usr_${username}`,
      username,
      email,
      displayName,
      groups,
      role: principal.role,
      silos: [...principal.silos],
      capabilities: [...principal.capabilities],
      active: true,
    };
  }

  async function setGroups(username, groups) {
    if (typeof username !== 'string' || !username.trim()) {
      throw new TypeError('username must be a non-empty string');
    }
    const normalized = normalizeGroups(groups);
    const data = await graphql(SET_GROUPS_MUTATION, { username: username.trim(), groups: normalized });
    const profile = findProfile(data, ['setGroups', 'updateUser', 'user']);
    if (profile) return profile;
    const principal = parsePrincipalFromGroups(normalized);
    return {
      id: `usr_${username.trim()}`,
      username: username.trim(),
      email: '',
      displayName: username.trim(),
      groups: normalized,
      role: principal.role,
      silos: [...principal.silos],
      capabilities: [...principal.capabilities],
      active: true,
    };
  }

  function buildHealth(status, checkedAt, message) {
    const normalized = normalizeHealthStatus(status);
    const report = aggregateHealth([{ name: 'authelia', status: normalized, ...(message ? { message } : {}) }]);
    return {
      ...report,
      checkedAt,
    };
  }

  async function health() {
    const checkedAt = new Date(now()).toISOString();
    if (!lldapUrl || !autheliaUrl || typeof fetchFn !== 'function') {
      return buildHealth('unknown', checkedAt, 'identity adapter is not configured');
    }
    const url = autheliaHealthEndpoint(autheliaUrl);
    const startedAt = now();
    const outcome = await raceTimeout(timeoutMs, (signal) =>
      fetchFn(url, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal,
      }),
    );
    const latencyMs = Math.max(0, now() - startedAt);
    if (outcome.timedOut) {
      return buildHealth('unknown', checkedAt, 'authelia health probe timed out');
    }
    if ('error' in outcome) {
      return buildHealth('unknown', checkedAt, `authelia health probe failed: ${errorMessage(outcome.error)}`);
    }
    const response = outcome.value;
    if (!response) {
      return buildHealth('unknown', checkedAt, 'authelia health probe returned no response');
    }
    const ok = typeof response.ok === 'boolean'
      ? response.ok
      : typeof response.status === 'number'
        ? response.status >= 200 && response.status < 300
        : false;
    if (!ok) {
      const status = typeof response.status === 'number' && response.status >= 500 ? 'down' : 'degraded';
      return buildHealth(status, checkedAt, `authelia health probe returned status ${response.status ?? 'unknown'}`);
    }

    let bodyStatus;
    if (typeof response.json === 'function') {
      try {
        const body = await response.json();
        if (isPlainObject(body) && typeof body.status === 'string') {
          bodyStatus = normalizeHealthStatus(body.status.toLowerCase());
        }
      } catch {
        // A 2xx response without a JSON body is still healthy.
      }
    }
    const finalStatus = bodyStatus ?? 'ok';
    const report = buildHealth(
      finalStatus,
      checkedAt,
      finalStatus === 'ok' ? 'authelia healthy' : `authelia reported ${finalStatus}`,
    );
    report.probes[0] = { ...report.probes[0], latencyMs };
    return report;
  }

  return {
    authenticate,
    provisionUser,
    setGroups,
    listMembers,
    health,
  };
}
