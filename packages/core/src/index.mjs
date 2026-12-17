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

export { createJobQueue } from './jobs.mjs';
export { createCommandBus } from './commands.mjs';
export { createInMemoryIdentityAdapter } from './identity.mjs';
export { createLldapAutheliaAdapter } from './lldap-adapter.mjs';

export { validatePluginManifest, PROVIDER_KINDS, RUNS_ON } from './manifest.mjs';
export { createCapabilityRegistry } from './registry.mjs';
