/**
 * Organization configuration and policy defaults for the Commons kernel.
 * Every value here is org-agnostic; deployments override via configuration.
 * @license AGPL-3.0-or-later
 */

/**
 * Default policy vocabulary. Group names are matched verbatim against the
 * identity provider's group list.
 * @type {Readonly<{
 *   roleGroups: Readonly<{ admins: string, members: string }>,
 *   siloPrefix: string,
 *   capabilityPrefix: string,
 *   hiddenSilos: readonly string[],
 *   superAdmins: readonly string[]
 * }>}
 */
export const DEFAULT_POLICY_CONFIG = Object.freeze({
  roleGroups: Object.freeze({
    admins: 'org-admins',
    members: 'org-members',
  }),
  siloPrefix: 'proj-',
  capabilityPrefix: 'cap-',
  hiddenSilos: Object.freeze(['proj-superadmin']),
  superAdmins: Object.freeze([]),
});

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DOMAIN_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isHttpUrl(value) {
  if (!isNonEmptyString(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.length > 0;
  } catch {
    return false;
  }
}

/**
 * Validate a policy configuration object.
 * `hiddenSilos` and `superAdmins` may be omitted (runtime resolution falls
 * back to the defaults) but must be arrays of non-empty strings when present.
 * @param {unknown} policy
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validatePolicyConfig(policy) {
  const errors = [];
  if (!isPlainObject(policy)) {
    return { ok: false, errors: ['policy must be an object'] };
  }

  if (!isPlainObject(policy.roleGroups)) {
    errors.push('policy.roleGroups must be an object');
  } else {
    if (!isNonEmptyString(policy.roleGroups.admins)) {
      errors.push('policy.roleGroups.admins must be a non-empty string');
    }
    if (!isNonEmptyString(policy.roleGroups.members)) {
      errors.push('policy.roleGroups.members must be a non-empty string');
    }
    if (
      isNonEmptyString(policy.roleGroups.admins) &&
      isNonEmptyString(policy.roleGroups.members) &&
      policy.roleGroups.admins.trim() === policy.roleGroups.members.trim()
    ) {
      errors.push('policy.roleGroups.admins and policy.roleGroups.members must be different groups');
    }
  }

  if (!isNonEmptyString(policy.siloPrefix) || /\s/.test(policy.siloPrefix)) {
    errors.push('policy.siloPrefix must be a non-empty string without whitespace');
  }
  if (!isNonEmptyString(policy.capabilityPrefix) || /\s/.test(policy.capabilityPrefix)) {
    errors.push('policy.capabilityPrefix must be a non-empty string without whitespace');
  }
  if (
    isNonEmptyString(policy.siloPrefix) &&
    isNonEmptyString(policy.capabilityPrefix) &&
    policy.siloPrefix === policy.capabilityPrefix
  ) {
    errors.push('policy.siloPrefix and policy.capabilityPrefix must be different');
  }

  if (policy.hiddenSilos !== undefined) {
    if (!Array.isArray(policy.hiddenSilos)) {
      errors.push('policy.hiddenSilos must be an array of strings');
    } else if (!policy.hiddenSilos.every(isNonEmptyString)) {
      errors.push('policy.hiddenSilos must contain only non-empty strings');
    }
  }

  if (policy.superAdmins !== undefined) {
    if (!Array.isArray(policy.superAdmins)) {
      errors.push('policy.superAdmins must be an array of strings');
    } else if (!policy.superAdmins.every(isNonEmptyString)) {
      errors.push('policy.superAdmins must contain only non-empty strings');
    }
  }

  return { ok: errors.length === 0, errors };
}

const INTERFACE_PATTERN = /^[a-z][a-z0-9-]*\/v[0-9]+$/;
const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9-]*$/;

/**
 * Validate the optional `capabilityProviders` map: interface id (for example
 * `tables/v1`) to the id of the one plugin that provides it.
 * @param {unknown} value
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateCapabilityProviders(value) {
  if (value === undefined) return { ok: true, errors: [] };
  if (!isPlainObject(value)) {
    return { ok: false, errors: ['capabilityProviders must be an object'] };
  }
  const errors = [];
  for (const [iface, id] of Object.entries(value)) {
    if (!INTERFACE_PATTERN.test(iface)) {
      errors.push(`capabilityProviders key "${iface}" must look like "name/v1"`);
    }
    if (typeof id !== 'string' || !PLUGIN_ID_PATTERN.test(id)) {
      errors.push(`capabilityProviders["${iface}"] must be a lowercase plugin id`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Validate an organisation configuration: identity/URL fields plus policy.
 * @param {unknown} config
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateOrgConfig(config) {
  if (!isPlainObject(config)) {
    return { ok: false, errors: ['config must be an object'] };
  }

  const errors = [];
  const org = config.org;

  if (!isPlainObject(org)) {
    errors.push('org must be an object');
  } else {
    if (!isNonEmptyString(org.name)) {
      errors.push('org.name must be a non-empty string');
    }
    if (!isNonEmptyString(org.shortName)) {
      errors.push('org.shortName must be a non-empty string');
    }
    if (typeof org.slug !== 'string' || !SLUG_PATTERN.test(org.slug)) {
      errors.push('org.slug must be a lowercase slug (a-z, 0-9, hyphen-separated)');
    }
    if (typeof org.domain !== 'string' || !DOMAIN_PATTERN.test(org.domain)) {
      errors.push('org.domain must be a valid domain name');
    }
    if (!isHttpUrl(org.portalUrl)) {
      errors.push('org.portalUrl must be an absolute http(s) URL');
    }
    if (!isHttpUrl(org.cloudUrl)) {
      errors.push('org.cloudUrl must be an absolute http(s) URL');
    }
  }

  const policyResult = validatePolicyConfig(config.policy);
  if (!policyResult.ok) errors.push(...policyResult.errors);

  const providersResult = validateCapabilityProviders(config.capabilityProviders);
  if (!providersResult.ok) errors.push(...providersResult.errors);

  return { ok: errors.length === 0, errors };
}
