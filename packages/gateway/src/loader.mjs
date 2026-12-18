// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Tiny per-request batching loader (the part of dataloader this project needs).
 * Calls made in the same tick are collected into one batchFn(keys) call; results
 * are cached by key for the lifetime of the loader, which is one request.
 */
export function createLoader(batchFn, { maxBatch = 100 } = {}) {
  if (typeof batchFn !== 'function') throw new TypeError('batchFn must be a function');
  const cache = new Map();
  let queue = [];
  let scheduled = false;

  async function flush() {
    scheduled = false;
    const batch = queue;
    queue = [];
    for (let i = 0; i < batch.length; i += maxBatch) {
      const part = batch.slice(i, i + maxBatch);
      let values;
      try {
        values = await batchFn(part.map((p) => p.key));
        if (!Array.isArray(values) || values.length !== part.length) {
          throw new Error('batch function must return one value per key, in order');
        }
      } catch (error) {
        for (const p of part) p.reject(error);
        continue;
      }
      part.forEach((p, n) => (values[n] instanceof Error ? p.reject(values[n]) : p.resolve(values[n])));
    }
  }

  return {
    load(key) {
      const id = typeof key === 'string' ? key : JSON.stringify(key);
      if (cache.has(id)) return cache.get(id);
      const promise = new Promise((resolve, reject) => queue.push({ key, resolve, reject }));
      cache.set(id, promise);
      if (!scheduled) {
        scheduled = true;
        queueMicrotask(flush);
      }
      return promise;
    },
    loadMany(keys) {
      return Promise.all(keys.map((k) => this.load(k)));
    },
  };
}

/** One registry per request: ctx.loader('name', batchFn) returns the same loader every time. */
export function createLoaderRegistry() {
  const loaders = new Map();
  return (name, batchFn, options) => {
    if (!loaders.has(name)) loaders.set(name, createLoader(batchFn, options));
    return loaders.get(name);
  };
}
