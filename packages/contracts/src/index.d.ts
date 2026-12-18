/**
 * Shared contracts for Commons plugins and services.
 * @license AGPL-3.0-or-later
 */

export type HealthStatus = 'ok' | 'degraded' | 'down' | 'unknown';

export interface HealthProbe {
  readonly name: string;
  readonly status: HealthStatus;
  readonly message?: string;
  readonly latencyMs?: number;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface HealthReport {
  readonly status: HealthStatus;
  readonly probes: readonly HealthProbe[];
  readonly total?: number;
  readonly counts?: Readonly<Record<HealthStatus, number>>;
  readonly summary?: string;
  readonly checkedAt?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export type DriftKind = 'missing' | 'extra' | 'mismatched' | 'unmanaged';

export interface DriftItem {
  readonly id: string;
  readonly kind: DriftKind;
  readonly resource?: string;
  readonly message?: string;
  readonly expected?: unknown;
  readonly actual?: unknown;
  readonly repairable?: boolean;
}

export interface DriftReport {
  readonly status: HealthStatus;
  readonly inSync: boolean;
  readonly items: readonly DriftItem[];
  readonly summary?: string;
  readonly checkedAt?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export type MemberRole = 'superadmin' | 'admin' | 'editor' | 'member' | 'none';

export interface MemberProfile {
  readonly id: string;
  readonly username: string;
  readonly email: string;
  readonly displayName?: string;
  readonly role?: MemberRole;
  readonly groups?: readonly string[];
  readonly silos?: readonly string[];
  readonly capabilities?: readonly string[];
  readonly active?: boolean;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}
