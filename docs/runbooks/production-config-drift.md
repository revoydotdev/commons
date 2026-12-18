# Production configuration drift

Use this when a deploy check reports infrastructure drift, a unit is missing,
or nginx/Redis telemetry prerequisites do not match the repository contract.

First run the non-mutating survey from a reviewed checkout:

```bash
scripts/infra/manage-production-config.sh --check
```

It checks the managed nginx site, systemd units/timers, logrotate, NocoDB Redis
requirements, expected firewall ingress, secret-file presence/mode, and the
nginx request/upstream timing log format. It does not display secret values.

Do not use the generic installer for a secret environment file, a NocoDB image
rollback, a database migration, or an emergency firewall block. Review the
reported delta and the relevant service runbook first. For a normal reviewed
configuration correction:

```bash
scripts/infra/manage-production-config.sh --apply
```

The command makes a backup in `/var/backups/commons-config/<timestamp>/`. If the
syntax/reload gate fails, it automatically restores the changed files. To undo
a successful application deliberately:

```bash
scripts/infra/manage-production-config.sh --rollback /var/backups/commons-config/<timestamp>
```

For the NocoDB SSO bridge JavaScript itself, use `./deploy.sh
--nocodb-sso-only`; configuration parity only manages its systemd unit.
