#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
/**
 * nginx edge metrics — per-status-code and latency, from the timing log.
 *
 * WHY THIS EXISTS
 *
 * Prometheus could not see a single status code nginx served. The two sources
 * it had both miss the same class of failure:
 *
 *   - The portal's prom-client metrics only count requests that reach Node.
 *     nginx answers some requests itself, and the app never sees them.
 *   - nginx-prometheus-exporter is stub_status only: nginx_up, connections,
 *     and a total request count. No status codes at all.
 *
 * The nginx timing log already carries `status`, `request_time_seconds` and
 * `upstream_status` per request, and is privacy-minimised by design — no URI,
 * client IP, referrer, user agent or cookies. It is the correct input and it
 * costs nothing new to collect.
 *
 * HOW IT WORKS
 *
 * Runs on a timer, tails the log from a stored inode+offset high-water mark,
 * and accumulates into a state file. Prometheus counters must be monotonic, so
 * totals only ever increase; a log rotation resets the offset but never the
 * counters. On restart the counters resume from the state file, and if that
 * file is lost the counters restart at zero — which `rate()` handles as a
 * counter reset.
 *
 * Paths and domain come from /etc/commons/commons.env via the systemd unit:
 * ORG_DOMAIN, COMMONS_ROOT, TEXTFILE_DIR (plus optional NGINX_TIMING_LOG and
 * EDGE_STATE overrides). Run by commons-nginx-edge.timer, scraped via
 * node_exporter's textfile collector.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const ORG_DOMAIN = process.env.ORG_DOMAIN || 'example.org';
const COMMONS_ROOT = process.env.COMMONS_ROOT || '/opt/commons';
const TEXTFILE_DIR = process.env.TEXTFILE_DIR || '/var/lib/node_exporter/textfile_collector';
const LOG = process.env.NGINX_TIMING_LOG || `/var/log/nginx/${ORG_DOMAIN}-timing.json`;
const STATE = process.env.EDGE_STATE || path.join(COMMONS_ROOT, 'var', 'monitoring', 'nginx-edge-state.json');
const OUT = path.join(TEXTFILE_DIR, 'commons_nginx_edge.prom');

// Latency buckets in seconds. Deliberately weighted toward the fast end: the
// portal's own p95 target is sub-second, so wide buckets would hide exactly
// the regressions worth alerting on.
const BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

const emptyState = () => ({
  inode: null,
  offset: 0,
  byClass: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0, other: 0 },
  // Individually alertable statuses. Kept to a fixed, tiny set — status is a
  // bounded label but there is no reason to carry 60 series for it.
  byStatus: { 401: 0, 403: 0, 404: 0, 405: 0, 429: 0, 499: 0, 500: 0, 502: 0, 503: 0, 504: 0 },
  buckets: Object.fromEntries(BUCKETS.map((b) => [String(b), 0])),
  durSum: 0,
  durCount: 0,
});

function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE, 'utf8'));
    // Merge onto a fresh shape so a schema addition cannot crash the probe.
    return { ...emptyState(), ...s, byClass: { ...emptyState().byClass, ...s.byClass },
             byStatus: { ...emptyState().byStatus, ...s.byStatus },
             buckets: { ...emptyState().buckets, ...s.buckets } };
  } catch {
    return emptyState();
  }
}

async function main() {
  const state = readState();

  let st;
  try {
    st = fs.statSync(LOG);
  } catch {
    // No log yet (fresh host, or logrotate mid-flight). Re-publish the existing
    // counters rather than writing zeros, which would look like a reset.
    write(state, /* ok */ 0);
    return;
  }

  // Rotation detection: a new inode means a fresh file, so start at 0. A file
  // that shrank was truncated in place (copytruncate), same thing.
  if (state.inode !== st.ino || st.size < state.offset) {
    state.inode = st.ino;
    state.offset = 0;
  }

  if (st.size > state.offset) {
    const stream = fs.createReadStream(LOG, { start: state.offset, end: st.size - 1 });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }

      const status = Number(e.status);
      if (!Number.isFinite(status)) continue;

      const cls = status >= 200 && status < 300 ? '2xx'
        : status >= 300 && status < 400 ? '3xx'
          : status >= 400 && status < 500 ? '4xx'
            : status >= 500 && status < 600 ? '5xx'
              : 'other';
      state.byClass[cls] += 1;
      if (state.byStatus[status] !== undefined) state.byStatus[status] += 1;

      const d = Number(e.request_time_seconds);
      if (Number.isFinite(d)) {
        state.durSum += d;
        state.durCount += 1;
        for (const b of BUCKETS) if (d <= b) state.buckets[String(b)] += 1;
      }
    }
    state.offset = st.size;
  }

  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify(state));
  write(state, 1);
}

function write(state, ok) {
  const L = [];
  L.push('# HELP commons_nginx_responses_total Responses served by nginx, by status class (includes responses nginx answered without reaching the app)');
  L.push('# TYPE commons_nginx_responses_total counter');
  for (const [cls, n] of Object.entries(state.byClass)) {
    L.push(`commons_nginx_responses_total{class="${cls}"} ${n}`);
  }
  L.push('# HELP commons_nginx_responses_by_status_total Responses for individually alertable status codes');
  L.push('# TYPE commons_nginx_responses_by_status_total counter');
  for (const [code, n] of Object.entries(state.byStatus)) {
    L.push(`commons_nginx_responses_by_status_total{status="${code}"} ${n}`);
  }
  L.push('# HELP commons_nginx_request_duration_seconds Edge request duration as measured by nginx');
  L.push('# TYPE commons_nginx_request_duration_seconds histogram');
  // state.buckets[b] already counts every request with d <= b, so these are
  // cumulative by construction, as the histogram format requires.
  for (const b of BUCKETS) {
    L.push(`commons_nginx_request_duration_seconds_bucket{le="${b}"} ${state.buckets[String(b)]}`);
  }
  L.push(`commons_nginx_request_duration_seconds_bucket{le="+Inf"} ${state.durCount}`);
  L.push(`commons_nginx_request_duration_seconds_sum ${state.durSum.toFixed(3)}`);
  L.push(`commons_nginx_request_duration_seconds_count ${state.durCount}`);
  L.push('# HELP commons_nginx_edge_check_timestamp_seconds Unix time of the last edge-metrics run');
  L.push('# TYPE commons_nginx_edge_check_timestamp_seconds gauge');
  L.push(`commons_nginx_edge_check_timestamp_seconds ${Math.floor(Date.now() / 1000)}`);
  L.push('# HELP commons_nginx_edge_read_ok 1 if the timing log was readable on the last run');
  L.push('# TYPE commons_nginx_edge_read_ok gauge');
  L.push(`commons_nginx_edge_read_ok ${ok}`);

  fs.mkdirSync(TEXTFILE_DIR, { recursive: true });
  const tmp = path.join(TEXTFILE_DIR, `.commons_nginx_edge.${process.pid}`);
  fs.writeFileSync(tmp, L.join('\n') + '\n', { mode: 0o644 });
  fs.renameSync(tmp, OUT);
}

main().catch((e) => {
  console.error('nginx-edge-metrics failed:', e.message);
  process.exit(1);
});
