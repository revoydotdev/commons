/**
 * Pure, org-agnostic policy helpers. All group vocabulary comes from the
 * supplied policy config; nothing here hardcodes organisation prefixes.
 * @license AGPL-3.0-or-later
 */

import { DEFAULT_POLICY_CONFIG } from './config.mjs';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toStringArray(value) {
  if (value === null || value === undefined) return [];
  if (typeof value === 'string') return [value];
  if (typeof value[Symbol.iterator] === 'function') {
    return [...value].filter((item) => typeof item === 'string');
  }
  return [];
}

/**
 * Merge a partial policy config over the defaults and return a fresh object.
 * @param {Partial<typeof DEFAULT_POLICY_CONFIG>} [policyConfig]
 */
export function resolvePolicyConfig(policyConfig) {
  const cfg = isPlainObject(policyConfig) ? policyConfig : {};
  const roleGroups = isPlainObject(cfg.roleGroups) ? cfg.roleGroups : {};
  const admins = typeof roleGroups.admins === 'string' && roleGroups.admins.trim()
    ? roleGroups.admins
    : DEFAULT_POLICY_CONFIG.roleGroups.admins;
  const members = typeof roleGroups.members === 'string' && roleGroups.members.trim()
    ? roleGroups.members
    : DEFAULT_POLICY_CONFIG.roleGroups.members;
  const siloPrefix = typeof cfg.siloPrefix === 'string' && cfg.siloPrefix.length > 0
    ? cfg.siloPrefix
    : DEFAULT_POLICY_CONFIG.siloPrefix;
  const capabilityPrefix = typeof cfg.capabilityPrefix === 'string' && cfg.capabilityPrefix.length > 0
    ? cfg.capabilityPrefix
    : DEFAULT_POLICY_CONFIG.capabilityPrefix;
  const hiddenSilos = cfg.hiddenSilos !== undefined
    ? [...new Set(toStringArray(cfg.hiddenSilos))]
    : [...DEFAULT_POLICY_CONFIG.hiddenSilos];
  const superAdmins = cfg.superAdmins !== undefined
    ? [...new Set(toStringArray(cfg.superAdmins))]
    : [...DEFAULT_POLICY_CONFIG.superAdmins];

  return {
    roleGroups: { admins, members },
    siloPrefix,
    capabilityPrefix,
    hiddenSilos,
    superAdmins,
  };
}

/**
 * Derive a principal's roles, visible silos, and capabilities from raw group
 * memberships using the supplied policy vocabulary.
 * @param {Iterable<string> | string[]} groups
 * @param {Partial<typeof DEFAULT_POLICY_CONFIG>} [policyConfig]
 */
export function parsePrincipalFromGroups(groups, policyConfig = DEFAULT_POLICY_CONFIG) {
  const policy = resolvePolicyConfig(policyConfig);
  const normalized = [...new Set(toStringArray(groups).map((g) => g.trim()).filter(Boolean))];
  const hidden = new Set(policy.hiddenSilos);
  const superAdminGroups = new Set(policy.superAdmins);

  const isSuperAdmin = normalized.some((group) => superAdminGroups.has(group));
  const isAdmin = isSuperAdmin || normalized.includes(policy.roleGroups.admins);
  const isMember = normalized.includes(policy.roleGroups.members);

  const silos = [];
  const capabilities = [];
  for (const group of normalized) {
    if (group.startsWith(policy.siloPrefix) && !hidden.has(group)) {
      const slug = group.slice(policy.siloPrefix.length);
      if (slug) silos.push(slug);
    } else if (group.startsWith(policy.capabilityPrefix)) {
      const slug = group.slice(policy.capabilityPrefix.length);
      if (slug) capabilities.push(slug);
    }
  }

  return {
    groups: normalized,
    isSuperAdmin,
    isAdmin,
    isMember,
    role: isSuperAdmin ? 'superadmin' : isAdmin ? 'admin' : isMember ? 'member' : 'none',
    silos: [...new Set(silos)],
    capabilities: [...new Set(capabilities)],
    siloPrefix: policy.siloPrefix,
    capabilityPrefix: policy.capabilityPrefix,
    hiddenSilos: [...hidden],
  };
}

function normalizeSlug(value, prefix) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (typeof prefix === 'string' && prefix.length > 0 && trimmed.startsWith(prefix)) {
    return trimmed.slice(prefix.length);
  }
  return trimmed;
}

/**
 * True when the principal holds the capability slug (or is a super-admin).
 * Accepts either a bare slug or a prefixed full group name.
 * @param {ReturnType<typeof parsePrincipalFromGroups>} principal
 * @param {string} capability
 */
export function canAccessCapability(principal, capability) {
  if (!isPlainObject(principal)) return false;
  const slug = normalizeSlug(capability, principal.capabilityPrefix);
  if (!slug) return false;
  if (principal.isSuperAdmin === true) return true;
  if (toStringArray(principal.capabilities).includes(slug)) return true;
  return toStringArray(principal.groups).includes(`${principal.capabilityPrefix ?? ''}${slug}`) && Boolean(principal.capabilityPrefix);
}

/**
 * True when the principal can see/access the silo slug (or is a super-admin).
 * Hidden silos are never accessible through policy helpers.
 * @param {ReturnType<typeof parsePrincipalFromGroups>} principal
 * @param {string} silo
 */
export function canAccessSilo(principal, silo) {
  if (!isPlainObject(principal)) return false;
  if (typeof silo !== 'string') return false;

  const raw = silo.trim();
  if (!raw) return false;

  const prefix = typeof principal.siloPrefix === 'string' ? principal.siloPrefix : '';
  const fullName = prefix && raw.startsWith(prefix) ? raw : `${prefix}${raw}`;
  const hidden = new Set(toStringArray(principal.hiddenSilos));

  if (hidden.has(raw) || hidden.has(fullName)) return false;
  if (principal.isSuperAdmin === true) return true;

  const slug = normalizeSlug(raw, prefix);
  if (!slug) return false;
  return toStringArray(principal.silos).includes(slug);
}
