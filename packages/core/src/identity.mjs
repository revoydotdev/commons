/**
 * In-memory identity adapter implementing the Commons identity port. Intended
 * for tests, local development, and kernel integration demos; production
 * deployments use the lldap/Authelia adapter instead.
 *
 * Users provisioned without an explicit password accept any non-empty
 * password on `authenticate` (there is no stored secret to compare against).
 * Supplying `password` to `provisionUser` (or `setPassword`) pins a local
 * credential and enforces an exact match.
 * @license AGPL-3.0-or-later
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { normalizeHealthStatus, aggregateHealth } from './health.mjs';
import { parsePrincipalFromGroups } from './policy.mjs';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeGroups(groups) {
  if (groups === null || groups === undefined) return [];
  let list;
  if (typeof groups === 'string') list = [groups];
  else if (typeof groups[Symbol.iterator] === 'function') list = [...groups];
  else return [];
  return [...new Set(list.filter((g) => typeof g === 'string').map((g) => g.trim()).filter(Boolean))];
}

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function hashPassword(password, salt) {
  return createHash('sha256').update(`${salt}:${password}`).digest('hex');
}

function passwordMatches(password, salt, expectedHash) {
  const actual = Buffer.from(hashPassword(password, salt), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function deriveProfile(user) {
  const principal = parsePrincipalFromGroups(user.groups);
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    displayName: user.displayName,
    groups: [...user.groups],
    role: principal.role,
    silos: [...principal.silos],
    capabilities: [...principal.capabilities],
    active: user.active,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

/**
 * Create an in-memory identity adapter.
 * @param {{ now?: () => number }} [options]
 */
export function createInMemoryIdentityAdapter(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();

  /** @type {Map<string, any>} */
  const users = new Map();
  let healthStatus = 'ok';

  function findUser(identifier) {
    if (typeof identifier !== 'string') return null;
    const raw = identifier.trim();
    if (!raw) return null;
    const lower = raw.toLowerCase();
    for (const user of users.values()) {
      if (user.username.toLowerCase() === lower || user.email.toLowerCase() === lower) {
        return user;
      }
    }
    return null;
  }

  function authenticate(email, password) {
    if (typeof email !== 'string' || typeof password !== 'string' || password.length === 0) {
      return null;
    }
    const user = findUser(normalizeEmail(email));
    if (!user || !user.active) return null;
    if (user.passwordHash) {
      if (!user.passwordSalt || !passwordMatches(password, user.passwordSalt, user.passwordHash)) {
        return null;
      }
    }
    return deriveProfile(user);
  }

  function provisionUser(input) {
    if (!isPlainObject(input)) {
      throw new TypeError('provisionUser expects an object');
    }
    const username = typeof input.username === 'string' ? input.username.trim() : '';
    if (!username) throw new TypeError('username must be a non-empty string');
    if (/\s/.test(username)) throw new TypeError('username must not contain whitespace');

    const email = normalizeEmail(input.email);
    if (!email || !/^[^\s@]+@[^\s@]+$/.test(email)) {
      throw new TypeError('email must be a valid email address');
    }
    const displayName = typeof input.displayName === 'string' && input.displayName.trim()
      ? input.displayName.trim()
      : username;
    const groups = normalizeGroups(input.groups);
    const passwordInput = input.password !== undefined ? input.password : input.pw;

    for (const other of users.values()) {
      if (other.username !== username && other.email === email) {
        throw new Error(`email already provisioned: ${email}`);
      }
    }

    const timestamp = new Date(now()).toISOString();
    let user = users.get(username);
    if (!user) {
      user = {
        id: `usr_${username}`,
        username,
        email,
        displayName,
        groups,
        active: true,
        createdAt: timestamp,
        updatedAt: timestamp,
        passwordSalt: null,
        passwordHash: null,
      };
      users.set(username, user);
    } else {
      user.email = email;
      user.displayName = displayName;
      user.groups = groups;
      user.updatedAt = timestamp;
    }

    if (passwordInput !== undefined) {
      if (typeof passwordInput !== 'string' || passwordInput.length === 0) {
        throw new TypeError('password must be a non-empty string when provided');
      }
      const salt = randomBytes(16).toString('hex');
      user.passwordSalt = salt;
      user.passwordHash = hashPassword(passwordInput, salt);
    }
    return deriveProfile(user);
  }

  function setGroups(username, groups) {
    const user = findUser(username);
    if (!user) throw new Error(`unknown user: ${username}`);
    user.groups = normalizeGroups(groups);
    user.updatedAt = new Date(now()).toISOString();
    return deriveProfile(user);
  }

  function setPassword(username, password) {
    const user = findUser(username);
    if (!user) throw new Error(`unknown user: ${username}`);
    if (typeof password !== 'string' || password.length === 0) {
      throw new TypeError('password must be a non-empty string');
    }
    const salt = randomBytes(16).toString('hex');
    user.passwordSalt = salt;
    user.passwordHash = hashPassword(password, salt);
    user.updatedAt = new Date(now()).toISOString();
    return deriveProfile(user);
  }

  function listMembers() {
    return [...users.values()]
      .sort((a, b) => a.username.localeCompare(b.username))
      .map(deriveProfile);
  }

  function setHealthy(status) {
    const raw = isPlainObject(status) ? status.status : status;
    healthStatus = normalizeHealthStatus(raw);
    return healthStatus;
  }

  function health() {
    const report = aggregateHealth([{ name: 'identity', status: healthStatus }]);
    return {
      ...report,
      checkedAt: new Date(now()).toISOString(),
    };
  }

  return {
    authenticate,
    provisionUser,
    setGroups,
    setPassword,
    listMembers,
    health,
    setHealthy,
  };
}
