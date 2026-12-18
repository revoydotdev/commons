/**
 * Commons NocoDB integration plugin (CE / OSS only).
 *
 * Maps the lldap capability vocabulary (`cap-nocodb-read`,
 * `cap-nocodb-edit`) onto NocoDB organization roles, detects drift between
 * intended capabilities and observed roles, and emits non-destructive repair
 * effects. No vendor enterprise-edition patches or calls are used.
 *
 * @license AGPL-3.0-or-later
 */

const PLUGIN_ID = 'nocodb';
const CAPABILITIES = Object.freeze(['cap-nocodb-read', 'cap-nocodb-edit']);
const DEFAULT_ROLES = Object.freeze({
  read: 'viewer',
  edit: 'editor',
  admin: 'owner',
});
const ROLE_PRIORITY = Object.freeze({
  viewer: 1,
  commenter: 2,
  editor: 3,
  creator: 4,
  owner: 5,
});
const VERSION_PINS = Object.freeze([
  Object.freeze({
    provider: 'nocodb',
    min: '0.250.0',
    max: '0.999.999',
    reason: 'NocoDB CE workspace API compatibility (CE-only, no vendor EE patches)',
  }),
]);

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
  const list = effects.map((effect) => ({
    pluginId,
    ...effect,
  }));
  Object.defineProperties(list, {
    pluginId: { value: pluginId, enumerable: false },
    effects: { get: () => list, enumerable: false },
    jobs: { get: () => list, enumerable: false },
  });
  return list;
}

function roleMapping(cfg) {
  const roles = isPlainObject(cfg.roles) ? cfg.roles : {};
  const map = isPlainObject(cfg.roleMap) ? cfg.roleMap : {};
  const capMap = isPlainObject(cfg.capabilityRoles) ? cfg.capabilityRoles : {};
  return {
    read:
      cfg.readRole ||
      map.read ||
      map['cap-nocodb-read'] ||
      capMap['cap-nocodb-read'] ||
      roles.read ||
      DEFAULT_ROLES.read,
    edit:
      cfg.editRole ||
      map.edit ||
      map['cap-nocodb-edit'] ||
      capMap['cap-nocodb-edit'] ||
      roles.edit ||
      DEFAULT_ROLES.edit,
    admin:
      cfg.adminRole ||
      map.admin ||
      capMap.admin ||
      roles.admin ||
      DEFAULT_ROLES.admin,
  };
}

function capabilityNames() {
  return {
    read: 'cap-nocodb-read',
    edit: 'cap-nocodb-edit',
  };
}

function normalizeRole(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    let best = null;
    let bestRank = -1;
    for (const item of value) {
      const role = normalizeRole(item);
      if (!role) continue;
      const rank = ROLE_PRIORITY[role] ?? 0;
      if (rank > bestRank) {
        best = role;
        bestRank = rank;
      }
    }
    return best;
  }
  let role = value;
  if (isPlainObject(role)) {
    role =
      role.role ||
      role.orgRole ||
      role.org_role ||
      role.workspaceRole ||
      role.workspace_role ||
      role.accessLevel ||
      role.level ||
      role.name;
  }
  if (typeof role !== 'string') return null;
  role = role.trim().toLowerCase();
  if (!role) return null;
  role = role.replace(/^(?:org|organization|workspace)[-_:]/i, '');
  if (role === 'none' || role === 'no-access' || role === 'no_access' || role === 'disabled') {
    return null;
  }
  if (role === 'admin') role = 'owner';
  return role;
}

function roleFromObject(obj) {
  if (!isPlainObject(obj)) return normalizeRole(obj);
  for (const key of [
    'role',
    'orgRole',
    'org_role',
    'orgLevelRole',
    'workspaceRole',
    'workspace_role',
    'accessLevel',
    'access_level',
    'level',
    'roles',
  ]) {
    if (obj[key] !== undefined) {
      const role = normalizeRole(obj[key]);
      if (role) return role;
    }
  }
  return null;
}

function groupName(entry) {
  if (typeof entry === 'string') return entry;
  if (isPlainObject(entry)) {
    return entry.cn || entry.name || entry.displayName || entry.id || '';
  }
  return '';
}

