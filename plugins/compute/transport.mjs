// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
/**
 * Default transport: an in-memory long-poll queue. Nodes call poll() over an
 * outbound HTTPS request and receive a job or hint; they post the answer with
 * complete(). A transport is anything with:
 *   dispatch({ node, job })  -> Promise<{ ok, result?, error? }>
 *   hint({ node, message })  -> void (best effort)
 *   cancel(jobId)            -> void
 */
export function createPollTransport({ setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const queues = new Map(); // nodeId -> { items: [], waiter: null }
  const pending = new Map(); // jobId -> { nodeId, resolve }

  const q = (nodeId) => {
    if (!queues.has(nodeId)) queues.set(nodeId, { items: [], waiter: null });
    return queues.get(nodeId);
  };

  function push(nodeId, message) {
    const queue = q(nodeId);
    if (queue.waiter) {
      const { resolve, timer } = queue.waiter;
      queue.waiter = null;
      clearTimer(timer);
      resolve(message);
    } else {
      queue.items.push(message);
    }
  }

  return {
    dispatch({ node, job }) {
      return new Promise((resolve) => {
        pending.set(job.jobId, { nodeId: node.nodeId, resolve });
        push(node.nodeId, { type: 'job', ...job });
      });
    },
    hint({ node, message }) {
      push(node.nodeId, { type: 'hint', ...message });
    },
    cancel(jobId) {
      const p = pending.get(jobId);
      if (!p) return;
      pending.delete(jobId);
      const queue = q(p.nodeId);
      queue.items = queue.items.filter((m) => m.jobId !== jobId);
    },
    /** Node side: resolves with the next message, or null after waitMs. */
    poll(nodeId, waitMs = 25000) {
      const queue = q(nodeId);
      if (queue.items.length) return Promise.resolve(queue.items.shift());
      if (queue.waiter) queue.waiter.resolve(null); // a newer poll replaces a stale one
      return new Promise((resolve) => {
        const timer = setTimer(() => {
          if (queue.waiter && queue.waiter.resolve === resolve) queue.waiter = null;
          resolve(null);
        }, waitMs);
        queue.waiter = { resolve, timer };
      });
    },
    /** Node side: only the node the job was sent to may answer it. */
    complete(nodeId, jobId, outcome) {
      const p = pending.get(jobId);
      if (!p || p.nodeId !== nodeId) return false;
      pending.delete(jobId);
      p.resolve({ ok: Boolean(outcome && outcome.ok), result: outcome && outcome.result, error: outcome && outcome.error });
      return true;
    },
    pendingCount: () => pending.size,
  };
}
