# lldap deployment profile

lldap is the identity directory for Commons: users live under
`ou=people,${LLDAP_BASE_DN}` and capability/membership groups under
`ou=groups,${LLDAP_BASE_DN}`. Authelia and the SSO bridges read it over
loopback.

License: AGPL-3.0-or-later, copyright SL Revoy / Commons contributors.

## Files

| File | Target |
|---|---|
| `lldap_config.toml.tmpl` | `/etc/lldap/lldap_config.toml` (0640 root:root) |

## Notes

- Bind LDAP (`127.0.0.1:3890`) and the web UI (`127.0.0.1:17170`) to loopback
  only; publish the web UI through the auth-gated nginx vhost.
- The JWT signing secret and database URL are deployment secrets. Render them
  at deploy time and keep the rendered file root-owned.
- Groups carry capabilities (`cap-lemmy`, `cap-nextcloud`, and other
  application capabilities). The member base group is granted the default
  capability set at provisioning; capabilities remain revocable per member.
- Identity for downstream applications is the lldap uid, not the email address.
- Keep the lldap database on the host PostgreSQL cluster so it is covered by
  the existing backups.