function normalizeMember(raw, fallbackKey) {
  let value = raw;
  let key = typeof fallbackKey === 'string' ? fallbackKey : undefined;
  if (Array.isArray(value)) {
    value = { capabilities: value };
  } else if (typeof value === 'string') {
    value = { capabilities: [value] };
  }
  if (!isPlainObject(value)) value = {};

  const emailRaw =
    value.email ||
    value.mail ||
    value.emailAddress ||
    value.mailAddress ||
    (key && key.includes('@') ? key : undefined);
  const usernameRaw =
    value.username ||
    value.userName ||
    value.login ||
    value.uid ||
    (key && !key.includes('@') ? key : undefined);
  const memberIdRaw = value.id || value.memberId || value.member_id || usernameRaw || emailRaw;

  const email = emailRaw ? String(emailRaw).trim().toLowerCase() : undefined;
  const username = usernameRaw ? String(usernameRaw).trim().toLowerCase() : undefined;

  const capabilities = new Set();
  const addCap = (cap) => {
    if (typeof cap === 'string' && cap.trim()) capabilities.add(cap.trim().toLowerCase());
  };
  if (Array.isArray(value.capabilities)) value.capabilities.forEach(addCap);
  else if (typeof value.capabilities === 'string') {
    value.capabilities.split(/[,\s]+/).forEach(addCap);
  }
  const groupsSource =
    value.groups || value.memberOf || value.member_of || value.groupNames || [];
  const groups = [];
  if (Array.isArray(groupsSource)) {
    for (const entry of groupsSource) {
      const name = groupName(entry);
      if (!name) continue;
      groups.push(String(name).trim());
      if (String(name).trim().toLowerCase().startsWith('cap-')) addCap(name);
    }
  } else if (typeof groupsSource === 'string') {
    for (const entry of groupsSource.split(/[,\s]+/)) {
      if (!entry) continue;
      groups.push(entry);
      if (entry.toLowerCase().startsWith('cap-')) addCap(entry);
    }
  }
  if (isPlainObject(value.capabilities)) {
    for (const [cap, enabled] of Object.entries(value.capabilities)) {
      if (enabled === true || enabled === 1) addCap(cap);
    }
  }

  const aliases = new Set();
  if (email) aliases.add(email);
  if (username) aliases.add(username);
  if (memberIdRaw) aliases.add(String(memberIdRaw).trim().toLowerCase());

  const active = value.active !== false && value.disabled !== true && value.suspended !== true;

  return {
    email,
    username,
    memberId: memberIdRaw ? String(memberIdRaw).trim() : undefined,
    displayName: value.displayName || value.name,
    capabilities,
    groups,
    aliases,
    active,
  };
}

function looksLikeMember(value) {
  if (!isPlainObject(value)) return false;
  return (
    value.email !== undefined ||
    value.username !== undefined ||
    value.capabilities !== undefined ||
    value.memberOf !== undefined ||
    value.member_id !== undefined
  );
}

function memberListFromSource(source) {
  if (source === null || source === undefined) return [];
  if (Array.isArray(source)) {
    return source.map((raw, index) => normalizeMember(raw, undefined, index));
  }
  if (isPlainObject(source)) {
    for (const key of ['users', 'members', 'list', 'items', 'identities']) {
      if (Array.isArray(source[key])) {
        return source[key].map((raw) => normalizeMember(raw));
      }
      if (isPlainObject(source[key])) {
        return Object.entries(source[key]).map(([entryKey, raw]) =>
          normalizeMember(raw, entryKey),
        );
      }
    }
    if (isPlainObject(source.data)) return memberListFromSource(source.data);
    if (looksLikeMember(source)) return [normalizeMember(source)];
    return Object.entries(source).map(([entryKey, raw]) => normalizeMember(raw, entryKey));
  }
  return [];
}

function normalizeObservedRole(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    let best = null;
    let bestRank = -1;
    for (const entry of value) {
      const role = normalizeRole(entry);
      if (!role) continue;
      const rank = ROLE_PRIORITY[role] ?? 0;
      if (rank > bestRank) {
        best = role;
        bestRank = rank;
      }
    }
    return best;
  }
  if (typeof value === 'string') return normalizeRole(value);
  if (isPlainObject(value)) {
    if (value.roles !== undefined) return normalizeObservedRole(value.roles);
    if (value.role !== undefined) return normalizeRole(value.role);
    if (value.orgRole !== undefined) return normalizeRole(value.orgRole);
    if (value.org_role !== undefined) return normalizeRole(value.org_role);
    if (value.orgLevelRole !== undefined) return normalizeRole(value.orgLevelRole);
    if (value.workspaceRole !== undefined) return normalizeRole(value.workspaceRole);
    if (value.workspace_role !== undefined) return normalizeRole(value.workspace_role);
    if (value.accessLevel !== undefined) return normalizeRole(value.accessLevel);
    if (value.level !== undefined) return normalizeRole(value.level);
    if (typeof value.ok === 'boolean') return null;
  }
  return null;
}

