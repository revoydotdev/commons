/**
 * Type declarations for @plinth/core runtime helpers.
 * @license AGPL-3.0-or-later
 */

import type { HealthReport, HealthStatus } from '@plinth/contracts';

export type { Plugin } from './plugin.js';

export interface PolicyConfig {
  readonly roleGroups: {
    readonly admins: string;
    readonly members: string;
  };
  readonly siloPrefix: string;
  readonly capabilityPrefix: string;
  readonly hiddenSilos: readonly string[];
  readonly superAdmins: readonly string[];
}

export type PartialPolicyConfig = {
  readonly roleGroups?: Partial<PolicyConfig['roleGroups']>;
  readonly siloPrefix?: string;
  readonly capabilityPrefix?: string;
  readonly hiddenSilos?: readonly string[];
  readonly superAdmins?: readonly string[];
};

export const DEFAULT_POLICY_CONFIG: PolicyConfig;

export interface ValidationResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
}

export interface OrgConfig {
  readonly org: {
    readonly name: string;
    readonly shortName: string;
    readonly slug: string;
    readonly domain: string;
    readonly portalUrl: string;
    readonly cloudUrl: string;
  };
  readonly policy: PartialPolicyConfig;
}

export function validatePolicyConfig(policy: unknown): ValidationResult;
export function validateOrgConfig(config: unknown): ValidationResult;

export function resolvePolicyConfig(policyConfig?: PartialPolicyConfig): PolicyConfig;

export interface Principal {
  readonly groups: readonly string[];
  readonly isSuperAdmin: boolean;
  readonly isAdmin: boolean;
  readonly isMember: boolean;
  readonly role: 'superadmin' | 'admin' | 'member' | 'none';
  readonly silos: readonly string[];
  readonly capabilities: readonly string[];
  readonly siloPrefix: string;
  readonly capabilityPrefix: string;
  readonly hiddenSilos: readonly string[];
}

export function parsePrincipalFromGroups(
  groups: Iterable<string> | readonly string[],
  policyConfig?: PartialPolicyConfig,
): Principal;

export function canAccessCapability(principal: Principal, capability: string): boolean;
export function canAccessSilo(principal: Principal, silo: string): boolean;

export const HEALTH_STATUSES: readonly HealthStatus[];

export interface AggregatedHealthProbe {
  readonly name: string;
  readonly status: HealthStatus;
  readonly [key: string]: unknown;
}

export interface AggregatedHealth extends HealthReport {
  readonly status: HealthStatus;
  readonly probes: readonly AggregatedHealthProbe[];
  readonly total: number;
  readonly counts: Readonly<Record<HealthStatus, number>>;
}

export type HealthProbeInput =
  | string
  | { readonly name?: string; readonly status?: unknown; readonly [key: string]: unknown };

export function normalizeHealthStatus(status: unknown): HealthStatus;
export function aggregateHealth(
  probes?:
    | Iterable<HealthProbeInput>
    | Record<string, HealthProbeInput>
    | null,
): AggregatedHealth;
