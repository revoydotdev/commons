/**
 * Type declarations for @commons/core runtime helpers.
 * @license AGPL-3.0-or-later
 */

import type { HealthReport, HealthStatus } from '@commons/contracts';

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
  /** Interface id (for example "tables/v1") to the id of the one plugin that provides it. */
  readonly capabilityProviders?: Readonly<Record<string, string>>;
}

export function validatePolicyConfig(policy: unknown): ValidationResult;
export function validateOrgConfig(config: unknown): ValidationResult;
export function validateCapabilityProviders(value: unknown): ValidationResult;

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

export type HardwareOwner = 'member' | 'organisation' | 'third-party' | 'unknown';
export const HARDWARE_OWNERS: readonly HardwareOwner[];

export interface UsageEvent {
  readonly type: 'inference';
  readonly capability: string;
  readonly model: string;
  readonly providerId: string;
  readonly nodeId: string | null;
  readonly hardwareOwner: HardwareOwner;
  readonly startedAt: string;
  readonly durationMs: number;
  readonly ok: boolean;
}

export interface UsageLedger {
  record(event: UsageEvent): UsageEvent;
  events(range?: { start?: number; end?: number }): UsageEvent[];
  size(): number;
  now(): number;
}

export interface SovereigntyManifest {
  readonly id: string;
  readonly contractVersion?: number;
  readonly provides?: readonly { interface: string; kind: string }[];
  readonly sovereignty?: Readonly<Record<string, unknown>>;
}

export interface SovereigntyReport {
  readonly generatedAt: string;
  readonly window: { start: string; end: string; durationMs: number };
  readonly status: HealthStatus;
  readonly reasons: readonly { status: HealthStatus; reason: string }[];
  readonly overall: {
    events: number;
    hostedShare: number | null;
    unknownShare: number | null;
    ownedShare: number | null;
  };
  readonly capabilities: readonly {
    capability: string;
    basis: 'durationMs' | 'events';
    events: number;
    durationMs: number;
    counts: Record<HardwareOwner, number>;
    share: Record<HardwareOwner, number | null>;
    ownedShare: number;
    hostedShare: number | null;
    unknownShare: number | null;
  }[];
  readonly providers: readonly Record<string, unknown>[];
  readonly dependencies: readonly Record<string, unknown>[];
  readonly flags: readonly Record<string, unknown>[];
}

export function validateUsageEvent(event: unknown): UsageEvent;
export function createUsageLedger(options?: {
  clock?: (() => number) | { now(): number };
  retention?: number;
  maxEvents?: number;
}): UsageLedger;
export function buildSovereigntyReport(options?: {
  manifests?: readonly SovereigntyManifest[];
  usage?: UsageLedger | readonly UsageEvent[];
  window?: { hours?: number; durationMs?: number };
  clock?: (() => number) | { now(): number };
  hostedThreshold?: number;
}): SovereigntyReport;
export function summarizeSovereignty(report: SovereigntyReport): Record<string, unknown>;
export function renderSovereigntyMetrics(report: SovereigntyReport): string;

export type AiCapability = 'ai-captions' | 'ai-translation' | 'ai-transcription' | 'ai-transcript-retention';
export type HardwarePolicy = 'owned-only' | 'allow-hosted-fallback';
export const AI_CAPABILITIES: readonly AiCapability[];
export const HARDWARE_POLICIES: readonly HardwarePolicy[];
export function evaluateAiGrant(
  grants: Record<string, Record<string, { enabled: boolean; hardwarePolicy?: HardwarePolicy }>>,
  query: { groupId: string; capability: string; hardwareOwner?: string },
): { allowed: boolean; reason: string; hardwarePolicy?: HardwarePolicy };
export function createAiGovernance(options?: {
  clock?: () => number;
  policy?: object;
  requireAdmin?: boolean;
}): {
  setGrant(input: { actor: { id: string; isAdmin?: boolean; groups?: string[] }; groupId: string; capability: AiCapability; enabled: boolean; hardwarePolicy?: HardwarePolicy }): Record<string, unknown>;
  getGrant(groupId: string, capability: string): { enabled: boolean; hardwarePolicy: HardwarePolicy };
  listGrants(groupId?: string): Record<string, unknown>;
  checkAiGrant(query: { groupId: string; capability: string; hardwareOwner?: string }): { allowed: boolean; reason: string; hardwarePolicy?: HardwarePolicy };
  auditLog(): Record<string, unknown>[];
};
