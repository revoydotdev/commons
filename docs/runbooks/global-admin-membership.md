# Runbook: GlobalAdminMembershipStale

**What it guarantees:** everyone in `proj-admin` (the configured global administrators) is in every
project's `proj-<slug>` and `tier-active-<slug>`, so they show as active members of every group (roster, "Active members"
contact book, active-member notifications). Their admin powers come from `proj-admin`, which outranks chair everywhere;
this does **not** make them chair (`chair-<slug>` is untouched).

**Code:** `server/services/globalAdminMembership.service.ts`.
- At creation: Operations `create_group` step `add-global-admins` (silos only).
- Hourly at :35 and one minute after boot: `runScheduledGlobalAdminMembership()` in `commons-api`.
- Only adds, never removes. Taking someone out of `proj-admin` stops new additions; their existing project memberships stay
  until removed by hand. A silo/tier edit that drops a global admin from a project is undone within the hour.
- Skips `proj-admin`/`proj-superadmin`. Creates a missing `tier-active-<slug>`. Refuses to act if `proj-admin` reads empty.

**Metrics:** `global_admin_membership_last_success_timestamp_seconds` (a run with no failures),
`global_admin_membership_added_total`.

## Triage

```bash
${COMMONS_HOST} "sudo journalctl -u commons-api --since -4h --no-pager | grep global-admin-membership | tail -20"
```

- `some additions failed`: the log lists `uid -> group: error`. Usually lldap is down or a group was renamed mid-run.
- `proj-admin has no members; refusing`: the lldap directory read came back wrong. Check lldap before anything else.
- Nothing logged at all: the process is not scheduling it. Check `commons-api` started (`Global-admin project membership
  reconcile scheduled`).

## Run it by hand (dry run first)

```bash
${COMMONS_HOST} "cd /var/www/${ORG_DOMAIN}/server && sudo -u http env NODE_ENV=production node --input-type=module -e \"
await import('./config/environment.js');
const m = await import('./services/globalAdminMembership.service.js');
const r = await m.reconcileGlobalAdminMembership(await m.defaultDeps(), { apply: process.argv[1] === 'apply' });
console.log(JSON.stringify({ admins: r.admins, projects: r.slugs.length, create: r.createGroups, add: r.add.length, failures: r.failures }));
process.exit(0);\" dry"
```

Replace `dry` with `apply` to write. Nextcloud picks the change up after the LDAP cache flush the service does; a brand-new
group's Collective also needs `occ circles:sync --groups` (see the ProjectHub operations notes).
