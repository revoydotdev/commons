#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Plinth contributors
#
# Durable background-job probe.
#
# WHY THIS EXISTS
#
# A durable job can exhaust its retries, land in `dead_letter`, and stay there
# while the systemd units around it keep exiting successfully. A unit
# succeeding is not the work succeeding, so this probe exports job state
# directly. Prometheus needs data about jobs even when no failure count is
# non-zero.
#
# WHAT IT EXPORTS
#
# Outstanding counts by status, plus two things a bare count cannot express:
#   * dead-letters in the last 24h — actionable and self-clearing, so the alert
#     that pages someone does not latch on years-old rows
#   * last success per job_type — catches a job that has silently stopped being
#     scheduled at all, which no count of failures ever will
#
# Run by plinth-background-jobs.timer, scraped via node_exporter's textfile
# collector. Alerts live in deploy/monitoring/alerts.yml; see docs/RUNBOOKS.md.
set -u

if [[ -r /etc/plinth/plinth.env ]]; then
  set -a
  # shellcheck disable=SC1091
  . /etc/plinth/plinth.env
  set +a
fi

: "${ORG_DOMAIN:=example.org}"
: "${PLINTH_ROOT:=/opt/plinth}"
: "${TEXTFILE_DIR:=/var/lib/node_exporter/textfile_collector}"
TEXTFILE_DIR="${TEXTFILE_DIR%/}"

OUT="$TEXTFILE_DIR/plinth_background_jobs.prom"
DB_USER="${PLINTH_DB_USER:-plinth}"
DB_HOST="${PLINTH_DB_HOST:-localhost}"
DB_PORT="${PLINTH_DB_PORT:-5432}"
DB_NAME="${PLINTH_DB_NAME:-plinth}"
DSN="${PLINTH_DATABASE_URL:-postgresql://${DB_USER}@${DB_HOST}:${DB_PORT}/${DB_NAME}?sslmode=disable}"

# A database that cannot be read must never render as "zero failed jobs" —
# grey is not green. -1 is the unknown sentinel, matching check-failed-units.sh.
q() { psql "$DSN" -Atc "$1" 2>/dev/null; }

statuses=$(q "SELECT status, count(*) FROM background_jobs GROUP BY status" | tr '|' ' ')
recent_dead=$(q "SELECT count(*) FROM background_jobs WHERE status='dead_letter' AND completed_at > NOW() - INTERVAL '24 hours'")
oldest_pending=$(q "SELECT coalesce(round(EXTRACT(EPOCH FROM (NOW() - min(created_at)))), 0) FROM background_jobs WHERE status IN ('pending','retry')")
per_type_dead=$(q "SELECT job_type, count(*) FROM background_jobs WHERE status='dead_letter' GROUP BY job_type" | tr '|' ' ')
last_success=$(q "SELECT job_type, round(EXTRACT(EPOCH FROM max(completed_at))) FROM background_jobs WHERE status='succeeded' GROUP BY job_type" | tr '|' ' ')

tmp=$(mktemp "$TEXTFILE_DIR/.plinth_background_jobs.XXXXXX")
{
  echo '# HELP plinth_background_jobs Durable jobs by status (-1 = probe could not read the database)'
  echo '# TYPE plinth_background_jobs gauge'
  if [[ -z "$statuses" ]] && [[ -z "$recent_dead" ]]; then
    # Distinguish "cannot read" from "nothing queued": both produce empty output
    # from the GROUP BY, but only the former also fails the scalar query.
    echo 'plinth_background_jobs{status="unknown"} -1'
  else
    for s in pending retry running succeeded dead_letter; do
      n=$(awk -v want="$s" '$1==want {print $2}' <<<"$statuses")
      echo "plinth_background_jobs{status=\"$s\"} ${n:-0}"
    done
  fi

  echo '# HELP plinth_background_jobs_dead_letter_recent Jobs that dead-lettered in the last 24h'
  echo '# TYPE plinth_background_jobs_dead_letter_recent gauge'
  echo "plinth_background_jobs_dead_letter_recent ${recent_dead:--1}"

  echo '# HELP plinth_background_jobs_dead_letter_by_type Outstanding dead-lettered jobs per job_type'
  echo '# TYPE plinth_background_jobs_dead_letter_by_type gauge'
  while read -r t n; do
    [[ -n "${t:-}" ]] && echo "plinth_background_jobs_dead_letter_by_type{job_type=\"$t\"} $n"
  done <<<"$per_type_dead"

  echo '# HELP plinth_background_jobs_oldest_pending_seconds Age of the oldest unfinished job'
  echo '# TYPE plinth_background_jobs_oldest_pending_seconds gauge'
  echo "plinth_background_jobs_oldest_pending_seconds ${oldest_pending:--1}"

  # The one that catches a job which stopped running entirely. A failure count
  # stays at zero when nothing is even attempted.
  echo '# HELP plinth_background_job_last_success_timestamp_seconds Unix time of the last success per job_type'
  echo '# TYPE plinth_background_job_last_success_timestamp_seconds gauge'
  while read -r t ts; do
    [[ -n "${t:-}" ]] && echo "plinth_background_job_last_success_timestamp_seconds{job_type=\"$t\"} $ts"
  done <<<"$last_success"

  echo '# HELP plinth_background_jobs_check_timestamp_seconds Unix time of the last probe run'
  echo '# TYPE plinth_background_jobs_check_timestamp_seconds gauge'
  echo "plinth_background_jobs_check_timestamp_seconds $(date +%s)"
} > "$tmp"

chmod 644 "$tmp"
mv "$tmp" "$OUT"
