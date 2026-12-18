// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import { randomUUID } from 'node:crypto';
import {
  GraphQLError,
  NoSchemaIntrospectionCustomRule,
  buildASTSchema,
  execute as graphqlExecute,
  isInterfaceType,
  isObjectType,
  isScalarType,
  isUnionType,
  parse,
  specifiedRules,
  validate,
  valueFromASTUntyped,
} from 'graphql';
import { canAccessCapability, canAccessSilo, parsePrincipalFromGroups } from '../../core/src/policy.mjs';
import { AI_CAPABILITIES } from '../../core/src/ai-governance.mjs';
import { BASE_ACCESS, BASE_TYPE_DEFS, DEFAULT_PUBLIC_FIELDS } from './base.mjs';
import { GatewayConfigError, GatewayError } from './errors.mjs';
import { decodeId, encodeId } from './ids.mjs';
import { analyzeOperation, DEFAULT_LIMITS } from './limits.mjs';
import { createLoaderRegistry } from './loader.mjs';
import { redactErrors } from './redact.mjs';

const DEF_KINDS = new Set([
  'ObjectTypeDefinition',
  'InterfaceTypeDefinition',
  'UnionTypeDefinition',
  'EnumTypeDefinition',
  'InputObjectTypeDefinition',
  'ScalarTypeDefinition',
]);
const EXT_KINDS = new Set([
  'ObjectTypeExtension',
  'InterfaceTypeExtension',
  'UnionTypeExtension',
  'EnumTypeExtension',
  'InputObjectTypeExtension',
  'ScalarTypeExtension',
]);
const ROOTS = ['Query', 'Mutation'];
const ACCESS_KEY = /^[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*$/;
const HEALTH_STATES = new Set(['ok', 'degraded', 'down', 'unknown']);

const defaultLogger = { error: (entry) => console.error(JSON.stringify(entry)) };

function fail(message) {
  throw new GatewayConfigError(message);
}

function checkModuleShape(mod, kind) {
  const label = mod && (mod.interface ?? (mod.requires ? `links(${mod.requires.join('+')})` : '?'));
  if (!mod || typeof mod !== 'object') fail(`${kind} must be an object`);
  if (typeof mod.typeDefs !== 'string' || !mod.typeDefs.trim()) fail(`${kind} ${label}: typeDefs (SDL string) is required`);
  if (typeof mod.resolvers !== 'function') fail(`${kind} ${label}: resolvers must be a function`);
  if (!mod.access || typeof mod.access !== 'object') fail(`${kind} ${label}: access map is required (root fields are denied by default)`);
  if (kind === 'schema module') {
    if (typeof mod.interface !== 'string' || !mod.interface) fail('schema module: interface id is required');
  } else if (!Array.isArray(mod.requires) || mod.requires.length === 0 || mod.requires.some((r) => typeof r !== 'string')) {
    fail(`link module ${label}: requires must be a non-empty array of interface ids`);
  }
}

function fieldNames(node) {
  return (node.fields ?? []).map((f) => f.name.value);
}

/** Parse one module and record what it defines, extends and contributes. */
function inspectModule(name, typeDefs, isLink, isBase) {
  let ast;
  try {
    ast = parse(typeDefs, { noLocation: true });
  } catch (error) {
    fail(`${name}: typeDefs do not parse: ${error.message}`);
  }
  const info = { name, ast, defined: new Set(), extended: new Set(), fields: [], rootFields: [] };
  for (const def of ast.definitions) {
    if (DEF_KINDS.has(def.kind)) {
      info.defined.add(def.name.value);
      for (const f of fieldNames(def)) info.fields.push(`${def.name.value}.${f}`);
    } else if (EXT_KINDS.has(def.kind)) {
      const target = def.name.value;
      if (target === 'Subscription') fail(`${name}: Subscription is not supported by this gateway`);
      info.extended.add(target);
      for (const f of fieldNames(def)) {
        info.fields.push(`${target}.${f}`);
        if (ROOTS.includes(target)) info.rootFields.push(`${target}.${f}`);
      }
    } else if (!isBase) {
      fail(`${name}: only type, interface, union, enum, input and scalar definitions and extensions are allowed (found ${def.kind})`);
    }
  }
  for (const root of ROOTS) {
    if (!isBase && info.defined.has(root)) fail(`${name}: must not define ${root}; use "extend type ${root}"`);
  }
  if (!isLink && !isBase) {
    for (const target of info.extended) {
      if (!ROOTS.includes(target) && !info.defined.has(target)) {
        fail(`${name}: extends "${target}", which it does not own; cross-capability fields belong in a link module`);
      }
    }
  }
  return info;
}

function guessGroupId(args) {
  const g = args?.groupId ?? args?.input?.groupId;
  return g;
}

/**
 * @param {object} options
 * @param {{ resolve(id: string): object|null, describe(): any, health?(ctx?: any): Promise<any> }} options.registry
 * @param {object[]} [options.schemaModules]
 * @param {object[]} [options.linkModules]
 * @param {object} [options.policy]  resolved policy config (group vocabulary)
 * @param {{ getGrant(groupId: string, capability: string): { enabled: boolean } }} [options.aiGovernance]
 * @param {(() => object) | object} [options.sovereignty]  public sovereignty report
 * @param {Partial<typeof DEFAULT_LIMITS>} [options.limits]
 * @param {boolean} [options.introspection=true]
 * @param {string[]} [options.publicFields]  root fields callable without a viewer
 * @param {{ record?(e: object): void }} [options.usageSink]
 * @param {{ error(entry: object): void }} [options.logger]
 */
export function createGateway({
  registry,
  schemaModules = [],
  linkModules = [],
  policy,
  aiGovernance,
  sovereignty,
  limits,
  introspection = true,
  publicFields = DEFAULT_PUBLIC_FIELDS,
  usageSink,
  logger = defaultLogger,
  healthTtlMs = 5000,
} = {}) {
  if (!registry || typeof registry.resolve !== 'function') throw new TypeError('createGateway requires a capability registry');
  const lim = { ...DEFAULT_LIMITS, ...(limits ?? {}) };
  const publicSet = new Set(publicFields);

  // 1. Which modules apply to this deployment.
  const seenInterfaces = new Set();
  const active = [];
  const skipped = [];
  for (const mod of schemaModules) {
    checkModuleShape(mod, 'schema module');
    if (seenInterfaces.has(mod.interface)) fail(`two schema modules were supplied for ${mod.interface}`);
    seenInterfaces.add(mod.interface);
    const provider = registry.resolve(mod.interface);
    if (!provider) {
      skipped.push({ interface: mod.interface, reason: 'no provider configured' });
      continue;
    }
    active.push({ ...mod, kind: 'schema', name: `schema:${mod.interface}`, provider });
  }
  const enabled = new Set(active.map((m) => m.interface));
  const links = [];
  for (const mod of linkModules) {
    checkModuleShape(mod, 'link module');
    const missing = mod.requires.filter((r) => !enabled.has(r));
    if (missing.length > 0) {
      skipped.push({ links: mod.requires, reason: `not enabled: ${missing.join(', ')}` });
      continue;
    }
    links.push({ ...mod, kind: 'link', name: `links:${mod.requires.join('+')}` });
  }
  const providers = Object.fromEntries(active.map((m) => [m.interface, m.provider]));

  // 2. Merge SDL; refuse collisions with a message naming both owners.
  const base = { name: 'gateway', kind: 'base', typeDefs: BASE_TYPE_DEFS, access: BASE_ACCESS };
  const everyone = [base, ...active, ...links];
  const infos = everyone.map((m) => inspectModule(m.name, m.typeDefs, m.kind === 'link', m.kind === 'base'));
  const typeOwner = new Map();
  const fieldOwner = new Map();
  for (const info of infos) {
    for (const t of info.defined) {
      if (typeOwner.has(t)) fail(`type "${t}" is defined by both ${typeOwner.get(t)} and ${info.name}`);
      typeOwner.set(t, info.name);
    }
  }
  for (const info of infos) {
    for (const t of info.extended) {
      if (!typeOwner.has(t)) fail(`${info.name}: extends "${t}", which no enabled module defines`);
    }
    for (const f of info.fields) {
      if (fieldOwner.has(f)) fail(`field "${f}" is declared by both ${fieldOwner.get(f)} and ${info.name}`);
      fieldOwner.set(f, info.name);
    }
  }
  let schema;
  try {
    schema = buildASTSchema({ kind: 'Document', definitions: infos.flatMap((i) => i.ast.definitions) });
  } catch (error) {
    fail(`schema modules do not compose: ${error.message}`);
  }
  const nodeInterface = schema.getType('Node');
  const nodeTypes = new Set(schema.getPossibleTypes(nodeInterface).map((t) => t.name));

  // 3. Deny by default: every root field, and every node type, must have an access rule.
  const rules = new Map(); // "Type.field" | "Node.Type" -> rule
  for (const mod of everyone) {
    const info = infos.find((i) => i.name === mod.name);
    for (const [key, rule] of Object.entries(mod.access)) {
      if (!ACCESS_KEY.test(key)) fail(`${mod.name}: access key "${key}" must look like Type.field`);
      const isFn = typeof rule === 'function';
      if (!isFn && typeof rule !== 'string') fail(`${mod.name}: access["${key}"] must be a grant name, "authenticated", or a function`);
      if (key.startsWith('Node.')) {
        if (!nodeTypes.has(key.slice(5)) || typeOwner.get(key.slice(5)) !== mod.name) {
          fail(`${mod.name}: access["${key}"] names a type that is not one of its Node types`);
        }
      } else if (fieldOwner.get(key) !== mod.name) {
        fail(`${mod.name}: access["${key}"] does not match a field this module declares`);
      }
      rules.set(key, rule);
    }
    for (const rootField of info.rootFields) {
      if (!rules.has(rootField)) fail(`${mod.name}: no access rule for ${rootField}; root fields are denied by default`);
    }
  }

  // 4. Nodes.
  const nodeByPrefix = new Map();
  const nodeByType = new Map();
  for (const mod of [...active, ...links]) {
    for (const [typeName, entry] of Object.entries(mod.nodes ?? {})) {
      if (typeOwner.get(typeName) !== mod.name) fail(`${mod.name}: nodes["${typeName}"] is not a type this module defines`);
      if (!nodeTypes.has(typeName)) fail(`${mod.name}: ${typeName} must implement Node to be listed under nodes`);
      if (!entry || typeof entry.prefix !== 'string' || typeof entry.load !== 'function') {
        fail(`${mod.name}: nodes["${typeName}"] needs a prefix and a load function`);
      }
      try {
        encodeId(entry.prefix, 'x');
      } catch {
        fail(`${mod.name}: nodes["${typeName}"].prefix "${entry.prefix}" is not a valid id prefix`);
      }
      if (nodeByPrefix.has(entry.prefix)) fail(`id prefix "${entry.prefix}" is used by two node types`);
      if (!rules.has(`Node.${typeName}`)) fail(`${mod.name}: no access rule for Node.${typeName}; node lookups are denied by default`);
      const record = { ...entry, typeName, provider: mod.provider, providers, ruleKey: `Node.${typeName}` };
      nodeByPrefix.set(entry.prefix, record);
      nodeByType.set(typeName, record);
    }
  }
  for (const t of nodeTypes) {
    if (!nodeByType.has(t) && t !== 'Viewer') fail(`type ${t} implements Node but its module does not list it under nodes`);
  }

  // 5. Health, shared across requests briefly so a public field cannot amplify into provider probes.
  let healthCache = { at: 0, byInterface: new Map() };
  async function healthByInterface() {
    const now = Date.now();
    if (now - healthCache.at < healthTtlMs) return healthCache.byInterface;
    const byInterface = new Map();
    try {
      const report = await registry.health();
      for (const probe of report?.probes ?? []) {
        if (typeof probe?.name === 'string' && probe.name.startsWith('interface:')) {
          byInterface.set(probe.name.slice('interface:'.length), HEALTH_STATES.has(probe.status) ? probe.status : 'unknown');
        }
      }
    } catch {
      // unknown, never ok
    }
    healthCache = { at: now, byInterface };
    return byInterface;
  }

  // 6. Resolvers: the gateway's own, then each module's, attached by walking the type map.
  const ids = Object.freeze({ encode: encodeId, decode: decodeId });
  const baseResolvers = {
    JSON: {
      serialize: (v) => v,
      parseValue: (v) => v,
      parseLiteral: (ast, vars) => valueFromASTUntyped(ast, vars),
    },
    Query: {
      viewer: (_p, _a, ctx) => ({
        id: ctx.viewer.id,
        displayName: ctx.viewer.displayName ?? null,
        role: ctx.principal.role,
        isAdmin: ctx.principal.isAdmin,
        groups: ctx.principal.groups,
        capabilities: ctx.principal.capabilities,
      }),
      async node(_p, { id }, ctx) {
        const decoded = decodeId(id);
        const entry = decoded && nodeByPrefix.get(decoded.prefix);
        if (!entry) return null;
        enforce(entry.ruleKey, rules.get(entry.ruleKey), { id }, ctx);
        const found = await entry.load(decoded.localId, { provider: entry.provider, providers, ctx });
        return found ? { ...found, __typename: entry.typeName } : null;
      },
      async capabilities() {
        const health = await healthByInterface();
        return registry
          .describe()
          .interfaces.filter((i) => i.provider)
          .map((i) => ({
            interface: i.interface,
            provider: { id: i.provider.pluginId, kind: i.provider.kind },
            status: health.get(i.interface) ?? 'unknown',
            sovereignty: i.provider.sovereignty ?? null,
          }));
      },
      sovereignty() {
        try {
          return typeof sovereignty === 'function' ? sovereignty() : sovereignty ?? null;
        } catch {
          throw new GatewayError('UNAVAILABLE', 'Sovereignty report is unavailable');
        }
      },
    },
    Mutation: { gatewayPing: () => true },
    Node: { __resolveType: (value) => value?.__typename },
  };

  function attach(moduleName, resolverMap, { builtin = false } = {}) {
    for (const [typeName, fields] of Object.entries(resolverMap ?? {})) {
      const type = schema.getType(typeName);
      if (!type) fail(`${moduleName}: resolvers for unknown type "${typeName}"`);
      if (!builtin && !(infos.find((i) => i.name === moduleName).defined.has(typeName) || infos.find((i) => i.name === moduleName).extended.has(typeName))) {
        fail(`${moduleName}: resolvers for "${typeName}", which it neither defines nor extends`);
      }
      if (isScalarType(type)) {
        for (const k of ['serialize', 'parseValue', 'parseLiteral']) if (typeof fields[k] === 'function') type[k] = fields[k];
        continue;
      }
      for (const [fieldName, resolver] of Object.entries(fields ?? {})) {
        if (fieldName === '__resolveType') {
          if (!isInterfaceType(type) && !isUnionType(type)) fail(`${moduleName}: __resolveType on non-abstract type ${typeName}`);
          type.resolveType = resolver;
          continue;
        }
        if (!isObjectType(type) && !isInterfaceType(type)) fail(`${moduleName}: resolvers for ${typeName} are not supported`);
        const field = type.getFields()[fieldName];
        if (!field) fail(`${moduleName}: resolver for unknown field ${typeName}.${fieldName}`);
        if (!builtin && fieldOwner.get(`${typeName}.${fieldName}`) !== moduleName) {
          fail(`${moduleName}: resolver for ${typeName}.${fieldName}, which belongs to ${fieldOwner.get(`${typeName}.${fieldName}`)}`);
        }
        const fn = typeof resolver === 'function' ? resolver : resolver?.resolve;
        if (typeof fn !== 'function') fail(`${moduleName}: resolver ${typeName}.${fieldName} must be a function`);
        field.resolve = fn;
      }
    }
  }
  attach('gateway', baseResolvers, { builtin: true });
  for (const mod of [...active, ...links]) {
    const map = mod.kind === 'schema'
      ? mod.resolvers({ provider: mod.provider, providers, ids })
      : mod.resolvers({ providers, ids });
    attach(mod.name, map);
    // Node types get a default global id derived from the local one.
    for (const [typeName, entry] of Object.entries(mod.nodes ?? {})) {
      const idField = schema.getType(typeName).getFields().id;
      if (!idField.resolve) {
        idField.resolve = (obj) => encodeId(entry.prefix, entry.localId ? entry.localId(obj) : obj.id);
      }
    }
  }

  // 7. Enforcement wrapper.
  function checkAi(grant, args, ctx) {
    if (!ctx.aiGovernance || !AI_CAPABILITIES.includes(grant)) return false;
    const groupId = guessGroupId(args);
    if (groupId !== undefined) {
      if (typeof groupId !== 'string' || !canAccessSilo(ctx.principal, groupId)) return false;
      return ctx.aiGovernance.getGrant(groupId, grant).enabled === true;
    }
    return ctx.principal.silos.some((silo) => ctx.aiGovernance.getGrant(silo, grant).enabled === true);
  }

  function enforce(label, rule, args, ctx) {
    if (publicSet.has(label)) return;
    if (!ctx.viewer) throw new GatewayError('UNAUTHENTICATED', 'Authentication required');
    if (rule === undefined) throw new GatewayError('FORBIDDEN', 'Access denied');
    let grant = rule;
    if (typeof rule === 'function') {
      try {
        grant = rule(args, ctx);
      } catch {
        grant = null;
      }
    }
    if (grant === 'authenticated') return;
    let allowed = false;
    if (typeof grant === 'string') {
      if (grant.startsWith('ai-')) allowed = checkAi(grant, args, ctx);
      else if (grant.startsWith('cap-')) allowed = canAccessCapability(ctx.principal, grant);
    }
    if (!allowed) throw new GatewayError('FORBIDDEN', 'Access denied');
  }

  for (const [label, rule] of rules) {
    if (label.startsWith('Node.')) continue;
    const [typeName, fieldName] = label.split('.');
    const field = schema.getType(typeName).getFields()[fieldName];
    const inner = field.resolve;
    if (typeof inner !== 'function') {
      if (ROOTS.includes(typeName)) fail(`${fieldOwner.get(label)}: no resolver for ${label}`);
    }
    const original = inner ?? ((parent) => parent?.[fieldName]);
    field.resolve = (parent, args, ctx, info) => {
      enforce(label, rule, args, ctx);
      return original(parent, args, ctx, info);
    };
  }
  // A public field with no rule of its own still has a resolver; nothing else is reachable unwrapped.
  for (const root of ROOTS) {
    const type = schema.getType(root);
    for (const [fieldName, field] of Object.entries(type.getFields())) {
      if (!rules.has(`${root}.${fieldName}`)) fail(`${root}.${fieldName} has no access rule`);
      if (typeof field.resolve !== 'function') fail(`no resolver for ${root}.${fieldName}`);
    }
  }

  // 8. Execution.
  const validationRules = introspection ? specifiedRules : [...specifiedRules, NoSchemaIntrospectionCustomRule];
  const failWith = (requestId, errors) => ({ errors: redactErrors(errors, { logger, introspection, requestId }) });
  const rejected = (requestId, code, message) =>
    failWith(requestId, [new GraphQLError(message, { extensions: { code } })]);

  async function execute({ query, variables, operationName, viewer = null, context = {} } = {}) {
    const requestId = randomUUID();
    if (typeof query !== 'string' || query.trim() === '') return rejected(requestId, 'BAD_REQUEST', 'query is required');
    if (query.length > lim.maxQueryLength) return rejected(requestId, 'QUERY_TOO_LARGE', 'query is too large');
    if (variables !== undefined && variables !== null && (typeof variables !== 'object' || Array.isArray(variables))) {
      return rejected(requestId, 'BAD_REQUEST', 'variables must be an object');
    }
    let document;
    try {
      document = parse(query, { maxTokens: 10000 });
    } catch (error) {
      return failWith(requestId, [error]);
    }
    const problems = validate(schema, document, validationRules);
    if (problems.length > 0) return failWith(requestId, problems.slice(0, 10));
    const { depth, cost } = analyzeOperation(schema, document, operationName, variables ?? {}, lim);
    if (depth > lim.maxDepth) return rejected(requestId, 'QUERY_TOO_DEEP', `query depth ${depth} exceeds the limit of ${lim.maxDepth}`);
    if (cost > lim.maxCost) return rejected(requestId, 'QUERY_TOO_COSTLY', `query cost ${cost} exceeds the limit of ${lim.maxCost}`);

    let normalized = null;
    if (viewer) {
      if (typeof viewer.id !== 'string' || !viewer.id) return rejected(requestId, 'UNAUTHENTICATED', 'Authentication required');
      normalized = Object.freeze({ ...viewer, groups: Object.freeze([...(viewer.groups ?? [])]) });
    }
    const principal = normalized ? parsePrincipalFromGroups(normalized.groups, policy) : null;
    const ctx = {
      ...context,
      requestId,
      viewer: normalized,
      principal,
      policy,
      aiGovernance,
      usageSink,
      providers: Object.freeze({ ...providers }),
      ids,
      loader: createLoaderRegistry(),
    };
    try {
      const result = await graphqlExecute({
        schema,
        document,
        variableValues: variables ?? undefined,
        operationName,
        contextValue: ctx,
      });
      const out = { data: result.data };
      if (result.errors?.length) out.errors = redactErrors(result.errors, { logger, introspection, requestId });
      return out;
    } catch (error) {
      return failWith(requestId, [Object.assign(new GraphQLError('execution failed'), { originalError: error })]);
    }
  }

  return {
    schema,
    execute,
    /** Which interfaces and links are live, and which were skipped and why. Safe to log. */
    describe() {
      return {
        interfaces: active.map((m) => m.interface),
        links: links.map((m) => m.requires),
        skipped,
        types: Object.keys(schema.getTypeMap()).filter((t) => !t.startsWith('__')).sort(),
        limits: { ...lim },
        introspection,
      };
    },
  };
}

