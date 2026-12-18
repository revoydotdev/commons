#!/usr/bin/env node
/**
 * Commons durable job worker runner.
 * Polls jobs.leaseNext() and acknowledges or fails each job with graceful
 * SIGTERM shutdown.
 * @license AGPL-3.0-or-later
 */

import { pathToFileURL } from 'node:url';

import { createJobQueue } from '../../../packages/core/src/jobs.mjs';

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

function resolveHandler(handlers, type) {
  if (handlers instanceof Map) return handlers.get(type);
  if (typeof handlers === 'function') return handlers;
  if (handlers && typeof handlers === 'object') return handlers[type];
  return undefined;
}

/**
 * Create a poll-driven job worker over any queue matching the @commons/core
 * job queue contract.
 */
export function createJobWorker({
  jobs,
  handlers = {},
  workerId = `worker-${process.pid}`,
  pollIntervalMs = 250,
  logger = console,
} = {}) {
  if (!jobs || typeof jobs.leaseNext !== 'function') {
    throw new TypeError('jobs with leaseNext() is required');
  }

  const interval = Number.isFinite(pollIntervalMs) && pollIntervalMs >= 0 ? pollIntervalMs : 250;
  let running = false;
  let stopped = false;
  let loopPromise = null;
  let activeJob = null;
  let controller = null;

  async function handleJob(job) {
    const jobId = job.id ?? job.jobId;
    if (jobId === undefined || jobId === null) {
      throw new Error('leased job is missing an id');
    }
    const handler = resolveHandler(handlers, job.type);
    if (typeof handler !== 'function') {
      if (typeof jobs.fail === 'function') {
        await jobs.fail(jobId, new Error(`no handler for job type: ${String(job.type)}`));
      }
      return { processed: true, ok: false, jobId, type: job.type };
    }
    try {
      const result = await handler(job.payload ?? {}, job);
      if (typeof jobs.ack === 'function') await jobs.ack(jobId);
      return { processed: true, ok: true, jobId, type: job.type, result };
    } catch (error) {
      if (typeof jobs.fail === 'function') await jobs.fail(jobId, error);
      return { processed: true, ok: false, jobId, type: job.type };
    }
  }

  async function processOne() {
    if (activeJob) return null;
    let leased;
    try {
      leased = await jobs.leaseNext(workerId);
    } catch (error) {
      logger?.error?.(
        JSON.stringify({
          event: 'commons.worker.lease_failed',
          message: String(error?.message ?? error),
        }),
      );
      return null;
    }
    if (!leased) return null;
    const jobsToRun = Array.isArray(leased) ? leased : [leased];
    let lastResult = null;
    for (const job of jobsToRun) {
      if (!job) continue;
      activeJob = job;
      try {
        lastResult = await handleJob(job);
      } finally {
        activeJob = null;
      }
    }
    return lastResult;
  }

  async function loop() {
    try {
      while (!stopped) {
        let result = null;
        try {
          result = await processOne();
        } catch (error) {
          logger?.error?.(
            JSON.stringify({
              event: 'commons.worker.loop_error',
              message: String(error?.message ?? error),
            }),
          );
        }
        if (result?.processed) continue;
        if (stopped) break;
        await sleep(interval, controller?.signal);
      }
    } finally {
      running = false;
    }
  }

  function start() {
    if (running) return loopPromise;
    running = true;
    stopped = false;
    controller = new AbortController();
    loopPromise = loop();
    return loopPromise;
  }

  async function stop() {
    stopped = true;
    controller?.abort();
    if (activeJob) {
      // Wait for the in-flight handler/ack to settle before exiting.
      await Promise.resolve();
    }
    if (loopPromise) {
      await loopPromise;
      loopPromise = null;
    }
    return { stopped: true, activeJob: activeJob ? activeJob.id ?? activeJob.jobId : null };
  }

  return {
    start,
    stop,
    processOne,
    isRunning: () => running,
  };
}

export async function main(env = process.env) {
  const pollIntervalMs = Number.parseInt(env.COMMONS_JOB_POLL_MS ?? '250', 10);
  const workerId = env.COMMONS_WORKER_ID ?? `worker-${process.pid}`;
  const jobs = createJobQueue();
  const worker = createJobWorker({
    jobs,
    handlers: {},
    workerId,
    pollIntervalMs: Number.isFinite(pollIntervalMs) ? pollIntervalMs : 250,
  });

  console.log(JSON.stringify({ event: 'commons.worker.started', workerId }));
  worker.start();

  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    console.log(JSON.stringify({ event: 'commons.worker.shutting_down', signal, workerId }));
    try {
      await worker.stop();
      process.exitCode = 0;
    } catch (error) {
      console.error(
        JSON.stringify({
          event: 'commons.worker.stop_failed',
          message: String(error?.message ?? error),
        }),
      );
      process.exitCode = 1;
    }
  };

  process.on('SIGTERM', () => {
    shutdown('SIGTERM').catch(() => {});
  });
  process.on('SIGINT', () => {
    shutdown('SIGINT').catch(() => {});
  });

  return worker;
}

const isMain =
  typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main().catch((error) => {
    console.error(
      JSON.stringify({
        event: 'commons.worker.start_failed',
        message: String(error?.message ?? error),
      }),
    );
    process.exitCode = 1;
  });
}
