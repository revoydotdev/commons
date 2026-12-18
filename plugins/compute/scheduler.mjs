// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
/**
 * Node selection. Pure: takes registry records, returns an ordered candidate list.
 * Order: warm model first, then least loaded, then the configured owner preference
 * (organisation hardware or member hardware first), then nodeId so ties are stable.
 */

export const OWNER_PREFERENCES = Object.freeze(['organisation-first', 'member-first', 'none']);

function supports(node, capability, model) {
  return node.capabilities.find((c) => c.capability === capability && (!model || c.model === model)) || null;
}

function load(node) {
  return Math.max(node.inflight / node.maxConcurrent, node.reportedLoad || 0);
}

function ownerRank(owner, pref) {
  if (pref === 'organisation-first') return owner === 'organisation' ? 0 : 1;
  if (pref === 'member-first') return owner === 'member' ? 0 : 1;
  return 0;
}

/**
 * @returns {{node, cap, warm:boolean}[]} candidates with free capacity, best first
 */
export function rankNodes(registry, { capability, model }, { ownerPreference = 'organisation-first', exclude = new Set() } = {}, now) {
  const out = [];
  for (const node of registry.all()) {
    if (exclude.has(node.nodeId)) continue;
    if (!registry.availability(node, now).available) continue;
    const cap = supports(node, capability, model);
    if (!cap) continue;
    if (node.inflight >= node.maxConcurrent) continue;
    out.push({ node, cap, warm: node.warm.has(registry.warmKey(cap.capability, cap.model)) });
  }
  out.sort(
    (a, b) =>
      Number(b.warm) - Number(a.warm) ||
      load(a.node) - load(b.node) ||
      ownerRank(a.node.hardwareOwner, ownerPreference) - ownerRank(b.node.hardwareOwner, ownerPreference) ||
      a.node.nodeId.localeCompare(b.node.nodeId),
  );
  return out;
}