function observedUserRecord(item, fallbackKey) {
  if (typeof item === 'string') {
    if (fallbackKey !== undefined) {
      return { aliases: [fallbackKey], role: normalizeRole(item) };
    }
    return null;
  }
  if (Array.isArray(item)) {
    if (item.length === 2 && typeof item[0] === 'string') {
      return { aliases: [item[0]], role: normalizeObservedRole(item[1]) };
    }
    if (fallbackKey !== undefined) {
      return { aliases: [fallbackKey], role: normalizeObservedRole(item) };
    }
    return null;
  }
  if (!isPlainObject(item)) {
    if (fallbackKey !== undefined) {
      return { aliases: [fallbackKey], role: normalizeObservedRole(item) };
    }
    return null;
  }

  const source = isPlainObject(item.user)
    ? { ...item, ...item.user }
    : isPlainObject(item.member)
      ? { ...item, ...item.member }
      : item;

  const aliases = new Set();
  const addAlias = (value) => {
    if (typeof value === 'string' && value.trim()) aliases.add(value.trim().toLowerCase());
  };
  addAlias(source.email);
  addAlias(source.mail);
  addAlias(source.emailAddress);
  addAlias(source.username);
  addAlias(source.userName);
  addAlias(source.login);
  addAlias(source.id);
  addAlias(source.memberId);
  addAlias(source.member_id);
  addAlias(source.userId);
  addAlias(source.user_id);
  addAlias(source.account);
  if (typeof source.user === 'string') addAlias(source.user);
  if (typeof source.member === 'string') addAlias(source.member);
  if (fallbackKey) addAlias(fallbackKey);

  let role = normalizeObservedRole(source);
  if (!role && isPlainObject(source.rolesByOrg)) role = normalizeObservedRole(source.rolesByOrg);
  if (!role && isPlainObject(source.roles)) role = normalizeObservedRole(source.roles);
  if (!role && item !== source) role = normalizeObservedRole(item);

  if (aliases.size === 0) return null;
  return { aliases: [...aliases], role };
}

