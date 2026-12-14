# Plinth Nextcloud silo runner

Provisions the Nextcloud side of a Plinth project silo without giving the
requesting application direct `occ` access. A job writes a request file into a
spool directory; a systemd path unit starts a one-shot service as the
`nextcloud` user; the runner validates the request, provisions the silo
idempotently, and verifies every resource before reporting success.

## Files

| File | Install target | Purpose |
| --- | --- | --- |
| `create-project.sh` | `/usr/local/lib/plinth-silo-runner/create-project.sh` | Validates arguments, provisions groups/Circle/Collective/Groupfolder/Talk room, then runs the verification phase. |
| `spool-runner.sh` | `/usr/local/lib/plinth-silo-runner/spool-runner.sh` | Drains `/var/spool/plinth-project-create/requests` and moves each request to `done/` or `failed/`. |
| `plinth-project-create.path` | `/etc/systemd/system/plinth-project-create.path` | Watches the request spool. |
| `plinth-project-create-runner.service` | `/etc/systemd/system/plinth-project-create-runner.service` | Runs `spool-runner.sh` as `nextcloud` with sandboxing. |

## Installation

Run as root on the Nextcloud host:

```bash
install -d -o root -g root -m 0755 /usr/local/lib/plinth-silo-runner
install -o root -g root -m 0755 create-project.sh /usr/local/lib/plinth-silo-runner/create-project.sh
install -o root -g root -m 0755 spool-runner.sh    /usr/local/lib/plinth-silo-runner/spool-runner.sh

install -d -o nextcloud -g nextcloud -m 0750 \
  /var/spool/plinth-project-create/{requests,processing,done,failed}

install -o root -g root -m 0644 plinth-project-create.path \
  /etc/systemd/system/plinth-project-create.path
install -o root -g root -m 0644 plinth-project-create-runner.service \
  /etc/systemd/system/plinth-project-create-runner.service

systemctl daemon-reload
systemctl enable --now plinth-project-create.path
```

The scripts are root-owned and read-only. The service runs as `nextcloud`; no
sudoers entry is required. Adjust `ReadWritePaths` in the service unit if your
Nextcloud data, config, or log directories live elsewhere (for example when
the PHP config is under `/etc/webapps/nextcloud/config`).

## Configuration

Defaults are org-agnostic and can be overridden in
`/etc/plinth/silo-runner.env` (loaded by the service unit, root-owned mode
0600) or in the environment when invoking manually.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PLINTH_NEXTCLOUD_ROOT` | `/var/www/nextcloud` | Nextcloud webroot containing `occ`. |
| `PLINTH_PHP_BIN` | `php` | PHP CLI binary used for `occ`. |
| `PLINTH_OCC_COMMAND` | `$PLINTH_PHP_BIN $PLINTH_NEXTCLOUD_ROOT/occ` | Full command prefix for `occ`. |
| `PLINTH_PROJECT_GROUP_PREFIX` | `proj-` | Prefix for project groups and `<prefix><slug>` Circle name. |
| `PLINTH_CAPABILITY_GROUP_PREFIX` | `cap-` | Prefix for accepted capability groups. |
| `PLINTH_ACTIVE_TIER_GROUP_PREFIX` | `tier-active-` | Prefix for the active-tier group (must equal `<prefix><slug>`). |
| `PLINTH_ADMIN_GROUP` | `org-admins` | Organisation admin group (allowed in requests, manage ACL). |
| `PLINTH_MEMBERS_GROUP` | `org-members` | Organisation members group (allowed in requests, edit ACL). |
| `PLINTH_PROJECT_ADMIN_GROUP` | `${PLINTH_PROJECT_GROUP_PREFIX}admin` | Global-admin group attached automatically; may not appear in a request's group list. |
| `PLINTH_COLLECTIVE_PREFIX` | empty | Optional prefix for the Collectives collective name. |
| `PLINTH_GROUPFOLDER_PREFIX` | empty | Optional prefix for the Groupfolder mount name. |
| `PLINTH_TALK_ROOM_SUFFIX` | ` – Chat` | Suffix appended to `NAME` for the Talk room title. |
| `PLINTH_GROUPFOLDER_ADMIN_PERMS` | `read,write,share,delete,manage` | Groupfolder permissions for admin groups. |
| `PLINTH_GROUPFOLDER_EDIT_PERMS` | `read,write,share,delete` | Groupfolder permissions for project/member groups. |
| `PLINTH_GROUPFOLDER_READ_PERMS` | `read` | Groupfolder permissions for capability/tier groups. |
| `PLINTH_REQUIRE_NEXTCLOUD_USER` | `0` (`1` in the service) | Refuse to run unless the current user is `nextcloud`. |
| `PLINTH_NEXTCLOUD_USER` | `nextcloud` | Expected account name for the identity check. |
| `PLINTH_SPOOL_ROOT` | `/var/spool/plinth-project-create` | Spool base directory for `spool-runner.sh`. |
| `PLINTH_CREATE_PROJECT_SCRIPT` | `create-project.sh` beside the runner | Inner provisioning script path. |
| `PLINTH_DRY_RUN` | `0` | Print planned `occ` commands without changing Nextcloud. |

## Request format

Place one file per project in
`/var/spool/plinth-project-create/requests`. Blank lines and `#` comments are
ignored. Either three positional lines or key/value lines are accepted:

