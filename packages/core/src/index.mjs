/**
 * @commons/core runtime entry point.
 * @license AGPL-3.0-or-later
 */

export {
  DEFAULT_POLICY_CONFIG,
  validateOrgConfig,
  validateCapabilityProviders,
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

export {
  HARDWARE_OWNERS,
  validateUsageEvent,
  createUsageLedger,
  buildSovereigntyReport,
  summarizeSovereignty,
  renderSovereigntyMetrics,
} from './sovereignty.mjs';

export {
  AI_CAPABILITIES,
  HARDWARE_POLICIES,
  evaluateAiGrant,
  createAiGovernance,
} from './ai-governance.mjs';
