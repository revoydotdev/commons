/**
 * Type declarations for @plinth/core runtime helpers.
 * @license AGPL-3.0-or-later
 */

import type { HealthReport, HealthStatus } from '@plinth/contracts';

import type { Plugin, ProviderKind, Sovereignty } from './plugin.js';

export type {
  Plugin,
  ProviderKind,
  RunsOn,
  ProvidedInterface,
  ExternalService,
  UpstreamProject,
  Sovereignty,
} from './plugin.js';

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

export const PROVIDER_KINDS: readonly ProviderKind[];
export const RUNS_ON: readonly ('self-hosted' | 'member-hardware' | 'third-party' | 'mixed')[];

export interface ManifestValidation {
  readonly ok: boolean;
  readonly contractVersion: 1 | 2 | null;
  /** Actionable, secret-free messages. */
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}
export function validatePluginManifest(plugin: unknown): ManifestValidation;

export interface CapabilityRegistryOptions {
  readonly plugins?: readonly Plugin[];
  /** Interface id -> provider plugin id. Every key is treated as required. */
  readonly capabilityProviders?: Readonly<Record<string, string>>;
  /** Further interface ids that must have a provider. */
  readonly required?: readonly string[];
}

/** Plain data, safe to JSON.stringify. */
export interface CapabilityDescription {
  readonly interfaces: readonly {
    readonly interface: string;
    readonly required: boolean;
    /** null when no provider is configured. */
    readonly provider: {
      readonly pluginId: string;
      readonly kind: ProviderKind;
      readonly sovereignty: Sovereignty;
    } | null;
    /** Ids of every loaded plugin that provides this interface. */
    readonly candidates: readonly string[];
  }[];
}

export interface CapabilityRegistry {
  /** Provider plugin for an interface, or null when none is configured. */
  resolve(interfaceId: string): Plugin | null;
  /** One probe per interface; an interface with no provider is `unknown`. */
  health(context?: unknown): Promise<HealthReport>;
  describe(): CapabilityDescription;
}
export function createCapabilityRegistry(options?: CapabilityRegistryOptions): CapabilityRegistry;
