# Exporters and probes

Neutral configuration guidance for the Prometheus exporters that complement
`deploy/monitoring/alerts.yml`: node, nginx, postgres, and blackbox. Bind every
exporter to loopback or a private management interface; never expose exporter
endpoints through the public Commons vhost.

The scrape snippets below are additions to merge into your deployed
`prometheus.yml` (the bundled `deploy/monitoring/prometheus.yml` scrapes the
Commons API directly). Replace `example.org` and `198.51.100.1` with your own
monitoring targets before use.

## Node exporter

Install `node_exporter` and expose it on `127.0.0.1:9100` (or the private
management address). The `commons-host` dashboard uses `node_cpu_seconds_total`,
`node_memory_MemAvailable_bytes`, `node_memory_MemTotal_bytes`,
`node_filesystem_avail_bytes`, `node_load1/5/15`, and
`node_network_{receive,transmit}_bytes_total`.

```yaml
scrape_configs:
  - job_name: node
    static_configs:
      - targets:
          - 198.51.100.1:9100
        labels:
          service: host
          component: node
```

Systemd hardening sketch for the exporter service:

```ini
[Service]
User=node_exporter
ExecStart=/usr/local/bin/node_exporter --web.listen-address=127.0.0.1:9100
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
```

## Nginx exporter

Enable `stub_status` on a loopback-only, access-restricted location in the
nginx server that fronts the portal:

```nginx
location = /nginx_status {
    access_log off;
    allow 127.0.0.1;
    deny all;
    stub_status;
}
```

Run `nginx-prometheus-exporter` against that endpoint on `127.0.0.1:9113`:

```sh
nginx-prometheus-exporter \
  --nginx.scrape-uri=http://127.0.0.1:80/nginx_status \
  --web.listen-address=127.0.0.1:9113
```

```yaml
  - job_name: nginx
    static_configs:
      - targets:
          - 198.51.100.1:9113
        labels:
          service: ingress
          component: nginx
```

The exporter exposes `nginx_up`, `nginx_connections_*`, and
`nginx_http_requests_total`; use `nginx_up` for ingress availability alerts.

## PostgreSQL exporter

Run `postgres_exporter` on `127.0.0.1:9187` as a dedicated read-only monitoring
role. Supply the DSN from a root-owned `0600` environment file rather than the
unit file or Prometheus config:

```dotenv
# /etc/commons/postgres-exporter.env (root:root, mode 0600)
DATA_SOURCE_NAME=postgresql://monitor:CHANGE_ME@127.0.0.1:5432/commons?sslmode=disable
```

```ini
[Service]
User=postgres_exporter
EnvironmentFile=/etc/commons/postgres-exporter.env
ExecStart=/usr/local/bin/postgres_exporter --web.listen-address=127.0.0.1:9187
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
```

```yaml
  - job_name: postgres
    static_configs:
      - targets:
          - 198.51.100.1:9187
        labels:
          service: database
          component: postgres
```

Useful series include `pg_up`, `pg_stat_database_numbackends`,
`pg_stat_database_xact_rollback`, and `pg_database_size_bytes`. Alert on
`pg_up == 0` and on disk-usage growth in your database volume.

## Blackbox exporter

Install `blackbox.yml` from this directory as
`/etc/blackbox_exporter/blackbox.yml` and run `blackbox_exporter` on
`127.0.0.1:9115`. Probes are defined by the `module` query parameter and a
`target` label on each configured URL, so this file stays free of deployment
hostnames:

```yaml
  - job_name: blackbox-http
    metrics_path: /probe
    params:
      module: [http_2xx_ssl]
    static_configs:
      - targets:
          - https://portal.example.org
          - https://auth.example.org
        labels:
          service: ingress
          component: blackbox
    relabel_configs:
      - source_labels: [__address__]
        target_label: __param_target
      - source_labels: [__param_target]
        target_label: instance
      - target_label: __address__
        replacement: 127.0.0.1:9115

  - job_name: blackbox-tcp
    metrics_path: /probe
    params:
      module: [tcp_connect]
    static_configs:
      - targets:
          - 198.51.100.1:25
          - 198.51.100.1:5432
    relabel_configs:
      - source_labels: [__address__]
        target_label: __param_target
      - source_labels: [__param_target]
        target_label: instance
      - target_label: __address__
        replacement: 127.0.0.1:9115
```

`probe_success` is `1` on success and `0` on failure; `probe_duration_seconds`
and `probe_http_status_code` add latency and HTTP diagnostics. The bundled
desktop alert watcher polls for `BlackboxProbeFailing`, so pair the blackbox
job with an alert rule such as:

```yaml
  - alert: BlackboxProbeFailing
    expr: probe_success == 0
    for: 2m
    labels:
      severity: critical
      component: blackbox
      service: ingress
    annotations:
      summary: "Probe failing for {{ $labels.instance }}"
      description: >-
        The blackbox probe for {{ $labels.instance }} has failed for two
        minutes. Check the target service, certificate expiry, and DNS or
        network reachability from the monitoring host.
```

## Verification

After editing exporter service files and Prometheus config:

```sh
promtool check config /etc/prometheus/prometheus.yml
systemctl restart prometheus
curl -fsS http://127.0.0.1:9115/-/healthy
curl -fsS http://127.0.0.1:9100/metrics >/dev/null
```

License: AGPL-3.0-or-later, copyright SL Revoy / Commons contributors.
