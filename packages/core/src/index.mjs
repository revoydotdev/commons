/**
 * @plinth/core runtime entry point.
 * @license AGPL-3.0-or-later
 */

export {
  DEFAULT_POLICY_CONFIG,
  validateOrgConfig,
  validatePolicyConfig,
} from './config.mjs';

export {
  resolvePolicyConfig,
  parsePrincipalFromGroups,
  canAccessCapability,
  canAccessSilo,
} from './policy.mjs';

export {
  HEALTH_STATUSES,
  normalizeHealthStatus,
  aggregateHealth,
} from './health.mjs';
