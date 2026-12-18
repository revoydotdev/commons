// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/** SDL the gateway itself owns. Modules extend Query and Mutation; they never redefine them. */
export const BASE_TYPE_DEFS = /* GraphQL */ `
  scalar JSON

  interface Node {
    id: ID!
  }

  type GatewayProvider {
    id: String!
    kind: String!
  }

  type GatewayCapability {
    interface: String!
    provider: GatewayProvider!
    status: String!
    sovereignty: JSON
  }

  type Viewer {
    id: ID!
    displayName: String
    role: String!
    isAdmin: Boolean!
    groups: [String!]!
    capabilities: [String!]!
  }

  type Query {
    viewer: Viewer!
    node(id: ID!): Node
    capabilities: [GatewayCapability!]!
    sovereignty: JSON
  }

  type Mutation {
    gatewayPing: Boolean!
  }
`;

export const BASE_ACCESS = Object.freeze({
  'Query.viewer': 'authenticated',
  'Query.node': 'authenticated', // the owning module's Node.<Type> rule is applied on top
  'Query.capabilities': 'authenticated', // public by default through publicFields
  'Query.sovereignty': 'authenticated', // public by default through publicFields
  'Mutation.gatewayPing': 'authenticated',
});

export const DEFAULT_PUBLIC_FIELDS = Object.freeze(['Query.capabilities', 'Query.sovereignty']);