function ingestObserved(source, records, fallbackKey) {
  if (source === null || source === undefined) return;
  if (isThenable(source)) return;

  if (typeof source === 'function') return;

  if (Array.isArray(source)) {
    if (fallbackKey !== undefined) {
      const rec = observedUserRecord(source, fallbackKey);
      if (rec) records.push(rec);
      return;
    }
    for (const item of source) {
      const rec = observedUserRecord(item);
      if (rec) records.push(rec);
    }
    return;
  }

  if (typeof source === 'string') {
    if (fallbackKey !== undefined) {
      const rec = observedUserRecord(source, fallbackKey);
      if (rec) records.push(rec);
    }
    return;
  }

  if (!isPlainObject(source)) return;

  const hasIdentity =
    source.email !== undefined ||
    source.username !== undefined ||
    source.user !== undefined ||
    source.member !== undefined ||
    source.id !== undefined ||
    source.memberId !== undefined ||
    source.userId !== undefined;
  const hasRoleField =
    source.role !== undefined ||
    source.orgRole !== undefined ||
    source.org_role !== undefined ||
    source.orgLevelRole !== undefined ||
    source.workspaceRole !== undefined ||
    source.workspace_role !== undefined ||
    source.accessLevel !== undefined;
  const isUserObject = hasIdentity && (hasRoleField || source.roles !== undefined || source.email !== undefined || source.username !== undefined || typeof source.user === 'string' || typeof source.member === 'string');

  if (fallbackKey !== undefined && !source.users && !source.members && !source.roles && !source.role && !source.email && !source.username) {
    const rec = observedUserRecord(source, fallbackKey);
    if (rec) records.push(rec);
    return;
  }

  if (
    isUserObject &&
    !Array.isArray(source.users) &&
    !Array.isArray(source.members) &&
    !isPlainObject(source.user) &&
    !isPlainObject(source.member)
  ) {
    const rec = observedUserRecord(source, fallbackKey);
    if (rec) records.push(rec);
    if (isPlainObject(source.roles) && !hasRoleField) {
      ingestObserved(source.roles, records);
    }
    if (isPlainObject(source.orgRoles) && !hasRoleField) {
      ingestObserved(source.orgRoles, records);
    }
    return;
  }

  const containerKeys = [
    'users',
    'members',
    'list',
    'items',
    'data',
    'result',
    'results',
    'accounts',
    'orgRoles',
    'org_roles',
    'orgLevelRoles',
    'org_level_roles',
    'roles',
    'roleAssignments',
    'assignments',
  ];

  let handledContainer = false;
  for (const key of ['users', 'members', 'list', 'items', 'accounts']) {
    if (source[key] !== undefined) {
      handledContainer = true;
      ingestObserved(source[key], records);
    }
  }
  if (source.data !== undefined && !Array.isArray(source.data)) {
    handledContainer = true;
    ingestObserved(source.data, records);
  } else if (Array.isArray(source.data)) {
    handledContainer = true;
    ingestObserved(source.data, records);
  }
  if (source.result !== undefined) {
    handledContainer = true;
    ingestObserved(source.result, records);
  }
  if (source.results !== undefined) {
    handledContainer = true;
    ingestObserved(source.results, records);
  }
  for (const key of [
    'orgRoles',
    'org_roles',
    'orgLevelRoles',
    'org_level_roles',
    'roleAssignments',
    'assignments',
  ]) {
    if (source[key] !== undefined) {
      handledContainer = true;
      ingestObserved(source[key], records);
    }
  }
  if (isPlainObject(source.roles)) {
    handledContainer = true;
    ingestObserved(source.roles, records);
  } else if (Array.isArray(source.roles)) {
    handledContainer = true;
    ingestObserved(source.roles, records);
  }

  for (const [key, value] of Object.entries(source)) {
    if (containerKeys.includes(key)) continue;
    if (key === 'user' || key === 'member' || key === 'id') continue;
    if (isPlainObject(value) || Array.isArray(value) || typeof value === 'string') {
      const rec = observedUserRecord(value, key);
      if (rec) records.push(rec);
    }
  }

  // A single user object with only a keyed-role map still contributes its aliases.
  if (!handledContainer && isUserObject) {
    const rec = observedUserRecord(source, fallbackKey);
    if (rec) records.push(rec);
  }
}

function normalizeObserved(source) {
  const records = [];
  ingestObserved(source, records);
  const merged = [];
  for (const record of records) {
    if (!record || !record.aliases || record.aliases.length === 0) continue;
    const aliases = new Set(record.aliases);
    let existing = null;
    for (const candidate of merged) {
      for (const alias of aliases) {
        if (candidate.aliases.has(alias)) {
          existing = candidate;
          break;
        }
      }
      if (existing) break;
    }
    if (existing) {
      for (const alias of aliases) existing.aliases.add(alias);
      if (!existing.role && record.role) existing.role = record.role;
    } else {
      merged.push({ aliases, role: record.role || null });
    }
  }
  return merged.filter((record) => record.role);
}

function chooseIntendedSource(cfg, ctx) {
  const container = isPlainObject(ctx) ? ctx : {};
  for (const value of [
    container.intended,
    container.intendedMembers,
    container.lldap,
    container.members,
    container.identity,
    cfg.intended,
    cfg.intendedMembers,
    cfg.members,
  ]) {
    if (value !== undefined && value !== null) {
      if (isPlainObject(value) && typeof value.listMembers === 'function') {
        return value.listMembers();
      }
      return value;
    }
  }
  if (isPlainObject(container.identity) && typeof container.identity.listMembers === 'function') {
    return container.identity.listMembers();
  }
  return undefined;
}

function chooseObservedSource(cfg, ctx) {
  const container = isPlainObject(ctx) ? ctx : {};
  const observedObject = isPlainObject(container.observed) ? container.observed : undefined;
  for (const value of [
    container.observedRoles,
    container.nocodbRoles,
    container.observed,
    container.nocodb,
    cfg.observedRoles,
    cfg.observed,
  ]) {
    if (value !== undefined && value !== null) {
      if (isPlainObject(value) && typeof value.listUsers === 'function') {
        return value.listUsers();
      }
      if (isPlainObject(value) && typeof value.listMembers === 'function') {
        return value.listMembers();
      }
      return value;
    }
  }
  if (observedObject && typeof observedObject.listUsers === 'function') {
    return observedObject.listUsers();
  }
  return undefined;
}

