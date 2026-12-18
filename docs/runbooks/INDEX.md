# Commons operator runbook library

One runbook per Prometheus alert rule or operational failure mode. Keep them
short: symptoms, first-look commands, likely root causes, and a rollback. See
also [`../RUNBOOKS.md`](../RUNBOOKS.md) for the four incidents bundled with the
reference alert rules in `deploy/monitoring/alerts.yml`.

## Conventions

- `${COMMONS_HOST}` — the Commons deployment host. Shell snippets written as
  `${COMMONS_HOST} "<command>"` mean "run `<command>` on the deployment host
  through the host's remote-exec wrapper".
- `${ORG_DOMAIN}` — the organization's primary domain.
- `${ENCODER_HOST}` — optional external host for media encoding, TURN, and
  screening workloads.
- `operator`, `admin@example.org`, and `member@example.org` are neutral
  placeholders. `<angle-brackets>` mark values to fill in for the deployment.
- Never paste secrets, tokens, cookies, or member data into tickets, chat, or
  logs; use redacted identifiers exposed by the operator endpoints.

License: AGPL-3.0-or-later, copyright SL Revoy / Commons contributors.

## Platform and portal alerts

- [PortalDown](./portal-down.md)
- [MemberCardsProbeFailing](./member-cards-probe-failing.md)
- [NocoDBIntegrationRedirect](./nocodb-integration-redirect.md)
- [NocoDBHighErrorRate](./nocodb-high-error-rate.md)
- [NocoDBRecordWriteRejected](./nocodb-record-write-rejected.md)
- [NocoDBLatencyHigh](./nocodb-latency-high.md)
- [NocoDBSigninLoop](./nocodb-signin-loop.md)
- [Http5xxHigh](./http-5xx-high.md)
- [NginxEdge5xxHigh / NginxEdge4xxFlood / NginxEdgeMetricsStale](./nginx-edge-errors.md)
- [SyntheticProbeStale](./synthetic-probe-stale.md)
- [SyntheticProbeFlowFailing](./synthetic-probe-flow-failing.md)
- [MembershipSubmissionsBacklogAging](./membership-submissions-backlog.md)
- [NocoDBDashboardAssetsBroken / NocoDBAssetCheckStale](./nocodb-dashboard-assets-broken.md)
- [CollectiveGroupParityBroken / CollectiveParityCheckStale](./collective-parity.md)
- [CommonsSovereigntyHostedShareHigh / CommonsSovereigntyReportUnknown / CommonsSovereigntyMetricsAbsent](./sovereignty-report.md)

## Infrastructure alerts

- [Production configuration drift](./production-config-drift.md)
- [TargetDown](./target-down.md)
- [AlertmanagerDown](./alertmanager-down.md)
- [Watchdog](./watchdog.md)
- [DiskSpaceLow](./disk-space-low.md)
- [PostgresDown](./postgres-down.md)
- [PostgresConnectionsHigh](./postgres-connections-high.md)
- [NginxConnectionsDropped](./nginx-connections-dropped.md)
- [CertExpiring](./cert-expiring.md)
- [CertExpiringSoon](./cert-expiring-soon.md)
- [BlackboxProbeFailing](./blackbox-probe-failing.md)
- [NextcloudNeedsDbUpgrade / NextcloudUpgradeAutomationFailed / NextcloudUpgradeGuardStale](./nextcloud-needs-db-upgrade.md)
- [NextcloudReleaseBehind / NextcloudMajorReleaseAvailable / NextcloudReleaseProbeFailing / NextcloudReleaseUnknown](./nextcloud-release.md)
- [SystemdUnitFailed / SystemdUnitProbeBroken / SystemdUnitProbeStale](./systemd-unit-failed.md)
- [PostgresBackupStale / PostgresBackupPartial / OffsiteBackupStale](./backup-stale.md)
- [BackgroundJobDeadLettered / BackgroundJobDeadLetterBacklog / BackgroundJobsStuck / BackgroundJobsProbeBlind](./background-job-dead-letter.md)

## Signup, notifications, and mail

- [SignupStepFailingCritical / SignupStepFailing / LdapProvisioningBacklog / MetricsDbProbeFailing / EmailSendFailures / MemberSyncFailures](./signup-and-email-silent-failures.md)
- [MemberDigestSchedulerStale / MemberDigestNoRecentSuccess / MemberDigestNeverSucceeded / MemberDigestDeadLettered, plus Message Board email and reply by email](./project-notifications.md)
- [MailgunInboundRouteBroken](./mailgun-inbound-route-broken.md)
- [StalwartQueueStuck / StalwartDeliveryFailures / StalwartQueueProbeFailing](./stalwart-queue-stuck.md)
- [ListservReconcileStale](./listserv-reconcile.md)
- [email-relay-fix — reply+UUID inbound routing](./email-relay-fix/README.md)

## Membership, directory, and access

- [GlobalAdminMembershipStale](./global-admin-membership.md)
- [ForumAnonymousGateBroken / ForumSSOBridgeDown](./forum-anonymous-gate-broken.md)
- [Nextcloud create-project spool runner](./nextcloud-create-project-spool.md)

## Non-alert operational runbooks

- [Status page and remediation agent](./status-agent.md) — read when
  `/admin/status` itself looks wrong or the unattended agent misbehaves.
  Contains the kill switch.
- [ProjectHub Nextcloud selector smoke test](./projecthub-nc-selector-smoke.md)
  — run before and after a Nextcloud major upgrade to prove the Nextcloud DOM
  selectors ProjectHub depends on still exist.
- [Host patch upgrade checklist](./patch-upgrade-checklist.md) — read before
  any `pacman -Syu` on `${COMMONS_HOST}`.
- [Talk call quality triage](./talk-call-quality.md)
- [Talk film screenings ("Screen a film")](./talk-screening.md)
- [Forum export](./forum-export.md)
- [Forum UI patch rebase](./forum-ui-patch-rebase.md)
