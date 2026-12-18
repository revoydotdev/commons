/**
 * AI governance grants. Like `cap-*` access grants, AI capabilities are
 * enabled per group (silo) for that group's own space and default to off.
 * Each grant carries a hardware policy; providers must call `checkAiGrant`
 * before running inference for a group's space.
 *
 * Changes append to an admin audit log (who/when/what). That log names the
 * acting admin and is kept separate from usage events, which never carry
 * identities.
 *
 * @license AGPL-3.0-or-later
 * Copyright SL Revoy / Commons contributors
 */

import { parsePrincipalFromGroups } from './policy.mjs';

export const AI_CAPABILITIES = Object.freeze([
  'ai-captions',
  'ai-translation',
  'ai-transcription',
  'ai-transcript-retention',
]);
export const HARDWARE_POLICIES = Object.freeze(['owned-only', 'allow-hosted-fallback']);
export const DEFAULT_HARDWARE_POLICY = 'owned-only';

const OWNED = new Set(['member', 'organisation']);
const GROUP_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function err(code, message) {
  const e = new Error(message);
  e.name = 'ValidationError';
  e.code = code;
  return e;
}

/**
 * Pure decision over a grants map `{ [groupId]: { [capability]: {enabled, hardwarePolicy} } }`.
 * Unknown capability, missing grant, or unknown hardware owner all deny.
 */
export function evaluateAiGrant(grants, { groupId, capability, hardwareOwner } = {}) {
  if (!AI_CAPABILITIES.includes(capability)) {
    return { allowed: false, reason: 'unknown-ai-capability' };
  }
  const grant = grants?.[groupId]?.[capability];
  if (!grant || grant.enabled !== true) {
    return { allowed: false, reason: 'not-granted' };
  }
  const hardwarePolicy = grant.hardwarePolicy ?? DEFAULT_HARDWARE_POLICY;
  // Retention is storage policy, not inference: no hardware to check.
  if (capability === 'ai-transcript-retention') {
    return { allowed: true, reason: 'granted', hardwarePolicy };
  }
  if (OWNED.has(hardwareOwner)) return { allowed: true, reason: 'granted-owned-hardware', hardwarePolicy };
  if (hardwareOwner === 'third-party') {
    return hardwarePolicy === 'allow-hosted-fallback'
      ? { allowed: true, reason: 'granted-hosted-fallback', hardwarePolicy }
      : { allowed: false, reason: 'hardware-policy-owned-only', hardwarePolicy };
  }
  // 'unknown' or anything unrecognised is not owned, so it cannot satisfy owned-only,
  // and we do not let it ride on a hosted-fallback grant either.
  return { allowed: false, reason: 'hardware-owner-unknown', hardwarePolicy };
}

/**
 * @param {{ clock?: Function, policy?: object, requireAdmin?: boolean }} [options]
 */
export function createAiGovernance({ clock, policy, requireAdmin = true } = {}) {
  const now = typeof clock === 'function' ? clock : () => Date.now();
  const grants = {};
  const audit = [];

  function authorize(actor) {
    if (!actor || typeof actor.id !== 'string' || !actor.id) {
      throw err('INVALID_ACTOR', 'actor.id is required');
    }
    if (!requireAdmin) return;
    const isAdmin = actor.isAdmin === true
      || (Array.isArray(actor.groups) && parsePrincipalFromGroups(actor.groups, policy).isAdmin);
    if (!isAdmin) {
      const e = new Error('only admins may change AI grants');
      e.name = 'ForbiddenError';
      e.code = 'FORBIDDEN';
      throw e;
    }
  }

  function setGrant({ actor, groupId, capability, enabled, hardwarePolicy } = {}) {
    authorize(actor);
    if (typeof groupId !== 'string' || !GROUP_ID.test(groupId)) throw err('INVALID_GROUP', 'groupId must be a short identifier');
    if (!AI_CAPABILITIES.includes(capability)) throw err('INVALID_CAPABILITY', `capability must be one of ${AI_CAPABILITIES.join(', ')}`);
    if (typeof enabled !== 'boolean') throw err('INVALID_ENABLED', 'enabled must be a boolean');
    if (hardwarePolicy !== undefined && !HARDWARE_POLICIES.includes(hardwarePolicy)) {
      throw err('INVALID_HARDWARE_POLICY', `hardwarePolicy must be one of ${HARDWARE_POLICIES.join(', ')}`);
    }
    const before = grants[groupId]?.[capability] ?? { enabled: false, hardwarePolicy: DEFAULT_HARDWARE_POLICY };
    const after = { enabled, hardwarePolicy: hardwarePolicy ?? before.hardwarePolicy };
    grants[groupId] = { ...(grants[groupId] ?? {}), [capability]: after };
    const record = Object.freeze({
      at: new Date(now()).toISOString(),
      actorId: actor.id,
      groupId,
      capability,
      before: { ...before },
      after: { ...after },
    });
    audit.push(record);
    return record;
  }

  return {
    setGrant,
    getGrant(groupId, capability) {
      return { ...(grants[groupId]?.[capability] ?? { enabled: false, hardwarePolicy: DEFAULT_HARDWARE_POLICY }) };
    },
    listGrants(groupId) {
      return JSON.parse(JSON.stringify(groupId === undefined ? grants : grants[groupId] ?? {}));
    },
    checkAiGrant(query) {
      return evaluateAiGrant(grants, query);
    },
    auditLog() {
      return audit.map((r) => ({ ...r }));
    },
  };
}
