// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * An error whose message is safe to show to the caller. Anything else thrown
 * from a resolver is replaced with a generic message and a correlation id.
 */
export class GatewayError extends Error {
  /**
   * @param {string} code  stable machine code, e.g. UNAUTHENTICATED, FORBIDDEN, NOT_FOUND, BAD_USER_INPUT
   * @param {string} message  shown to the caller verbatim: no upstream bodies, no secrets
   */
  constructor(code, message) {
    super(message);
    this.name = 'GatewayError';
    this.code = code;
  }
}

/** Thrown at startup when schema modules are inconsistent. Never reaches a caller. */
export class GatewayConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GatewayConfigError';
  }
}
