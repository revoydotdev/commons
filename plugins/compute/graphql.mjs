// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * GraphQL schema module for ai-inference/v1.
 *
 * Exposes three things to a signed-in member:
 *   - submit a job for one of their own groups (the group's AI grant must be on),
 *   - the AI grants of their own groups,
 *   - a summary of how much owned capacity is registered and available.
 * It never exposes node ids, endpoints, tokens, leases or member data. A group id is a silo
 * slug (the part after the silo prefix); the gateway checks the viewer belongs to it.
 */
import { AI_CAPABILITIES } from '../../packages/core/src/ai-governance.mjs';
import { GatewayError } from '../../packages/gateway/src/errors.mjs';
import { CAPABILITIES, INTERFACE_ID, JOB_STATUSES } from './interface.mjs';

const STATUSES = Object.values(JOB_STATUSES);

// Provider reasons can echo what a node or hosted API reported, so callers get a fixed sentence per status.
const REASONS = Object.freeze({
  [JOB_STATUSES.completed]: null,
  [JOB_STATUSES.failed]: 'The job ran and the engine reported an error.',
  [JOB_STATUSES.invalid]: 'The job request was not valid.',
  [JOB_STATUSES.denied]: 'This capability is not enabled for the group.',
  [JOB_STATUSES.noOwnedCapacity]: 'No owned hardware could take the job and the group policy is owned-only.',
  [JOB_STATUSES.noCapacity]: 'No capacity is available for the job.',
});

export const schemaModule = {
  interface: INTERFACE_ID,

  typeDefs: /* GraphQL */ `
    enum ComputeJobStatus {
      ${STATUSES.map((s) => s.replace(/-/g, '_')).join('\n      ')}
    }

    input ComputeJobInput {
      capability: String!
      model: String
      groupId: ID!
      payloadRef: String!
    }

    type ComputeJobResult {
      jobId: String!
      status: ComputeJobStatus!
      hardwareOwner: String
      reason: String
      result: JSON
    }

    type ComputeGrant {
      groupId: ID!
      capability: String!
      enabled: Boolean!
      hardwarePolicy: String!
    }

    type ComputeModelCapacity {
      model: String!
      registered: Int!
      available: Int!
    }

    type ComputeCapacity {
      capability: String!
      registered: Int!
      available: Int!
      warm: Int!
      freeSlots: Int!
      byOwner: JSON!
      models: [ComputeModelCapacity!]!
    }

    extend type Query {
      computeMyGrants(groupId: ID): [ComputeGrant!]!
      computeCapacity: [ComputeCapacity!]!
    }

    extend type Mutation {
      computeSubmitJob(input: ComputeJobInput!): ComputeJobResult!
    }
  `,

  access: {
    'Query.computeMyGrants': 'authenticated',
    'Query.computeCapacity': 'authenticated',
    // The grant depends on the capability being asked for; the gateway also checks the viewer is in input.groupId.
    'Mutation.computeSubmitJob': (args) => args.input?.capability,
  },

  resolvers: ({ provider }) => ({
    Query: {
      computeMyGrants(_p, { groupId }, ctx) {
        const mine = ctx.principal.silos;
        if (groupId !== undefined && groupId !== null && !mine.includes(groupId)) {
          throw new GatewayError('FORBIDDEN', 'Access denied');
        }
        const groups = groupId ? [groupId] : mine;
        if (!ctx.aiGovernance) return [];
        return groups.flatMap((g) =>
          AI_CAPABILITIES.map((capability) => {
            const grant = ctx.aiGovernance.getGrant(g, capability);
            return { groupId: g, capability, enabled: grant.enabled === true, hardwarePolicy: grant.hardwarePolicy };
          }));
      },
      computeCapacity() {
        const capacity = provider.inference.capacity();
        return Object.entries(capacity)
          .filter(([capability]) => CAPABILITIES.includes(capability))
          .map(([capability, c]) => ({
            capability,
            registered: c.owned.registered,
            available: c.owned.available,
            warm: c.owned.warm,
            freeSlots: c.owned.freeSlots,
            byOwner: { ...c.owned.byOwner },
            models: Object.entries(c.models).map(([model, m]) => ({ model, registered: m.registered, available: m.available })),
          }));
      },
    },
    Mutation: {
      async computeSubmitJob(_p, { input }) {
        const job = {
          capability: input.capability,
          groupId: input.groupId,
          payloadRef: input.payloadRef,
          ...(input.model ? { model: input.model } : {}),
        };
        const out = await provider.inference.submit(job);
        return {
          jobId: out.jobId,
          status: out.status,
          hardwareOwner: out.hardwareOwner ?? null,
          reason: REASONS[out.status] ?? null,
          result: out.result ?? null,
        };
      },
    },
    ComputeJobResult: { status: (r) => String(r.status).replace(/-/g, '_') },
  }),
};

export default schemaModule;
