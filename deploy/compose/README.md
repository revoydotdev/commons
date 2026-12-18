# Commons reference demo stack

A local reference deployment of Commons's supporting services:

| Service | Image | Purpose | Host port (loopback only) |
|---|---|---|---|
| `postgres` | `postgres:16-alpine` | Database for Nextcloud and NocoDB | none |
| `lldap` | `lldap/lldap:stable` | Lightweight LDAP directory for org users and groups | 3890, 17170 |
| `authelia` | `authelia/authelia:4.38` | SSO portal in front of Nextcloud | 9091 |
| `nextcloud` | `nextcloud:34-apache` | Nextcloud with ProjectHub mounted from `nextcloud/projecthub` | 8080 |
| `nocodb` | `nocodb/nocodb:2026.10.2` | No-code database UI for project data | 8081 |

Everything binds to `127.0.0.1`. This stack is a development and reference
scaffold, not a production hardening guide.

## Prerequisites

- Docker Engine with the Compose v2 plugin.
- The ProjectHub app present at `nextcloud/projecthub` in this repository.
- A filled-in `.env` (see below).
- An Authelia configuration at `deploy/compose/authelia/configuration.yml`
  (create the directory and file yourself; it is intentionally not committed).

## Quick start

```sh
cp examples/demo-org/.env.example deploy/compose/.env
# Edit deploy/compose/.env and replace every CHANGE_ME value.
mkdir -p deploy/compose/authelia
$EDITOR deploy/compose/authelia/configuration.yml
docker compose -f deploy/compose/docker-compose.yml up -d
```

Use `--env-file` instead of copying if you prefer to keep the environment file
elsewhere:

```sh
docker compose --env-file examples/demo-org/.env -f deploy/compose/docker-compose.yml up -d
```

The organization reference configuration lives in
`examples/demo-org/org.config.example.json` (slug `civicnet`, domain
`example.org`). Point ProjectHub at a runtime copy of this file after adapting
the domain, admin group, member group and super-admin address.

## Authelia configuration

Authelia reads secrets from the `AUTHELIA_*` environment variables set in the
Compose file and the rest of its configuration from
`deploy/compose/authelia/configuration.yml`. A minimal starting point wired to
LLDAP:

```yaml
server:
  address: 'tcp://:9091'
theme: auto
authentication_backend:
  ldap:
    implementation: ldap
    address: ldap://lldap:3890
    base_dn: dc=example,dc=org
    user_base_dn: ou=people,dc=example,dc=org
    group_base_dn: ou=groups,dc=example,dc=org
    user_name_attribute: uid
    mail_attribute: mail
    display_name_attribute: displayName
    users_filter: '(&(objectClass=person)(|({username_attribute}={input})({mail_attribute}={input})))'
    groups_filter: '(&(objectClass=groupOfNames)(member={dn}))'
session:
  name: commons_session
  domain: example.org
  same_site: lax
  expiration: 1h
  inactivity: 5m
  cookies:
    - domain: example.org
      authelia_url: https://auth.example.org
      default_redirection_url: https://cloud.example.org
storage:
  local:
    path: /data/db.sqlite3
notifier:
  filesystem:
    filename: /data/notifications.txt
access_control:
  default_policy: deny
  rules:
    - domain: cloud.example.org
      policy: one_factor
```

For production use real TLS-terminated hostnames in place of `example.org`,
place Authelia behind HTTPS, and configure Nextcloud's LDAP and OIDC settings
from the admin UI using the internal service names `lldap` and `authelia`.

## Services and data

- **PostgreSQL** stores Nextcloud data; a one-shot `postgres-init` service
  creates the separate `nocodb` database on first boot.
- **LLDAP** stores `ou=people,dc=example,dc=org` and
  `ou=groups,dc=example,dc=org`. Create the `org-admins` and `org-members`
  groups to match `examples/demo-org/org.config.example.json`.
- **Nextcloud** mounts `../../nextcloud/projecthub` read-only at
  `/var/www/html/custom_apps/projecthub`. To try the Talk patches, build them
  with `nextcloud/talk-patches/build.sh` and follow its README separately.
- **NocoDB** uses the `nocodb` database through the internal `postgres` host.

Named volumes hold persistent state: `postgres-data`, `lldap-data`,
`authelia-data`, `nextcloud-data` and `nocodb-data`.

## Operations

```sh
docker compose -f deploy/compose/docker-compose.yml ps
docker compose -f deploy/compose/docker-compose.yml logs -f nextcloud
docker compose -f deploy/compose/docker-compose.yml down
docker compose -f deploy/compose/docker-compose.yml down -v   # also deletes data
```

## Security notes

- Replace every `CHANGE_ME` placeholder; never commit a populated `.env`.
- All published ports are bound to loopback. Use a reverse proxy with TLS to
  expose the stack beyond the local machine.
- Pin image digests or explicit tags before relying on the stack for anything
  durable; `stable` and `latest` move over time.

## License

AGPL-3.0-or-later, copyright SL Revoy / Commons contributors.
