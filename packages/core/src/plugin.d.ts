/**
 * Plugin contract shared by Plinth integrations.
 * @license AGPL-3.0-or-later
 */

import type { DriftReport, HealthReport, MemberProfile } from '@plinth/contracts';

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

export interface Plugin {
  readonly id: string;
  readonly contractVersion: 1;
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