function expectedRoleFor(member, cfg) {
  if (!member.active) return null;
  const { read, edit } = capabilityNames();
  const mapping = roleMapping(cfg);
  if (member.capabilities.has(edit)) return mapping.edit;
  if (member.capabilities.has(read)) return mapping.read;
  return null;
}

function identifiersForMember(member) {
  return new Set(member.aliases);
}

function pickIdentifier(member) {
  return member.email || member.username || member.memberId || [...member.aliases][0] || 'unknown';
}

function buildReconcileReport(cfg, ctx, intendedSource, observedSource) {
  const members = memberListFromSource(intendedSource);
  const observed = normalizeObserved(observedSource);
  const ignoredRoles = new Set(
    (Array.isArray(cfg.ignoreRoles) ? cfg.ignoreRoles : cfg.unmanagedRoles || [])
      .map((role) => normalizeRole(role))
      .filter(Boolean),
  );
  const items = [];
  const matchedObserved = new Set();

  for (const member of members) {
    if (member.aliases.size === 0) continue;
    const expected = expectedRoleFor(member, cfg);
    let matchIndex = -1;
    for (let index = 0; index < observed.length; index += 1) {
      for (const alias of member.aliases) {
        if (observed[index].aliases.has(alias)) {
          matchIndex = index;
          break;
        }
      }
      if (matchIndex !== -1) break;
    }
    const actual = matchIndex === -1 ? null : observed[matchIndex].role;
    if (matchIndex !== -1) matchedObserved.add(matchIndex);

    const identifier = pickIdentifier(member);
    const aliases = [...member.aliases];
    if (expected && !actual) {
      items.push({
        id: `nocodb:role:${identifier}`,
        kind: 'missing',
        resource: `nocodb:org-role:${identifier}`,
        message: `Missing NocoDB org role "${expected}" for ${identifier}`,
        expected,
        actual: null,
        repairable: !ignoredRoles.has(expected),
        email: member.email,
        username: member.username,
        memberId: member.memberId,
        aliases,
        capabilities: [...member.capabilities],
      });
    } else if (expected && actual && expected !== actual) {
      items.push({
        id: `nocodb:role:${identifier}`,
        kind: 'mismatched',
        resource: `nocodb:org-role:${identifier}`,
        message: `NocoDB org role for ${identifier} is "${actual}", expected "${expected}"`,
        expected,
        actual,
        repairable: true,
        email: member.email,
        username: member.username,
        memberId: member.memberId,
        aliases,
        capabilities: [...member.capabilities],
      });
    } else if (!expected && actual) {
      items.push({
        id: `nocodb:role:${identifier}`,
        kind: 'extra',
        resource: `nocodb:org-role:${identifier}`,
        message: `Unexpected NocoDB org role "${actual}" for ${identifier}; no NocoDB capability intended`,
        expected: null,
        actual,
        repairable: !ignoredRoles.has(actual),
        email: member.email,
        username: member.username,
        memberId: member.memberId,
        aliases,
        capabilities: [...member.capabilities],
      });
    }
  }

  for (let index = 0; index < observed.length; index += 1) {
    if (matchedObserved.has(index)) continue;
    const record = observed[index];
    const actual = record.role;
    if (!actual || ignoredRoles.has(actual)) continue;
    const identifier = [...record.aliases][0] || `observed-${index}`;
    items.push({
      id: `nocodb:role:${identifier}`,
      kind: 'extra',
      resource: `nocodb:org-role:${identifier}`,
      message: `Observed NocoDB org role "${actual}" for ${identifier} has no matching intended member`,
      expected: null,
      actual,
      repairable: true,
      aliases: [...record.aliases],
    });
  }

  items.sort((a, b) => a.id.localeCompare(b.id));
  const checkedAt = new Date().toISOString();
  return {
    pluginId: PLUGIN_ID,
    status: items.length === 0 ? 'clean' : 'drift',
    driftCount: items.length,
    items,
    inSync: items.length === 0,
    summary:
      items.length === 0
        ? 'NocoDB org roles match intended lldap capabilities'
        : `${items.length} NocoDB role drift item(s) detected`,
    checkedAt,
  };
}

function effectForRoleAssign(memberInfo, role, capabilities = []) {
  const identifier = memberInfo.email || memberInfo.username || memberInfo.memberId || memberInfo.identifier;
  return {
    type: 'nocodb.role.assign',
    payload: {
      email: memberInfo.email || null,
      username: memberInfo.username || null,
      memberId: memberInfo.memberId || null,
      role,
      capabilities,
      mode: 'ensure',
    },
    idempotencyKey: `nocodb:role:${identifier}:${role}`,
  };
}

