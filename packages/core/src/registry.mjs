// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Capability registry: resolves interface ids to provider plugins.
 * @license AGPL-3.0-or-later
 */

import { aggregateHealth } from './health.mjs';
import { validatePluginManifest } from './manifest.mjs';

function providersByInterface(plugins) {
  const map = new Map();
  for (const plugin of plugins) {
    if (!plugin || plugin.contractVersion !== 2 || !Array.isArray(plugin.provides)) continue;
    for (const entry of plugin.provides) {
      if (!entry || typeof entry.interface !== 'string') continue;
      if (!map.has(entry.interface)) map.set(entry.interface, []);
      map.get(entry.interface).push({ plugin, kind: entry.kind });
    }
  }
  return map;
}

/**
 * @param {{ plugins?: object[], capabilityProviders?: Record<string,string>, required?: string[] }} [options]
 *   `capabilityProviders` names the provider plugin id per interface. Every key is
 *   treated as required. `required` adds interfaces that must have a provider.
 */
export function createCapabilityRegistry(options = {}) {
  const plugins = Array.isArray(options.plugins) ? options.plugins : [];
  const configured = options.capabilityProviders || {};
  const required = new Set([...Object.keys(configured), ...(options.required || [])]);
  const byInterface = providersByInterface(plugins);

  for (const plugin of plugins) {
    const result = validatePluginManifest(plugin);
    if (!result.ok) {
      throw new Error(
        `Plugin "${plugin && plugin.id}" has an invalid manifest: ${result.errors.join('; ')}`,
      );
    }
  }

  const selected = new Map(); // interface id -> { plugin, kind } | null
  for (const [iface, candidates] of byInterface) {
    const wanted = configured[iface];
    if (wanted !== undefined) {
      const hit = candidates.find((c) => c.plugin.id === wanted);
      if (!hit) {
        throw new Error(
          `capabilityProviders["${iface}"] names "${wanted}", which does not provide ${iface}; providers present: ${candidates.map((c) => c.plugin.id).join(', ')}`,
        );
      }
      selected.set(iface, hit);
    } else if (candidates.length > 1) {
      throw new Error(
        `Interface ${iface} has ${candidates.length} providers (${candidates.map((c) => c.plugin.id).join(', ')}); set capabilityProviders["${iface}"] to choose exactly one`,
      );
    } else {
      selected.set(iface, candidates[0]);
    }
  }
  for (const iface of Object.keys(configured)) {
    if (!selected.has(iface)) selected.set(iface, null);
  }
  for (const iface of required) {
    if (!selected.has(iface)) selected.set(iface, null);
  }

  return {
    /** @returns {object|null} provider plugin, or null when none is configured */
    resolve(interfaceId) {
      const hit = selected.get(interfaceId);
      return hit ? hit.plugin : null;
    },

    async health(context = {}) {
      const probes = [];
      for (const [iface, hit] of [...selected].sort(([a], [b]) => a.localeCompare(b))) {
        const name = `interface:${iface}`;
        if (!hit) {
          probes.push({
            name,
            status: 'unknown',
            message: `No provider configured for ${iface}`,
          });
          continue;
        }
        try {
          const report = await hit.plugin.health(context);
          probes.push({
            name,
            status: report && report.status,
            message: `provided by ${hit.plugin.id} (${hit.kind})`,
          });
        } catch {
          probes.push({
            name,
            status: 'down',
            message: `provider ${hit.plugin.id} health check threw`,
          });
        }
      }
      const agg = aggregateHealth(probes);
      return {
        ...agg,
        summary: `${agg.counts.ok}/${agg.total} interfaces healthy`,
        checkedAt: new Date().toISOString(),
      };
    },

    /** Plain serialisable description for ledger/status consumers. */
    describe() {
      const interfaces = [...selected]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([iface, hit]) => ({
          interface: iface,
          required: required.has(iface),
          provider: hit
            ? {
                pluginId: hit.plugin.id,
                kind: hit.kind,
                sovereignty: JSON.parse(JSON.stringify(hit.plugin.sovereignty)),
              }
            : null,
          candidates: (byInterface.get(iface) || []).map((c) => c.plugin.id),
        }));
      return { interfaces };
    },
  };
}
