# @commons/nocodb-sso-bridge

Zero-prompt SSO bridge for NocoDB OSS, designed to sit behind nginx
forward-auth (for example Authelia). It turns forward-auth identity headers
into a NocoDB session, provisions missing users just in time, and binds the
resulting cookie to the current identity.

License: AGPL-3.0-or-later. Copyright SL Revoy / Commons contributors.

## Flow

1. nginx authenticates the browser and forwards `Remote-Email`,
   `Remote-User`, and `Remote-Groups` to the bridge.
2. The bridge computes a deterministic NocoDB password from the canonical
   email and `NOCODB_SSO_SHARED_SECRET`, then calls
   `POST /api/v1/auth/user/signin`.
3. If sign-in fails, the bridge invites the user (when
   `NOCODB_BASE_ID` and `NOCODB_API_TOKEN` are set), injects a short-lived
   reset token into `nc_users_v2`, sets the deterministic password, and retries.
4. The NocoDB token and a binding tag are returned as `nc_xc_auth` and
   `commons_nc_sub` cookies. A small HTML page seeds the SPA's localStorage
   state and redirects to the requested workspace/base path.
5. `GET /verify` lets nginx re-check on every request that the cookie still
   belongs to the currently authenticated identity. `GET /healthz` reports
   liveness.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `5050` | Listen port. |
| `HOST` | `127.0.0.1` | Listen address. |
| `NOCODB_URL` | `http://127.0.0.1:8080` | NocoDB base URL. |
| `NOCODB_HOME_PATH` | `/<workspace>/<base>` | Canonical workspace-rooted landing path. |
| `NOCODB_WORKSPACE_ID` | — | NocoDB workspace id used for role sync. |
| `NOCODB_BASE_ID` | — | NocoDB base id used by the invite API. |
| `NOCODB_API_TOKEN` | — | Admin token used for invites. |
| `NOCODB_DATABASE_URL` | — (required) | PostgreSQL connection string for NocoDB's database. |
| `NOCODB_SSO_SHARED_SECRET` | — (required) | HMAC secret for derived passwords, audit ids, and binding tags. |
| `ORG_DOMAIN` | `example.org` | Organisation domain used to derive defaults. |
| `COOKIE_DOMAIN` | `.<ORG_DOMAIN>` | Domain attribute for bridge cookies. |
| `COOKIE_SECURE` | `true` | Set `Secure` on cookies. |
| `PORTAL_URL` | `https://portal.<ORG_DOMAIN>` | Member portal origin. |
| `DEFAULT_NEXT` | `/nocodb/` | Default landing path when `?next=` is absent. |
| `AUTHELIA_AUTHZ_URL` | `http://127.0.0.1:9091/api/authz/auth-request` | Forward-auth authorization endpoint. |
| `NOCODB_AUTHZ_ORIGINAL_URL` | `<PORTAL_URL>/api/nocodb-sso` | Original URL checked by `/verify`. |
| `ADMIN_GROUP` | `admins` | Group name shown in the access-denied message. |
| `CAPABILITY_PREFIX` | `cap-` | Prefix for capability group names (`<prefix>nocodb-viewer`, `-creator`, `-super`). |

## Tests

```sh
node --test server.test.mjs
```

The test file covers configuration parsing, validation, email canonicalization,
and redirect sanitization. Importing the module loads no database driver until
the first request; `pg` is imported lazily.

## nginx sketch

```nginx
location = /_nocodb_bind {
  internal;
  proxy_pass http://127.0.0.1:5050/verify;
  proxy_pass_request_body off;
  proxy_set_header Content-Length "";
  proxy_set_header Cookie $http_cookie;
  proxy_set_header X-Real-IP $remote_addr;
}

location /api/nocodb-sso {
  auth_request /_nocodb_bind;
  proxy_pass http://127.0.0.1:5050;
  proxy_set_header Remote-Email $upstream_http_remote_email;
  proxy_set_header Remote-User $upstream_http_remote_user;
  proxy_set_header Remote-Groups $upstream_http_remote_groups;
}
```