function effectForRoleRemove(memberInfo, role) {
  const identifier = memberInfo.email || memberInfo.username || memberInfo.memberId || memberInfo.identifier;
  return {
    type: 'nocodb.role.remove',
    payload: {
      email: memberInfo.email || null,
      username: memberInfo.username || null,
      memberId: memberInfo.memberId || null,
      role: role || null,
      mode: 'role-assignment-only',
      destructive: false,
    },
    idempotencyKey: `nocodb:role:${identifier}:remove${role ? `:${role}` : ''}`,
  };
}

function isConfigured(cfg) {
  const baseUrl = cfg.baseUrl || cfg.url || cfg.instanceUrl || cfg.nocodbUrl;
  const token = cfg.apiToken || cfg.token || cfg.adminToken || cfg.xcToken;
  return Boolean(
    (typeof baseUrl === 'string' && baseUrl.trim() && typeof token === 'string' && token.trim()) ||
      typeof cfg.probe === 'function' ||
      typeof cfg.healthProbe === 'function',
  );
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
    if (typeof result.then === 'function') return null;
    const explicit = normalizeStatus(result.status);
    if (explicit) {
      return {
        name: typeof result.name === 'string' && result.name ? result.name : name,
        status: explicit,
        ...(result.message ? { message: String(result.message) } : {}),
      };
    }
    if (result.ok === false || result.success === false) {
      return {
        name,
        status: 'down',
        ...(result.message ? { message: String(result.message) } : {}),
      };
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
  if (typeof result.ok === 'boolean' || typeof result.status === 'number') {
    // Fetch Response-like object.
    const httpOk = result.ok === true || (result.status >= 200 && result.status < 400);
    return {
      name,
      status: httpOk ? 'ok' : 'down',
      message: typeof result.status === 'number' ? `HTTP ${result.status}` : undefined,
    };
  }
  return { name, status: 'ok' };
}

function healthReport(probes, details = {}) {
  const counts = { ok: 0, degraded: 0, down: 0, unknown: 0 };
  let worst = 'ok';
  const severity = { ok: 0, unknown: 1, degraded: 2, down: 3 };
  for (const probe of probes) {
    counts[probe.status] = (counts[probe.status] || 0) + 1;
    if (severity[probe.status] > severity[worst]) worst = probe.status;
  }
  const status = probes.length === 0 ? 'unknown' : worst;
  return {
    pluginId: PLUGIN_ID,
    status,
    probes,
    total: probes.length,
    counts,
    summary: probes.map((probe) => `${probe.name}: ${probe.status}`).join('; '),
    checkedAt: new Date().toISOString(),
    details,
  };
}

function probeUrl(cfg) {
  if (typeof cfg.healthUrl === 'string' && cfg.healthUrl.trim()) {
    return cfg.healthUrl.trim();
  }
  if (typeof cfg.probeUrl === 'string' && cfg.probeUrl.trim()) {
    return cfg.probeUrl.trim();
  }
  const baseRaw = cfg.baseUrl || cfg.url || cfg.instanceUrl || cfg.nocodbUrl || '';
  const base = String(baseRaw).replace(/\/+$/, '');
  const workspaceId = cfg.workspaceId || cfg.workspace;
  const baseId = cfg.baseId || cfg.base;
  if (workspaceId) return `${base}/api/v2/meta/workspaces/${encodeURIComponent(workspaceId)}`;
  if (baseId) return `${base}/api/v2/meta/bases/${encodeURIComponent(baseId)}`;
  return `${base}/api/v1/health`;
}

function invokeConfigProbe(cfg, ctx) {
  const candidates = [
    cfg.probe,
    cfg.healthProbe,
    ctx && ctx.probe,
    ctx && ctx.healthProbe,
    ctx && ctx.nocodb && ctx.nocodb.health,
    ctx && ctx.nocodb && ctx.nocodb.ping,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'function') return candidate;
  }
  return null;
}

const PROVIDES = Object.freeze([
  Object.freeze({ interface: 'tables/v1', kind: 'upstream-adapter' }),
]);

