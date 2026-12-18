// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
/**
 * ai-inference/v1: the interface a deployment's AI inference provider implements.
 *
 * A provider schedules inference jobs onto hardware the network owns (members'
 * machines, a hub's mini-PC) and only runs on hosted APIs when a group's grant
 * says so. Provider methods return plain objects and never throw for expected
 * conditions (no capacity, grant off, node gone); they throw only for programmer
 * error such as a missing method argument object.
 *
 * Operations
 *   submit(job)                 -> JobResult
 *   lookup(request)             -> LookupResult   (streaming: pick nodes, caller connects)
 *   reportStream(report)        -> { ok }         (usage for a stream the caller ran itself)
 *   warm(request)               -> { hinted: nodeId | null }
 *   registerNode(reg, credential) -> { ok, nodeId, leaseId, leaseExpiresAt, heartbeatSec } | { ok:false, error }
 *   heartbeat(nodeId, beat)     -> { ok, leaseExpiresAt } | { ok:false, error }
 *   deregisterNode(nodeId, leaseId) -> { ok }
 *   listNodes()                 -> NodeView[]     (never contains credentials; expired nodes stay listed)
 *   capacity()                  -> { [capability]: { owned: {...}, ... } }
 *
 * JobRequest  { capability, model?, groupId, payloadRef }
 *   payloadRef is an opaque string the node uses to fetch its input. The provider
 *   never reads it and never records it in usage events.
 * JobResult   { status, jobId, nodeId, hardwareOwner, result?, reason? }
 *   status is one of JOB_STATUSES.
 */

export const INTERFACE_ID = 'ai-inference/v1';

export const CAPABILITIES = Object.freeze(['ai-captions', 'ai-translation', 'ai-transcription']);
export const HARDWARE_OWNERS = Object.freeze(['member', 'organisation']);
export const HARDWARE_POLICIES = Object.freeze(['owned-only', 'allow-hosted-fallback']);
export const DEFAULT_HARDWARE_POLICY = 'owned-only';

export const JOB_STATUSES = Object.freeze({
  completed: 'completed',
  failed: 'failed', // ran, and the engine reported an error
  invalid: 'invalid', // malformed request
  denied: 'denied', // the group has not enabled this capability
  noOwnedCapacity: 'no-owned-capacity', // owned-only policy and no owned node could take it
  noCapacity: 'no-capacity', // hosted fallback allowed but not available either
});

export const OPERATIONS = Object.freeze([
  'submit',
  'lookup',
  'reportStream',
  'warm',
  'registerNode',
  'heartbeat',
  'deregisterNode',
  'listNodes',
  'capacity',
]);

const NODE_ID = /^[a-z0-9][a-z0-9._-]{2,63}$/i;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function str(v) {
  return typeof v === 'string' && v.length > 0;
}

export function validateJobRequest(job) {
  const errors = [];
  if (!job || typeof job !== 'object') return { ok: false, errors: ['job must be an object'] };
  if (!str(job.capability)) errors.push('capability is required');
  if (job.model != null && !str(job.model)) errors.push('model must be a non-empty string when given');
  if (!str(job.groupId)) errors.push('groupId is required');
  if (!str(job.payloadRef)) errors.push('payloadRef is required');
  return { ok: errors.length === 0, errors };
}

export function validateAvailabilityWindow(w) {
  if (!w || typeof w !== 'object') return false;
  if (!TIME.test(w.start || '') || !TIME.test(w.end || '')) return false;
  if (w.days != null && !(Array.isArray(w.days) && w.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6))) return false;
  if (w.utcOffsetMin != null && !(Number.isInteger(w.utcOffsetMin) && Math.abs(w.utcOffsetMin) <= 14 * 60)) return false;
  return true;
}

export function validateNodeRegistration(reg) {
  const errors = [];
  if (!reg || typeof reg !== 'object') return { ok: false, errors: ['registration must be an object'] };
  if (!NODE_ID.test(reg.nodeId || '')) errors.push('nodeId must be 3-64 chars of letters, digits, dot, dash, underscore');
  if (!HARDWARE_OWNERS.includes(reg.hardwareOwner)) errors.push(`hardwareOwner must be one of ${HARDWARE_OWNERS.join(', ')}`);
  if (!Array.isArray(reg.capabilities) || reg.capabilities.length === 0) {
    errors.push('capabilities must be a non-empty array');
  } else {
    for (const c of reg.capabilities) {
      if (!c || !str(c.capability) || !str(c.model)) errors.push('each capability needs capability and model');
      else if (c.vramMb != null && !(Number.isFinite(c.vramMb) && c.vramMb >= 0)) errors.push('vramMb must be a number');
      else if (c.endpoint != null && !str(c.endpoint)) errors.push('endpoint must be a string');
    }
  }
  if (reg.availability != null) {
    if (!Array.isArray(reg.availability) || !reg.availability.every(validateAvailabilityWindow)) {
      errors.push('availability must be an array of { start:"HH:MM", end:"HH:MM", days?, utcOffsetMin? }');
    }
  }
  if (reg.labels != null) {
    const l = reg.labels;
    const okLabels =
      l && typeof l === 'object' && !Array.isArray(l) && Object.keys(l).length <= 16 &&
      Object.values(l).every((v) => typeof v === 'string' && v.length <= 64);
    if (!okLabels) errors.push('labels must be an object of up to 16 short strings');
  }
  if (reg.maxConcurrent != null && !(Number.isInteger(reg.maxConcurrent) && reg.maxConcurrent >= 1)) {
    errors.push('maxConcurrent must be a positive integer');
  }
  return { ok: errors.length === 0, errors };
}
