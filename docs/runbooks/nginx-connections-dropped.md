# Runbook: NginxConnectionsDropped

## Symptom
`rate(nginx_connections_accepted) > rate(nginx_connections_handled)` for ≥ 5m — nginx accepted more connections than it handled (worker/fd/resource saturation). NOTE: stub_status can't expose per-status 5xx; this is the saturation signal it CAN give.

## First look
```
${COMMONS_HOST} "curl -s http://127.0.0.1:8088/stub_status"
${COMMONS_HOST} "sudo systemctl status nginx --no-pager | head"
${COMMONS_HOST} "sudo nginx -T 2>/dev/null | grep -E 'worker_connections|worker_processes|worker_rlimit_nofile'"
${COMMONS_HOST} "ulimit -n; cat /proc/\$(pgrep -o nginx)/limits 2>/dev/null | grep 'open files'"
```

## Common causes
1. **worker_connections / fd limit too low** for current load — raise `worker_connections` and `worker_rlimit_nofile`.
2. **Upstream slowness** holding connections open (backend latency); correlate with Http5xxHigh.

## Fix
Raise limits and `sudo nginx -t && sudo systemctl reload nginx`, or relieve upstream pressure. Alert clears when accepted==handled.
