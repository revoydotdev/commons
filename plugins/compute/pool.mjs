// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
/**
 * The pool: registry + scheduler + grant check + usage events. Every external
 * effect is injected so tests run with a fake clock and fake transports:
 *
 *   clock()                      -> ms since epoch
 *   grants.check({groupId, capability}) -> { enabled, hardwarePolicy } | falsy
 *   transport                    -> see transport.mjs
 *   usageSink.record(event)      -> any object; default no-op
 *   hosted                       -> { enabled:false, name, run(job) } (default disabled)
 *   enrollmentTokens             -> accepted node credentials; none configured = no node can register
 */
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  DEFAULT_HARDWARE_POLICY,
  HARDWARE_POLICIES,
  JOB_STATUSES as S,
  validateJobRequest,
} from './interface.mjs';
import { createRegistry } from './registry.mjs';
import { createPollTransport } from './transport.mjs';
import { rankNodes } from './scheduler.mjs';

const sha = (s) => createHash('sha256').update(String(s)).digest();

export function createPool(config = {}) {
  const clock = config.clock || Date.now;
  const setTimer = config.setTimer || setTimeout;
  const clearTimer = config.clearTimer || clearTimeout;
  const newId = config.newId || randomUUID;
  const registry = createRegistry({ clock, leaseSec: config.leaseSec || 30, newId });
  const transport = config.transport || createPollTransport({ setTimer, clearTimer });
  const usageSink = config.usageSink && typeof config.usageSink.record === 'function' ? config.usageSink : { record() {} };
  const grants = config.grants || { check: () => null }; // default: every AI capability is off
  const hosted = { enabled: false, name: 'hosted', run: null, ...(config.hosted || {}) };
  const ownerPreference = config.ownerPreference || 'organisation-first';
  const jobTimeoutMs = config.jobTimeoutMs || 60000;
  const maxAttempts = config.maxAttempts || 2;
  const tokens = (config.enrollmentTokens || []).map(sha);
  const counters = { jobs: 0, usageSinkErrors: 0, refusedNoOwnedCapacity: 0 };

  function record(event) {
    try {
      const r = usageSink.record(event);
      if (r && typeof r.catch === 'function') r.catch(() => { counters.usageSinkErrors += 1; });
    } catch {
      counters.usageSinkErrors += 1; // a broken ledger never fails a job
    }
  }

  function usage({ capability, model, nodeId, hardwareOwner, startedAt, ok }) {
    record({
      type: 'inference',
      capability,
      model: model || 'unknown',
      providerId: 'compute-pool',
      nodeId: nodeId || null,
      hardwareOwner: hardwareOwner || 'unknown',
      startedAt: new Date(startedAt).toISOString(),
      durationMs: Math.max(0, clock() - startedAt),
      ok: Boolean(ok),
    });
  }

  async function authorise({ groupId, capability }) {
    let g = null;
    try {
      g = await grants.check({ groupId, capability });
    } catch {
      g = null; // fail closed
    }
    if (!g || !g.enabled) return { allowed: false };
    const hardwarePolicy = HARDWARE_POLICIES.includes(g.hardwarePolicy) ? g.hardwarePolicy : DEFAULT_HARDWARE_POLICY;
    return { allowed: true, hardwarePolicy };
  }

  function withTimeout(promise, ms) {
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimer(() => resolve({ ok: false, error: 'timeout' }), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimer(timer));
  }

  const nodeView = (node) => registry.view(node);

  async function submit(job) {
    const v = validateJobRequest(job);
    const jobId = newId();
    if (!v.ok) return { status: S.invalid, jobId, nodeId: null, hardwareOwner: null, reason: v.errors.join('; ') };
    const auth = await authorise(job);
    if (!auth.allowed) {
      return { status: S.denied, jobId, nodeId: null, hardwareOwner: null, reason: 'capability not enabled for this group' };
    }
    counters.jobs += 1;
    const startedAt = clock();
    const tried = new Set();
    let last = null; // last node attempt: { node, cap }
    let lastError = null;

    for (let i = 0; i < maxAttempts; i += 1) {
      const [pick] = rankNodes(registry, job, { ownerPreference, exclude: tried }, clock());
      if (!pick) break;
      const { node, cap, warm } = pick;
      tried.add(node.nodeId);
      last = { node, cap };
      node.inflight += 1;
      let out;
      try {
        out = await withTimeout(
          Promise.resolve(
            transport.dispatch({
              node: nodeView(node),
              job: { jobId, capability: job.capability, model: cap.model, payloadRef: job.payloadRef, warm },
            }),
          ).catch((e) => ({ ok: false, error: e && e.message ? e.message : 'transport-error' })),
          jobTimeoutMs,
        );
      } finally {
        node.inflight -= 1;
      }
      if (out && out.error === 'timeout' && typeof transport.cancel === 'function') transport.cancel(jobId);
      if (out && out.ok) {
        node.warm.add(registry.warmKey(cap.capability, cap.model));
        usage({ capability: job.capability, model: cap.model, nodeId: node.nodeId, hardwareOwner: node.hardwareOwner, startedAt, ok: true });
        return { status: S.completed, jobId, nodeId: node.nodeId, hardwareOwner: node.hardwareOwner, result: out.result };
      }
      lastError = (out && out.error) || 'node-error';
    }

    if (auth.hardwarePolicy === 'allow-hosted-fallback' && hosted.enabled && typeof hosted.run === 'function') {
      let out;
      try {
        out = await withTimeout(Promise.resolve(hosted.run({ jobId, capability: job.capability, model: job.model || null, payloadRef: job.payloadRef })), jobTimeoutMs);
      } catch (e) {
        out = { ok: false, error: e && e.message ? e.message : 'hosted-error' };
      }
      const ok = Boolean(out && out.ok);
      usage({ capability: job.capability, model: (out && out.model) || job.model, nodeId: null, hardwareOwner: 'third-party', startedAt, ok });
      return ok
        ? { status: S.completed, jobId, nodeId: null, hardwareOwner: 'third-party', result: out.result }
        : { status: S.failed, jobId, nodeId: null, hardwareOwner: 'third-party', reason: (out && out.error) || 'hosted-error' };
    }

    if (last) {
      usage({ capability: job.capability, model: last.cap.model, nodeId: last.node.nodeId, hardwareOwner: last.node.hardwareOwner, startedAt, ok: false });
    }
    const why = last ? `owned nodes failed (${lastError})` : 'no registered owned node is available for this capability';
    if (auth.hardwarePolicy === 'owned-only') {
      counters.refusedNoOwnedCapacity += 1;
      return { status: S.noOwnedCapacity, jobId, nodeId: last ? last.node.nodeId : null, hardwareOwner: last ? last.node.hardwareOwner : null, reason: `${why}; policy is owned-only, hosted fallback not used` };
    }
    return { status: S.noCapacity, jobId, nodeId: null, hardwareOwner: null, reason: `${why}; hosted fallback is not enabled` };
  }

  async function lookup(req) {
    const v = validateJobRequest({ ...req, payloadRef: 'stream' });
    if (!v.ok) return { status: S.invalid, candidates: [], reason: v.errors.join('; ') };
    const auth = await authorise(req);
    if (!auth.allowed) return { status: S.denied, candidates: [], hostedFallbackAllowed: false, reason: 'capability not enabled for this group' };
    const hostedFallbackAllowed = auth.hardwarePolicy === 'allow-hosted-fallback';
    const ranked = rankNodes(registry, req, { ownerPreference }, clock()).filter((r) => r.cap.endpoint);
    const candidates = ranked.map((r) => ({
      nodeId: r.node.nodeId,
      hardwareOwner: r.node.hardwareOwner,
      model: r.cap.model,
      endpoint: r.cap.endpoint,
      warm: r.warm,
    }));
    if (candidates.length) return { status: S.completed, candidates, hardwarePolicy: auth.hardwarePolicy, hostedFallbackAllowed };
    return {
      status: hostedFallbackAllowed ? S.noCapacity : S.noOwnedCapacity,
      candidates: [],
      hardwarePolicy: auth.hardwarePolicy,
      hostedFallbackAllowed,
      reason: 'no available owned node advertises a stream endpoint for this capability',
    };
  }

  /** Usage for a stream the caller ran itself (the live-caption router). No member ids, audio or text. */
  function reportStream(r = {}) {
    if (!r.capability) return { ok: false, error: 'capability required' };
    const node = r.nodeId ? registry.get(r.nodeId) : null;
    const owner = node ? node.hardwareOwner : r.nodeId ? 'unknown' : r.hosted ? 'third-party' : 'unknown';
    const end = clock();
    const dur = Math.max(0, Number(r.durationMs) || 0);
    usage({ capability: r.capability, model: r.model, nodeId: node ? node.nodeId : null, hardwareOwner: owner, startedAt: end - dur, ok: r.ok !== false });
    return { ok: true };
  }

  /** Call-driven warm-up: ask the best idle node to load a model before the first job. */
  async function warm(req) {
    const v = validateJobRequest({ ...req, payloadRef: 'warm' });
    if (!v.ok) return { hinted: null, reason: v.errors.join('; ') };
    const auth = await authorise(req);
    if (!auth.allowed) return { hinted: null, reason: 'capability not enabled for this group' };
    const pick = rankNodes(registry, req, { ownerPreference }, clock())[0];
    if (!pick) return { hinted: null, reason: 'no available node' };
    if (pick.warm) return { hinted: null, alreadyWarm: pick.node.nodeId };
    if (typeof transport.hint === 'function') {
      transport.hint({ node: nodeView(pick.node), message: { action: 'warm', capability: pick.cap.capability, model: pick.cap.model } });
    }
    return { hinted: pick.node.nodeId };
  }

  async function registerNode(reg, credential) {
    let ok = false;
    if (typeof config.authenticateNode === 'function') {
      ok = Boolean(await config.authenticateNode(credential, reg));
    } else if (tokens.length && credential != null) {
      const h = sha(credential);
      ok = tokens.some((t) => timingSafeEqual(t, h));
    } else if (!tokens.length) {
      return { ok: false, error: 'enrollment-not-configured' };
    }
    if (!ok) return { ok: false, error: 'unauthorised' };
    return registry.register(reg);
  }

  /** Per-capability view of owned capacity right now. */
  function capacity() {
    const now = clock();
    const out = {};
    for (const node of registry.all()) {
      const up = registry.availability(node, now).available;
      for (const cap of node.capabilities) {
        const c = (out[cap.capability] ||= { owned: { registered: 0, available: 0, warm: 0, freeSlots: 0, byOwner: { member: 0, organisation: 0 } }, models: {} });
        c.owned.registered += 1;
        c.models[cap.model] ||= { registered: 0, available: 0 };
        c.models[cap.model].registered += 1;
        if (!up) continue;
        c.owned.available += 1;
        c.models[cap.model].available += 1;
        c.owned.byOwner[node.hardwareOwner] += 1;
        c.owned.freeSlots += Math.max(0, node.maxConcurrent - node.inflight);
        if (node.warm.has(registry.warmKey(cap.capability, cap.model))) c.owned.warm += 1;
      }
    }
    return out;
  }

  return {
    registry,
    transport,
    counters,
    hostedEnabled: () => Boolean(hosted.enabled && hosted.run),
    submit,
    lookup,
    reportStream,
    warm,
    registerNode,
    heartbeat: (nodeId, beat) => registry.heartbeat(nodeId, beat),
    deregisterNode: (nodeId, leaseId) => registry.deregister(nodeId, leaseId),
    listNodes: () => registry.list(),
    capacity,
  };
}
