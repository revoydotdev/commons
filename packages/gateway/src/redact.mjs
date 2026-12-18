// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
import { randomUUID } from 'node:crypto';
import { GatewayError } from './errors.mjs';

const PATTERNS = [
  [/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, '[jwt]'],
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[redacted]@'],
  [/((?:authorization|token|secret|password|passwd|api[-_]?key|cookie)["'\s:=]+)[^\s"',;]+/gi, '$1[redacted]'],
];

/** Best-effort scrub for server-side logs. The client never sees this text at all. */
export function scrubForLog(text, max = 400) {
  let out = String(text ?? '');
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  return out.length > max ? `${out.slice(0, max)}...` : out;
}

/**
 * Turn graphql-js errors into the shape callers see.
 *  - GatewayError (ours, deliberate): message and code pass through.
 *  - Anything a resolver threw: generic message + correlation id; detail goes to the log.
 *  - Syntax/validation/variable errors from graphql-js itself: pass through (they describe
 *    the caller's own query), minus "Did you mean" hints when introspection is off, because
 *    those hints would leak field names the caller may not introspect.
 */
export function redactErrors(errors, { logger, introspection, requestId }) {
  return errors.map((error) => {
    const cause = error.originalError;
    const base = {
      message: error.message,
      ...(error.locations ? { locations: error.locations } : {}),
      ...(error.path ? { path: error.path } : {}),
    };
    if (cause instanceof GatewayError) {
      return { ...base, message: cause.message, extensions: { code: cause.code } };
    }
    if (cause) {
      const correlationId = randomUUID();
      try {
        logger.error({
          event: 'gateway.resolver_error',
          correlationId,
          requestId,
          path: error.path ? error.path.join('.') : undefined,
          errorName: cause.name,
          errorCode: typeof cause.code === 'string' ? cause.code : undefined,
          message: scrubForLog(cause.message),
        });
      } catch {
        // logging must never turn into a second failure
      }
      return {
        message: `Internal error (ref: ${correlationId})`,
        ...(error.locations ? { locations: error.locations } : {}),
        ...(error.path ? { path: error.path } : {}),
        extensions: { code: 'INTERNAL', correlationId },
      };
    }
    let message = error.message;
    if (!introspection) message = message.replace(/\s*Did you mean .*$/s, '');
    return { ...base, message, extensions: { code: error.extensions?.code ?? 'BAD_REQUEST' } };
  });
}