```text
# Positional: NAME, SLUG, GROUP_LIST
Neighbourhood Seed Library
seed-library
proj-seed-library,cap-gardening,org-members
```

```text
name=Neighbourhood Seed Library
slug=seed-library
groups=proj-seed-library,cap-gardening,org-members
```

`spool-runner.sh` moves each request through `processing/` to `done/` (with a
matching `.log` file) or `failed/` (with the error log). Failed requests are not
retried automatically; inspect the log and resubmit after fixing the cause.

### Validation

- `SLUG`: lowercase kebab-case, 2–48 chars, not `admin` or `superadmin`.
- `NAME`: 1–80 chars from `[A-Za-z0-9 ._&'-]`.
- `GROUP_LIST`: 1–6 unique comma-separated groups. It must contain
  `<project-prefix><slug>`, may contain `<capability-prefix>...`, an active tier
  group equal to `<tier-prefix><slug>`, the organisation admin/members groups,
  and may not contain the project-admin group (attached automatically).

## What gets provisioned

For project `NAME` / `SLUG` (defaults shown):

1. **Groups** — every requested group plus the project-admin group.
2. **Circle** — `proj-<slug>` (from `PLINTH_PROJECT_GROUP_PREFIX`), with all
   groups added as members.
3. **Collective** — titled `NAME` (plus optional prefix), associated with the
   project Circle.
4. **Groupfolder** — mounted at `NAME` (plus optional prefix), with ACLs per
   `groupfolder_permissions_for` (admin groups manage, project/member groups
   edit, capability/tier groups read).
5. **Talk room** — group room titled `NAME – Chat` attached to the project
   group, with the remaining groups added as participant groups.

Every step is idempotent: existing resources are detected before creation and
the runner reconciles missing memberships/ACLs.

### Verification phase

After provisioning, `create-project.sh` re-queries Nextcloud and fails closed
(exit 1) unless all of the following are present:

- every expected group;
- the project Circle;
- the Collective bound to the Circle;
- the Groupfolder and an ACL entry for every expected group;
- the Talk room and every expected participant group.

Any structural or binding failure is reported before the request is moved to
`failed/`.

## Manual use

```bash
# Print planned commands without changing Nextcloud
PLINTH_DRY_RUN=1 ./create-project.sh "Neighbourhood Seed Library" seed-library \
  "proj-seed-library,cap-gardening,org-members"

# Real run as nextcloud
sudo -u nextcloud /usr/local/lib/plinth-silo-runner/create-project.sh \
  --name "Neighbourhood Seed Library" --slug seed-library \
  --groups "proj-seed-library,cap-gardening,org-members"
```

Exit codes: `0` success, `64` validation failure (nothing changed), `77`
identity refusal, `70` `occ` missing, `1` provisioning or verification failure.

## License

AGPL-3.0-or-later. Copyright SL Revoy / Plinth contributors.
