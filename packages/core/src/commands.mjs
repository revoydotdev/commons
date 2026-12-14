/**
 * Command bus kernel: idempotency-key deduplication plus an append-only audit
 * trail. Handlers may be synchronous or asynchronous; failures are never
 * cached so a command can be retried with the same key.
 * @license AGPL-3.0-or-later
 */

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isThenable(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';
}

function cloneValue(value) {
  if (value === null || typeof value !== 'object') return value;
  try {
    return structuredClone(value);
  } catch {
    return Array.isArray(value) ? [...value] : { ...value };
  }
}

function errorMessage(error) {
  if (error instanceof Error) return error.message || error.name || 'Error';
  if (typeof error === 'string' && error.trim()) return error;
  if (error && typeof error === 'object' && typeof error.message === 'string') {
    return error.message;
  }
  return error === undefined || error === null ? 'unknown error' : String(error);
}

/**
 * Create an in-memory command bus.
 * @param {{ now?: () => number }} [options]
 */
export function createCommandBus(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();

  /** @type {Map<string, { done: boolean, value?: unknown, promise?: Promise<unknown> }>} */
  const results = new Map();
  /** @type {Array<Readonly<Record<string, unknown>>>} */
  const audit = [];
  let sequence = 0;

  function appendAudit(fields) {
    sequence += 1;
    const id = `audit_${String(sequence).padStart(5, '0')}`;
    const entry = Object.freeze({
      id,
      seq: sequence,
      timestamp: new Date(now()).toISOString(),
      status: fields.status,
      deduplicated: fields.deduplicated === true,
      type: fields.type,
      actor: fields.actor,
      idempotencyKey: fields.idempotencyKey,
      payload: cloneValue(fields.payload),
      ...(fields.error !== undefined ? { error: fields.error } : {}),
      ...(fields.result !== undefined && fields.status === 'succeeded'
        ? { result: cloneValue(fields.result) }
        : {}),
    });
    audit.push(entry);
    return entry;
  }

  /**
   * Execute a command handler at most once per idempotency key.
   * Repeating the same key returns the cached result without re-running the
   * handler.
   *
   * @param {{
   *   idempotencyKey: string,
   *   type: string,
   *   actor?: unknown,
   *   payload?: unknown
   * }} command
   * @param {(payload: unknown, command: Record<string, unknown>) => unknown} handler
   */
  function execute(command, handler) {
    if (!isPlainObject(command)) {
      throw new TypeError('command must be an object');
    }
    if (typeof handler !== 'function') {
      throw new TypeError('handler must be a function');
    }
    const idempotencyKey = typeof command.idempotencyKey === 'string' ? command.idempotencyKey.trim() : '';
    if (!idempotencyKey) {
      throw new TypeError('idempotencyKey must be a non-empty string');
    }
    const type = typeof command.type === 'string' && command.type.trim() ? command.type.trim() : 'unknown';
    const actor = command.actor === undefined ? null : command.actor;
    const payload = command.payload === undefined ? null : command.payload;

    const existing = results.get(idempotencyKey);
    if (existing) {
      if (existing.done) {
        appendAudit({
          status: 'succeeded',
          deduplicated: true,
          type,
          actor,
          idempotencyKey,
          payload,
          result: existing.value,
        });
        return existing.value;
      }
      appendAudit({
        status: 'pending',
        deduplicated: true,
        type,
        actor,
        idempotencyKey,
        payload,
      });
      return existing.promise;
    }

    const normalizedCommand = Object.freeze({
      idempotencyKey,
      type,
      actor,
      payload: cloneValue(payload),
    });

    let outcome;
    try {
      outcome = handler(normalizedCommand.payload, normalizedCommand);
    } catch (error) {
      results.delete(idempotencyKey);
      appendAudit({
        status: 'failed',
        deduplicated: false,
        type,
        actor,
        idempotencyKey,
        payload,
        error: errorMessage(error),
      });
      throw error;
    }

    if (isThenable(outcome)) {
      const promise = Promise.resolve(outcome).then(
        (value) => {
          results.set(idempotencyKey, { done: true, value });
          appendAudit({
            status: 'succeeded',
            deduplicated: false,
            type,
            actor,
            idempotencyKey,
            payload,
            result: value,
          });
          return value;
        },
        (error) => {
          results.delete(idempotencyKey);
          appendAudit({
            status: 'failed',
            deduplicated: false,
            type,
            actor,
            idempotencyKey,
            payload,
            error: errorMessage(error),
          });
          throw error;
        },
      );
      results.set(idempotencyKey, { done: false, promise });
      return promise;
    }

    results.set(idempotencyKey, { done: true, value: outcome });
    appendAudit({
      status: 'succeeded',
      deduplicated: false,
      type,
      actor,
      idempotencyKey,
      payload,
      result: outcome,
    });
    return outcome;
  }

  /** Return a shallow copy of the append-only audit trail. */
  function auditLog() {
    return audit.slice();
  }

  return { execute, auditLog };
}
