/**
 * Plugin contract shared by Commons integrations.
 * @license AGPL-3.0-or-later
 */

import type { DriftReport, HealthReport, MemberProfile } from '@commons/contracts';

export type MaybePromise<T> = T | Promise<T>;

export interface PluginContext {
  readonly orgSlug: string;
  readonly pluginId: string;
  readonly config: Readonly<Record<string, unknown>>;
}

export interface AccessChangedEvent {
  readonly memberId: string;
  readonly change: 'granted' | 'revoked' | 'updated';
  readonly groups: readonly string[];
  readonly silos?: readonly string[];
  readonly capabilities?: readonly string[];
}

export interface SiloDescriptor {
  readonly slug: string;
  readonly name?: string;
  readonly group: string;
}

export interface RepairReport {
  readonly pluginId?: string;
  readonly repaired: readonly string[];
  readonly failed?: readonly {
    readonly id: string;
    readonly reason: string;
  }[];
  readonly checkedAt?: string;
}

export interface Runbook {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly url?: string;
  readonly steps?: readonly string[];
}

export interface PluginInfra {
  readonly containers?: readonly string[];
  readonly services?: readonly string[];
  readonly volumes?: readonly string[];
  readonly requiredEnv?: readonly string[];
}

export type ProviderKind = 'bespoke' | 'upstream-adapter' | 'hosted';
export type RunsOn = 'self-hosted' | 'member-hardware' | 'third-party' | 'mixed';

/** One interface a plugin implements, for example `tables/v1`. */
export interface ProvidedInterface {
  readonly interface: string;
  readonly kind: ProviderKind;
}

export interface ExternalService {
  readonly name: string;
  readonly purpose: string;
  /** Kinds of data sent out, for example ['audio']. Empty when none. */
  readonly dataShared: readonly string[];
  readonly optional: boolean;
  readonly defaultEnabled: boolean;
  readonly exitPath: string;
}

export interface UpstreamProject {
  readonly name: string;
  readonly license?: string;
  readonly project?: string;
}

/** Required on contractVersion 2 plugins. */
export interface Sovereignty {
  readonly runsOn: RunsOn;
  readonly upstream: UpstreamProject | null;
  readonly dataLocation?: string;
  readonly externalServices: readonly ExternalService[];
  readonly exitPath: string;
}

export interface Plugin {
  readonly id: string;
  /** 1: capabilities only. 2: also `provides` and `sovereignty`. */
  readonly contractVersion: 1 | 2;
  /** v2 only. */
  readonly provides?: readonly ProvidedInterface[];
  /** v2 only; required when contractVersion is 2. */
  readonly sovereignty?: Sovereignty;
  readonly capabilities: readonly string[];
  onUserProvisioned?(
    context: PluginContext,
    member: MemberProfile,
  ): MaybePromise<void>;
  onAccessChanged?(
    context: PluginContext,
    event: AccessChangedEvent,
  ): MaybePromise<void>;
  onSiloCreated?(
    context: PluginContext,
    silo: SiloDescriptor,
  ): MaybePromise<void>;
  reconcile?(context: PluginContext): MaybePromise<DriftReport>;
  repair?(context: PluginContext, drift: DriftReport): MaybePromise<RepairReport>;
  health(context: PluginContext): MaybePromise<HealthReport>;
  readonly infra?: PluginInfra;
  readonly runbooks?: readonly Runbook[];
}
