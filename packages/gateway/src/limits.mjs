// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
import { getNamedType, getNullableType, isCompositeType, isListType, getOperationAST } from 'graphql';

export const DEFAULT_LIMITS = Object.freeze({
  maxDepth: 10,
  maxCost: 1000,
  defaultListSize: 10,
  maxListSize: 1000,
  maxQueryLength: 20000,
});

const SIZE_ARGS = ['limit', 'first', 'pageSize', 'take'];

function listSize(selection, variables, limits) {
  for (const arg of selection.arguments ?? []) {
    if (!SIZE_ARGS.includes(arg.name.value)) continue;
    let n;
    if (arg.value.kind === 'IntValue') n = Number.parseInt(arg.value.value, 10);
    else if (arg.value.kind === 'Variable') n = variables?.[arg.value.name.value];
    if (Number.isInteger(n) && n >= 0) return Math.min(n, limits.maxListSize);
  }
  return limits.defaultListSize;
}

/**
 * Static depth and cost of the selected operation. A field costs 1; a list field
 * costs 1 + size * (cost of its children), where size is its limit/first argument
 * or a default. Introspection selections are not counted (they are bounded by the
 * schema and switched off wholesale in production). Fragments are memoised so a
 * query of fragments referring to fragments cannot make the analysis itself slow.
 */
export function analyzeOperation(schema, document, operationName, variables, limits) {
  const operation = getOperationAST(document, operationName);
  if (!operation) return { depth: 0, cost: 0 };
  const fragments = new Map();
  for (const def of document.definitions) if (def.kind === 'FragmentDefinition') fragments.set(def.name.value, def);
  const memo = new Map();

  function walk(selectionSet, parentType) {
    let depth = 0;
    let cost = 0;
    for (const selection of selectionSet.selections) {
      if (selection.kind === 'Field') {
        const name = selection.name.value;
        if (name.startsWith('__')) continue;
        const def = typeof parentType.getFields === 'function' ? parentType.getFields()[name] : undefined;
        if (!def) continue;
        const named = getNamedType(def.type);
        const child = selection.selectionSet && isCompositeType(named)
          ? walk(selection.selectionSet, named)
          : { depth: 0, cost: 0 };
        const factor = isListType(getNullableType(def.type)) ? listSize(selection, variables, limits) : 1;
        cost += 1 + factor * child.cost;
        depth = Math.max(depth, 1 + child.depth);
      } else if (selection.kind === 'InlineFragment') {
        const type = selection.typeCondition ? schema.getType(selection.typeCondition.name.value) : parentType;
        if (!type) continue;
        const r = walk(selection.selectionSet, type);
        cost += r.cost;
        depth = Math.max(depth, r.depth);
      } else if (selection.kind === 'FragmentSpread') {
        const fragment = fragments.get(selection.name.value);
        if (!fragment) continue;
        if (!memo.has(fragment.name.value)) {
          const type = schema.getType(fragment.typeCondition.name.value);
          memo.set(fragment.name.value, type ? walk(fragment.selectionSet, type) : { depth: 0, cost: 0 });
        }
        const r = memo.get(fragment.name.value);
        cost += r.cost;
        depth = Math.max(depth, r.depth);
      }
    }
    return { depth, cost };
  }

  const root = operation.operation === 'mutation' ? schema.getMutationType() : schema.getQueryType();
  return root ? walk(operation.selectionSet, root) : { depth: 0, cost: 0 };
}