const SOVEREIGNTY = Object.freeze({
  runsOn: 'self-hosted',
  upstream: Object.freeze({
    name: 'NocoDB',
    license: 'AGPL-3.0',
    project: 'https://github.com/nocodb/nocodb',
  }),
  dataLocation: 'NocoDB database on the deployment (its own Postgres)',
  externalServices: Object.freeze([]),
  exitPath:
    'Export each base from NocoDB (CSV or the NocoDB API) or dump its Postgres database; switch capabilityProviders["tables/v1"] to another provider.',
});

export function createNocodbPlugin(config = {}) {
  const baseConfig = isPlainObject(config) ? config : {};

  const plugin = {
    id: PLUGIN_ID,
    contractVersion: 2,
    provides: PROVIDES,
    sovereignty: SOVEREIGNTY,
    capabilities: CAPABILITIES,
    versionPins: VERSION_PINS,

    onUserProvisioned(context, member) {
      const cfg = mergeConfig(baseConfig, context);
      const normalized = normalizeMember(member || {});
      const identifier = pickIdentifier(normalized);
      const role = expectedRoleFor(normalized, cfg) || roleMapping(cfg).read;
      const capabilities = [...normalized.capabilities];
      const effects = [
        {
          ...effectForRoleAssign(
            {
              email: normalized.email,
              username: normalized.username,
              memberId: normalized.memberId,
            },
            role,
            capabilities,
          ),
          type: 'nocodb.user.provision',
          payload: {
            email: normalized.email || null,
            username: normalized.username || null,
            displayName: normalized.displayName || normalized.username || normalized.email || identifier,
            role,
            groups: normalized.groups,
            capabilities,
            workspaceId: cfg.workspaceId || cfg.workspace || null,
            createOnly: true,
          },
          idempotencyKey: `nocodb:user:${identifier}`,
        },
      ];
      return makeEffects(PLUGIN_ID, effects);
    },

    onAccessChanged(context, event = {}) {
      const cfg = mergeConfig(baseConfig, context);
      const groups = Array.isArray(event.groups) ? event.groups : [];
      const caps = new Set(
        (Array.isArray(event.capabilities) ? event.capabilities : []).map((cap) =>
          String(cap).trim().toLowerCase(),
        ),
      );
      for (const group of groups) {
        if (typeof group === 'string' && group.toLowerCase().startsWith('cap-')) {
          caps.add(group.toLowerCase());
        }
      }
      const memberInfo = {
        email: event.email || (typeof event.memberId === 'string' && event.memberId.includes('@') ? event.memberId : undefined),
        username: event.username || (typeof event.memberId === 'string' && !event.memberId.includes('@') ? event.memberId : undefined),
        memberId: event.memberId,
      };
      const mapping = roleMapping(cfg);
      const wanted = caps.has('cap-nocodb-edit')
        ? mapping.edit
        : caps.has('cap-nocodb-read')
          ? mapping.read
          : null;
      const identifier = memberInfo.email || memberInfo.username || memberInfo.memberId || 'unknown';

      if (event.change === 'revoked' || wanted === null) {
        const effects = [
          {
            type: 'nocodb.access.revoke',
            payload: {
              ...memberInfo,
              groups,
              capabilities: [...caps],
              mode: 'remove-role-preserve-user',
              destructive: false,
            },
            idempotencyKey: `nocodb:access:${identifier}:revoke:${event.change || 'sync'}`,
          },
        ];
        return makeEffects(PLUGIN_ID, effects);
      }

      const effects = [
        {
          type: 'nocodb.access.sync',
          payload: {
            ...memberInfo,
            role: wanted,
            groups,
            capabilities: [...caps],
            mode: 'ensure-role',
            destructive: false,
          },
          idempotencyKey: `nocodb:access:${identifier}:${wanted}`,
        },
      ];
      return makeEffects(PLUGIN_ID, effects);
    },

    reconcile(context = {}) {
      const cfg = mergeConfig(baseConfig, context);
      let intended = chooseIntendedSource(cfg, context);
      let observed = chooseObservedSource(cfg, context);
      const invoke = (value) =>
        typeof value === 'function' ? value(context) : value;
      try {
        intended = invoke(intended);
        observed = invoke(observed);
      } catch (error) {
        if (isThenable(intended) || isThenable(observed)) {
          return Promise.all([
            Promise.resolve(intended),
            Promise.resolve(observed),
          ]).then(([intendedValue, observedValue]) =>
            buildReconcileReport(cfg, context, intendedValue, observedValue),
          );
        }
        throw error;
      }
      if (isThenable(intended) || isThenable(observed)) {
        return Promise.all([
          Promise.resolve(intended),
          Promise.resolve(observed),
        ]).then(([intendedValue, observedValue]) =>
          buildReconcileReport(cfg, context, intendedValue, observedValue),
        );
      }
      return buildReconcileReport(cfg, context, intended, observed);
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
        let parsedIdentifier = null;
        for (const candidate of [item.resource, item.id]) {
          if (typeof candidate !== 'string') continue;
          const match = candidate.match(/(?:org-role|role)[:/](.+)$/);
          if (match) {
            parsedIdentifier = match[1];
            break;
          }
        }
        if (!parsedIdentifier && typeof item.id === 'string') {
          parsedIdentifier = item.id.slice(item.id.lastIndexOf(':') + 1);
        }
        const identifier =
          item.email ||
          item.username ||
          item.memberId ||
          (item.aliases && item.aliases[0]) ||
          parsedIdentifier ||
          item.id ||
          'unknown';
        const info = {
          email:
            item.email ||
            (typeof identifier === 'string' && identifier.includes('@') ? identifier : null),
          username:
            item.username ||
            (typeof identifier === 'string' && !identifier.includes('@') ? identifier : null),
          memberId: item.memberId || null,
          identifier,
        };
        const expected = normalizeRole(item.expected);
        const actual = normalizeRole(item.actual);
        if (item.kind === 'extra' || (!expected && actual)) {
          if (!actual) {
            failed.push({ id: item.id || info.identifier, reason: 'no observed role to remove' });
            continue;
          }
          effects.push(effectForRoleRemove(info, actual));
          repaired.push(item.id || `nocodb:role:${info.identifier}`);
        } else if (expected) {
          effects.push(effectForRoleAssign(info, expected, item.capabilities || []));
          repaired.push(item.id || `nocodb:role:${info.identifier}`);
        } else {
          failed.push({ id: item.id || info.identifier, reason: 'no target role in drift item' });
        }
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
      if (!isConfigured(cfg)) {
        return healthReport([
          {
            name: 'configuration',
            status: 'unknown',
            message: 'NocoDB base URL and API token are not configured',
          },
        ]);
      }

      const probeFn = invokeConfigProbe(cfg, context);
      if (probeFn) {
        try {
          const result = probeFn(context, { pluginId: PLUGIN_ID, config: cfg });
          if (isThenable(result)) {
            return Promise.resolve(result)
              .then((value) => {
                const probe = normalizeProbeOutcome(value, 'workspace');
                return healthReport([probe]);
              })
              .catch((error) =>
                healthReport([
                  {
                    name: 'workspace',
                    status: 'down',
                    message: String((error && error.message) || error),
                  },
                ]),
              );
          }
          return healthReport([normalizeProbeOutcome(result, 'workspace')]);
        } catch (error) {
          return healthReport([
            {
              name: 'workspace',
              status: 'down',
              message: String((error && error.message) || error),
            },
          ]);
        }
      }

      const url = probeUrl(cfg);
      const token = cfg.apiToken || cfg.token || cfg.adminToken || cfg.xcToken;
      const fetchFn = cfg.fetch || (context && context.fetch) || globalThis.fetch;
      if (typeof fetchFn !== 'function') {
        return healthReport([
          { name: 'workspace', status: 'down', message: 'fetch is unavailable' },
        ]);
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

      const request = {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'xc-token': String(token || ''),
          Authorization: `Bearer ${String(token || '')}`,
        },
        ...(signal ? { signal } : {}),
      };

      try {
        const response = fetchFn(url, request);
        if (isThenable(response)) {
          return Promise.resolve(response)
            .then((result) => {
              const probe = normalizeProbeOutcome(result, 'workspace');
              return healthReport([{ ...probe, details: { url } }], { url });
            })
            .catch((error) =>
              healthReport(
                [
                  {
                    name: 'workspace',
                    status: 'down',
                    message: String((error && error.message) || error),
                    details: { url },
                  },
                ],
                { url },
              ),
            );
        }
        return healthReport([{ ...normalizeProbeOutcome(response, 'workspace'), details: { url } }], {
          url,
        });
      } catch (error) {
        return healthReport([
          {
            name: 'workspace',
            status: 'down',
            message: String((error && error.message) || error),
            details: { url },
          },
        ]);
      }
    },
  };

  return plugin;
}

export default createNocodbPlugin;
