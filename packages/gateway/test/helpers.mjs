// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
import { createCapabilityRegistry } from '../../core/src/registry.mjs';
import { createAiGovernance } from '../../core/src/ai-governance.mjs';
import { resolvePolicyConfig } from '../../core/src/policy.mjs';
import { createTablesPlugin } from '../../../plugins/tables/plugin.mjs';
import { createMemoryQuery } from '../../../plugins/tables/store.mjs';
import { createComputePlugin } from '../../../plugins/compute/plugin.mjs';
import { schemaModule as tablesModule } from '../../../plugins/tables/graphql.mjs';
import { schemaModule as computeModule } from '../../../plugins/compute/graphql.mjs';
import { createGateway } from '../src/index.mjs';

export const CRED = 'enroll-secret';
export const policy = resolvePolicyConfig({
  roleGroups: { admins: 'org-admins', members: 'org-members' },
  siloPrefix: 'proj-',
  capabilityPrefix: 'cap-',
  superAdmins: [],
});

export function viewerOf(id, groups) {
  return { id, displayName: id, groups };
}

export const reader = viewerOf('reader', ['org-members', 'cap-tables-read']);
export const editor = viewerOf('editor', ['org-members', 'cap-tables-read', 'cap-tables-edit']);
export const nobody = viewerOf('nobody', ['org-members']);
export const captioner = viewerOf('captioner', ['org-members', 'proj-g1']);

export function setup({ tables = true, compute = true, schemaModules, linkModules = [], gateway = {} } = {}) {
  const aiGovernance = createAiGovernance({ policy });
  const plugins = [];
  const capabilityProviders = {};
  let tablesPlugin = null;
  let computePlugin = null;
  if (tables) {
    tablesPlugin = createTablesPlugin({ query: createMemoryQuery() });
    plugins.push(tablesPlugin);
    capabilityProviders['tables/v1'] = tablesPlugin.id;
  }
  if (compute) {
    computePlugin = createComputePlugin({
      grants: { check: ({ groupId, capability }) => aiGovernance.getGrant(groupId, capability) },
      transport: {
        dispatch: async () => ({ ok: true, result: { text: 'hello' } }),
        hint() {},
        cancel() {},
      },
      enrollmentTokens: [CRED],
    });
    plugins.push(computePlugin);
    capabilityProviders['ai-inference/v1'] = computePlugin.id;
  }
  const registry = createCapabilityRegistry({ plugins, capabilityProviders });
  const logs = [];
  const gw = createGateway({
    registry,
    schemaModules: schemaModules ?? [tablesModule, computeModule],
    linkModules,
    policy,
    aiGovernance,
    sovereignty: () => ({ status: 'unknown' }),
    logger: { error: (e) => logs.push(e) },
    ...gateway,
  });
  return { gw, registry, aiGovernance, tablesPlugin, computePlugin, logs };
}

// Round-trip through JSON: graphql-js builds null-prototype objects, and callers only ever see JSON.
export const run = async (gw, query, viewer = null, variables) =>
  JSON.parse(JSON.stringify(await gw.execute({ query, variables, viewer })));
