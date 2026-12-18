# Grafana dashboards and provisioning

Scrubbed, parameterized Grafana assets for Commons monitoring.

## Contents

| Path | Purpose |
| --- | --- |
| `provisioning/datasources/prometheus.yaml` | Prometheus datasource using `${PROMETHEUS_URL}`. |
| `provisioning/dashboards/dashboards.yaml` | File provider for the `Commons` folder. |
| `provisioning/dashboards/definitions/commons-host.json` | Host CPU, memory, disk, load and network panels from `node_exporter`. |
| `provisioning/dashboards/definitions/commons-platform.json` | Commons API metrics: `commons_health_status`, `commons_durable_jobs_*`, `commons_plugin_drift_*`. |

## Install

```sh
install -d /etc/grafana/provisioning/datasources /etc/grafana/provisioning/dashboards
install -d /var/lib/grafana/conf/provisioning/dashboards/definitions
install -m 0644 deploy/monitoring/grafana/provisioning/datasources/prometheus.yaml \
  /etc/grafana/provisioning/datasources/prometheus.yaml
install -m 0644 deploy/monitoring/grafana/provisioning/dashboards/dashboards.yaml \
  /etc/grafana/provisioning/dashboards/commons.yaml
install -m 0644 deploy/monitoring/grafana/provisioning/dashboards/definitions/*.json \
  /var/lib/grafana/conf/provisioning/dashboards/definitions/
```

Set `PROMETHEUS_URL` in the Grafana service environment, for example
`PROMETHEUS_URL=http://127.0.0.1:9099`, then restart Grafana. The dashboards
reference the default Prometheus datasource and use the `commons_*` and
`node_*` metric families exposed by the Commons API and node exporter.

License: AGPL-3.0-or-later, copyright SL Revoy / Commons contributors.
