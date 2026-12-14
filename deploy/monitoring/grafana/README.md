# Grafana dashboards and provisioning

Scrubbed, parameterized Grafana assets for Plinth monitoring.

## Contents

| Path | Purpose |
| --- | --- |
| `provisioning/datasources/prometheus.yaml` | Prometheus datasource using `${PROMETHEUS_URL}`. |
| `provisioning/dashboards/dashboards.yaml` | File provider for the `Plinth` folder. |
| `provisioning/dashboards/definitions/plinth-host.json` | Host CPU, memory, disk, load and network panels from `node_exporter`. |
| `provisioning/dashboards/definitions/plinth-platform.json` | Plinth API metrics: `plinth_health_status`, `plinth_durable_jobs_*`, `plinth_plugin_drift_*`. |

## Install

```sh
install -d /etc/grafana/provisioning/datasources /etc/grafana/provisioning/dashboards
install -d /var/lib/grafana/conf/provisioning/dashboards/definitions
install -m 0644 deploy/monitoring/grafana/provisioning/datasources/prometheus.yaml \
  /etc/grafana/provisioning/datasources/prometheus.yaml
install -m 0644 deploy/monitoring/grafana/provisioning/dashboards/dashboards.yaml \
  /etc/grafana/provisioning/dashboards/plinth.yaml
install -m 0644 deploy/monitoring/grafana/provisioning/dashboards/definitions/*.json \
  /var/lib/grafana/conf/provisioning/dashboards/definitions/
```

Set `PROMETHEUS_URL` in the Grafana service environment, for example
`PROMETHEUS_URL=http://127.0.0.1:9099`, then restart Grafana. The dashboards
reference the default Prometheus datasource and use the `plinth_*` and
`node_*` metric families exposed by the Plinth API and node exporter.

License: AGPL-3.0-or-later, copyright SL Revoy / Plinth contributors.
