// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Plugin manifest validation for contract versions 1 and 2.
 * @license AGPL-3.0-or-later
 */

export const PROVIDER_KINDS = Object.freeze(['bespoke', 'upstream-adapter', 'hosted']);
export const RUNS_ON = Object.freeze(['self-hosted', 'member-hardware', 'third-party', 'mixed']);

const INTERFACE_ID = /^[a-z][a-z0-9-]*\/v[1-9][0-9]*$/;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function validateProvides(provides, errors) {
  if (!Array.isArray(provides) || provides.length === 0) {
    errors.push('provides: v2 plugins must declare a non-empty array of { interface, kind }');
    return;
  }
  const seen = new Set();
  provides.forEach((entry, i) => {
    const at = `provides[${i}]`;
    if (!isObject(entry)) {
      errors.push(`${at}: must be an object { interface, kind }`);
      return;
    }
    if (!isText(entry.interface) || !INTERFACE_ID.test(entry.interface)) {
      errors.push(`${at}.interface: must look like "<name>/v<major>" (for example "tables/v1")`);
    } else if (seen.has(entry.interface)) {
      errors.push(`${at}.interface: "${entry.interface}" is declared twice`);
    } else {
      seen.add(entry.interface);
    }
    if (!PROVIDER_KINDS.includes(entry.kind)) {
      errors.push(`${at}.kind: must be one of ${PROVIDER_KINDS.join(', ')}`);
    }
  });
}

function validateExternalService(service, at, errors, warnings, hosted) {
  if (!isObject(service)) {
    errors.push(`${at}: must be an object`);
    return;
  }
  for (const key of ['name', 'purpose', 'exitPath']) {
    if (!isText(service[key])) errors.push(`${at}.${key}: required non-empty string`);
  }
  if (
    !Array.isArray(service.dataShared) ||
    service.dataShared.some((item) => !isText(item))
  ) {
    errors.push(`${at}.dataShared: required array of strings (use [] if no data is sent)`);
  }
  for (const key of ['optional', 'defaultEnabled']) {
    if (typeof service[key] !== 'boolean') errors.push(`${at}.${key}: required boolean`);
  }
  if (hosted && service.defaultEnabled === true) {
    warnings.push(
      `${at}: hosted provider enables external service "${service.name}" by default; hosted services should be opt-in`,
    );
  }
}

function validateSovereignty(sovereignty, hosted, errors, warnings) {
  if (!isObject(sovereignty)) {
    errors.push('sovereignty: v2 plugins must declare a sovereignty block');
    return;
  }
  if (!RUNS_ON.includes(sovereignty.runsOn)) {
    errors.push(`sovereignty.runsOn: must be one of ${RUNS_ON.join(', ')}`);
  }
  const up = sovereignty.upstream;
  if (up === undefined) {
    errors.push('sovereignty.upstream: required; use null when there is no upstream project');
  } else if (up !== null) {
    if (!isObject(up)) {
      errors.push('sovereignty.upstream: must be null or { name, license?, project? }');
    } else {
      if (!isText(up.name)) errors.push('sovereignty.upstream.name: required non-empty string');
      for (const key of ['license', 'project']) {
        if (up[key] !== undefined && !isText(up[key])) {
          errors.push(`sovereignty.upstream.${key}: must be a non-empty string when present`);
        }
      }
    }
  }
  if (sovereignty.dataLocation !== undefined && !isText(sovereignty.dataLocation)) {
    errors.push('sovereignty.dataLocation: must be a non-empty string when present');
  }
  if (!Array.isArray(sovereignty.externalServices)) {
    errors.push('sovereignty.externalServices: required array (use [] if there are none)');
  } else {
    sovereignty.externalServices.forEach((svc, i) =>
      validateExternalService(svc, `sovereignty.externalServices[${i}]`, errors, warnings, hosted),
    );
  }
  if (!isText(sovereignty.exitPath)) {
    errors.push('sovereignty.exitPath: required string saying how a deployment leaves this provider with its data');
  }
}

/**
 * Validate a plugin object's manifest fields. Never throws.
 * @param {unknown} plugin
 * @returns {{ ok: boolean, contractVersion: number|null, errors: string[], warnings: string[] }}
 */
export function validatePluginManifest(plugin) {
  const errors = [];
  const warnings = [];
  if (!isObject(plugin)) {
    return { ok: false, contractVersion: null, errors: ['plugin: must be an object'], warnings };
  }
  const version = plugin.contractVersion;
  if (version !== 1 && version !== 2) {
    errors.push(`contractVersion: must be 1 or 2, got ${JSON.stringify(version)}`);
  }
  if (!isText(plugin.id) || !/^[a-z][a-z0-9-]*$/.test(plugin.id)) {
    errors.push('id: required lowercase identifier (letters, digits, hyphens)');
  }
  if (
    !Array.isArray(plugin.capabilities) ||
    plugin.capabilities.some((c) => !isText(c))
  ) {
    errors.push('capabilities: required array of strings');
  }
  if (typeof plugin.health !== 'function') {
    errors.push('health: required function returning a HealthReport');
  }
  if (version === 2) {
    validateProvides(plugin.provides, errors);
    const hosted =
      Array.isArray(plugin.provides) &&
      plugin.provides.some((p) => isObject(p) && p.kind === 'hosted');
    validateSovereignty(plugin.sovereignty, hosted, errors, warnings);
  }
  return {
    ok: errors.length === 0,
    contractVersion: version === 1 || version === 2 ? version : null,
    errors,
    warnings,
  };
}
