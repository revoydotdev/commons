/**
 * In-memory job queue kernel with leases, retries, and a dead-letter queue.
 * The API is asynchronous-boundary friendly: callers lease a job, process it,
 * then ack or fail it. No external dependencies.
 * @license AGPL-3.0-or-later
 */

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_LEASE_TTL_MS = 30_000;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cloneValue(value) {
  if (value === null || typeof value !== 'object') return value;
  try {
    return structuredClone(value);
  } catch {
    return Array.isArray(value) ? [...value] : { ...value };
  }
}

function toIso(ms) {
  return new Date(ms).toISOString();
}

function errorMessage(error) {
  if (error instanceof Error) return error.message || error.name || 'Error';
  if (typeof error === 'string' && error.trim()) return error;
  if (error && typeof error === 'object' && typeof error.message === 'string') {
    return error.message;
  }
  return error === undefined || error === null ? 'unknown error' : String(error);
}

function positiveInteger(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function nonNegativeNumber(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * Create an in-memory job queue.
 *
 * Job lifecycle: `pending` -> `leased` -> `completed` | `pending` (retry) ->
 * `dead` once `attempts >= maxAttempts`. `attempts` counts lease grants, so an
 * expired lease consumes an attempt too.
 *
 * @param {{
 *   maxAttempts?: number,
 *   leaseTtlMs?: number,
 *   retryDelayMs?: number,
 *   now?: () => number
 * }} [options]
 */
export function createJobQueue(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const defaultMaxAttempts = positiveInteger(opts.maxAttempts, DEFAULT_MAX_ATTEMPTS);
  const defaultLeaseTtlMs = nonNegativeNumber(opts.leaseTtlMs, DEFAULT_LEASE_TTL_MS) || DEFAULT_LEASE_TTL_MS;
  const defaultRetryDelayMs = nonNegativeNumber(opts.retryDelayMs, 0);
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();

  /** @type {Map<string, any>} */
  const jobs = new Map();
  /** @type {Record<string, string>} */
  const lastSuccessByType = {};
  let sequence = 0;

  function cloneJob(job) {
    return { ...job, payload: cloneValue(job.payload) };
  }

  function markDead(job, message, nowMs) {
    job.status = 'dead';
    job.error = message;
    job.deadAt = toIso(nowMs);
    job.updatedAt = job.deadAt;
    job.leasedBy = null;
    job.leaseUntil = null;
  }

  function sweepExpiredLeases(nowMs) {
    for (const job of jobs.values()) {
      if (job.status !== 'leased' || !job.leaseUntil) continue;
      const leaseUntilMs = Date.parse(job.leaseUntil);
      if (Number.isFinite(leaseUntilMs) && leaseUntilMs <= nowMs) {
        if (job.attempts >= job.maxAttempts) {
          markDead(job, 'lease expired', nowMs);
        } else {
          job.status = 'pending';
          job.error = 'lease expired';
          job.leasedBy = null;
          job.leaseUntil = null;
          job.updatedAt = toIso(nowMs);
          job.availableAt = toIso(nowMs);
        }
      }
    }
  }

  /**
   * Add a job. Supplying `opts.idempotencyKey` returns the existing live or
   * completed job with that key instead of creating a duplicate.
   * @param {string} type
   * @param {unknown} [payload]
   * @param {{ idempotencyKey?: string, maxAttempts?: number, delayMs?: number }} [enqueueOpts]
   */
  function enqueue(type, payload = null, enqueueOpts = {}) {
    if (typeof type !== 'string' || !type.trim()) {
      throw new TypeError('job type must be a non-empty string');
    }
    const eopts = isPlainObject(enqueueOpts) ? enqueueOpts : {};
    const normalizedType = type.trim();
    const idempotencyKey = typeof eopts.idempotencyKey === 'string' && eopts.idempotencyKey.trim()
      ? eopts.idempotencyKey.trim()
      : null;

    if (idempotencyKey) {
      for (const existing of jobs.values()) {
        if (existing.idempotencyKey === idempotencyKey && existing.status !== 'dead') {
          return cloneJob(existing);
        }
      }
    }

    const nowMs = now();
    const timestamp = toIso(nowMs);
    const sequenceId = `job_${String(++sequence).padStart(4, '0')}`;
    const delayMs = nonNegativeNumber(eopts.delayMs, 0);
    const job = {
      id: sequenceId,
      type: normalizedType,
      payload: cloneValue(payload),
      status: 'pending',
      attempts: 0,
      maxAttempts: positiveInteger(eopts.maxAttempts, defaultMaxAttempts),
      idempotencyKey,
      createdAt: timestamp,
      updatedAt: timestamp,
      availableAt: toIso(nowMs + delayMs),
      leasedBy: null,
      leaseUntil: null,
      completedAt: null,
      deadAt: null,
      error: null,
    };
    jobs.set(job.id, job);
    return cloneJob(job);
  }

  /**
   * Claim the next available pending job (or null when none is ready).
   * Expired leases are reclaimed first.
   * @param {string} [workerId]
   */
  function leaseNext(workerId = 'worker') {
    const nowMs = now();
    sweepExpiredLeases(nowMs);

    let chosen = null;
    for (const job of jobs.values()) {
      if (job.status !== 'pending') continue;
      const availableAtMs = Date.parse(job.availableAt);
      if (Number.isFinite(availableAtMs) && availableAtMs > nowMs) continue;
      chosen = job;
      break;
    }
    if (!chosen) return null;

    chosen.status = 'leased';
    chosen.attempts += 1;
    chosen.leasedBy = typeof workerId === 'string' && workerId.trim() ? workerId.trim() : 'worker';
    chosen.leaseUntil = toIso(nowMs + defaultLeaseTtlMs);
    chosen.updatedAt = toIso(nowMs);
    return cloneJob(chosen);
  }

  /**
   * Mark a leased job completed and record the per-type last success time.
   * @param {string} jobId
   */
  function ack(jobId) {
    const job = jobs.get(jobId);
    if (!job) return null;
    if (job.status === 'completed' || job.status === 'dead') return cloneJob(job);

    const timestamp = toIso(now());
    job.status = 'completed';
    job.completedAt = timestamp;
    job.updatedAt = timestamp;
    job.leasedBy = null;
    job.leaseUntil = null;
    job.error = null;
    lastSuccessByType[job.type] = timestamp;
    return cloneJob(job);
  }

  /**
   * Record a failed attempt. Requeues with backoff while under maxAttempts,
   * otherwise moves the job to the dead-letter set.
   * @param {string} jobId
   * @param {unknown} error
   */
  function fail(jobId, error) {
    const job = jobs.get(jobId);
    if (!job) return null;
    if (job.status === 'completed' || job.status === 'dead') return cloneJob(job);

    if (job.status !== 'leased') job.attempts += 1;
    const nowMs = now();
    const message = errorMessage(error);
    if (job.attempts >= job.maxAttempts) {
      markDead(job, message, nowMs);
    } else {
      job.status = 'pending';
      job.error = message;
      job.leasedBy = null;
      job.leaseUntil = null;
      job.updatedAt = toIso(nowMs);
      job.availableAt = toIso(nowMs + defaultRetryDelayMs);
    }
    return cloneJob(job);
  }

  function stats() {
    let pendingCount = 0;
    let leasedCount = 0;
    let completedCount = 0;
    let deadLetterCount = 0;
    for (const job of jobs.values()) {
      if (job.status === 'pending') pendingCount += 1;
      else if (job.status === 'leased') leasedCount += 1;
      else if (job.status === 'completed') completedCount += 1;
      else if (job.status === 'dead') deadLetterCount += 1;
    }
    return {
      total: jobs.size,
      pendingCount,
      leasedCount,
      inFlightCount: leasedCount,
      completedCount,
      deadLetterCount,
      failedCount: deadLetterCount,
      lastSuccessByType: { ...lastSuccessByType },
      byStatus: {
        pending: pendingCount,
        leased: leasedCount,
        completed: completedCount,
        dead: deadLetterCount,
      },
    };
  }

  /**
   * List jobs in insertion order, optionally filtered by status/type.
   * @param {string | { status?: string, type?: string }} [filter]
   */
  function listJobs(filter) {
    const f = typeof filter === 'string' ? { status: filter } : isPlainObject(filter) ? filter : {};
    const result = [];
    for (const job of jobs.values()) {
      if (f.status !== undefined && job.status !== f.status) continue;
      if (f.type !== undefined && job.type !== f.type) continue;
      result.push(cloneJob(job));
    }
    return result;
  }

  function deadLetters() {
    return listJobs({ status: 'dead' });
  }

  return {
    enqueue,
    leaseNext,
    ack,
    fail,
    stats,
    listJobs,
    deadLetters,
  };
}
