// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
/**
 * Node registry. Nodes dial in (nothing here connects to a node), hold a lease
 * renewed by heartbeats, and become unavailable when heartbeats stop. They are
 * never deleted by expiry: a laptop that comes back revives its record.
 */
import { randomUUID } from 'node:crypto';
import { validateNodeRegistration, validateAvailabilityWindow } from './interface.mjs';


function minutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** True when `now` (ms) falls inside any window; an empty list means always. */
export function inAvailabilityWindow(windows, now) {
  if (!windows || windows.length === 0) return true;
  return windows.some((w) => {
    const local = new Date(now + (w.utcOffsetMin || 0) * 60000);
    const day = local.getUTCDay();
    const prev = (day + 6) % 7;
    const m = local.getUTCHours() * 60 + local.getUTCMinutes();
    const days = w.days || [0, 1, 2, 3, 4, 5, 6];
    const s = minutes(w.start);
    const e = minutes(w.end);
    if (s === e) return days.includes(day);
    if (s < e) return days.includes(day) && m >= s && m < e;
    return (days.includes(day) && m >= s) || (days.includes(prev) && m < e);
  });
}

const warmKey = (capability, model) => `${capability}|${model}`;

export function createRegistry({ clock = Date.now, leaseSec = 30, newId = randomUUID } = {}) {
  const nodes = new Map();

  function availability(node, now = clock()) {
    if (node.retired) return { available: false, reason: 'deregistered' };
    if (node.paused) return { available: false, reason: 'paused' };
    if (now > node.lastHeartbeatAt + node.leaseMs) return { available: false, reason: 'lease-expired' };
    if (!inAvailabilityWindow(node.availability, now)) return { available: false, reason: 'outside-window' };
    return { available: true, reason: null };
  }

  function view(node, now = clock()) {
    const a = availability(node, now);
    return {
      nodeId: node.nodeId,
      hardwareOwner: node.hardwareOwner,
      capabilities: node.capabilities.map((c) => ({ ...c })),
      availability: node.availability.map((w) => ({ ...w })),
      labels: { ...node.labels },
      maxConcurrent: node.maxConcurrent,
      status: a.available ? 'available' : 'unavailable',
      unavailableReason: a.reason,
      paused: node.paused,
      inflight: node.inflight,
      reportedLoad: node.reportedLoad,
      warm: [...node.warm],
      registeredAt: new Date(node.registeredAt).toISOString(),
      lastHeartbeatAt: new Date(node.lastHeartbeatAt).toISOString(),
      leaseExpiresAt: new Date(node.lastHeartbeatAt + node.leaseMs).toISOString(),
    };
  }

  return {
    warmKey,
    availability,
    view,

    register(reg) {
      const v = validateNodeRegistration(reg);
      if (!v.ok) return { ok: false, error: 'invalid-registration', errors: v.errors };
      const now = clock();
      const prev = nodes.get(reg.nodeId);
      const node = {
        nodeId: reg.nodeId,
        hardwareOwner: reg.hardwareOwner,
        capabilities: reg.capabilities.map((c) => ({
          capability: c.capability,
          model: c.model,
          ...(c.vramMb != null ? { vramMb: c.vramMb } : {}),
          ...(c.endpoint ? { endpoint: c.endpoint } : {}),
        })),
        availability: (reg.availability || []).map((w) => ({ ...w })),
        labels: { ...(reg.labels || {}) },
        maxConcurrent: reg.maxConcurrent || 1,
        leaseId: newId(),
        leaseMs: Math.max(5, reg.leaseSec || leaseSec) * 1000,
        lastHeartbeatAt: now,
        registeredAt: prev ? prev.registeredAt : now,
        paused: Boolean(reg.paused),
        retired: false,
        inflight: prev ? prev.inflight : 0,
        reportedLoad: 0,
        warm: new Set(),
      };
      nodes.set(node.nodeId, node);
      return {
        ok: true,
        nodeId: node.nodeId,
        leaseId: node.leaseId,
        leaseExpiresAt: new Date(now + node.leaseMs).toISOString(),
        heartbeatSec: Math.max(1, Math.floor(node.leaseMs / 3000)),
      };
    },

    heartbeat(nodeId, beat = {}) {
      const node = nodes.get(nodeId);
      if (!node || node.leaseId !== beat.leaseId) return { ok: false, error: 'unknown-lease' };
      if (node.retired) return { ok: false, error: 'deregistered' };
      node.lastHeartbeatAt = clock();
      if (typeof beat.paused === 'boolean') node.paused = beat.paused;
      if (Number.isFinite(beat.load)) node.reportedLoad = Math.min(1, Math.max(0, beat.load));
      if (Array.isArray(beat.warm)) {
        node.warm = new Set(beat.warm.filter((w) => w && w.capability && w.model).map((w) => warmKey(w.capability, w.model)));
      }
      if (Array.isArray(beat.availability) && beat.availability.every(validateAvailabilityWindow)) {
        node.availability = beat.availability.map((w) => ({ ...w }));
      }
      return { ok: true, leaseExpiresAt: new Date(node.lastHeartbeatAt + node.leaseMs).toISOString() };
    },

    deregister(nodeId, leaseId) {
      const node = nodes.get(nodeId);
      if (!node || node.leaseId !== leaseId) return { ok: false, error: 'unknown-lease' };
      node.retired = true; // kept for history; the owner can register again
      return { ok: true };
    },

    get: (nodeId) => nodes.get(nodeId) || null,
    all: () => [...nodes.values()],
    list: () => [...nodes.values()].map((n) => view(n)),
  };
}
