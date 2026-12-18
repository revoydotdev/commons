# @commons/forum-sso-bridge

Zero-prompt SSO bridge for Lemmy, designed to sit behind nginx forward-auth
(for example Authelia). Lemmy 0.19.x has no OIDC/SSO support, so this bridge
drives Lemmy's ordinary login/register API with a deterministic password
derived from the member's directory UID.

License: AGPL-3.0-or-later. Copyright SL Revoy / Commons contributors.

When Lemmy ships first-class OIDC support, register it as an Authelia OIDC
client and remove this service.

## Flow

1. nginx authenticates the browser and forwards `Remote-Email`,
   `Remote-User`, and `Remote-Groups` to the bridge.
2. The bridge checks the required capability group (default `<capability
   prefix>forum`) and canonicalizes the email.
3. It logs the member in by UID-derived username using the deterministic
   password; on first visit it registers the account, walking up to five
   username suffixes on collision.
4. It returns host-only session cookies `jwt` (read by Lemmy's SSR UI) and
   `commons_forum_sub` (binding tag), then redirects to a same-origin `?next=`
   path.
5. `GET /verify` lets nginx confirm on each request that the `jwt` cookie
   belongs to the currently authenticated identity. `GET /healthz` reports
   liveness.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `5051` | Listen port. |
| `HOST` | `127.0.0.1` | Listen address. |
| `LEMMY_URL` | `http://127.0.0.1:8536` | Lemmy backend base URL. |
| `LEMMY_PUBLIC_ORIGIN` | `https://forum.<ORG_DOMAIN>` | Public forum origin used in redirects and authz headers. |
| `LEMMY_SSO_SHARED_SECRET` | — (required) | HMAC secret for derived passwords and binding tags. |
| `LEMMY_REQUIRED_CAP` | `<CAPABILITY_PREFIX>forum` | Capability group required for access. |
| `PORTAL_URL` | `https://portal.<ORG_DOMAIN>` | Member portal origin. |
| `PORTAL_BOUNCE_URL` | `<PORTAL_URL>/login` | Redirect target for requests missing identity headers. |
| `AUTHELIA_AUTHZ_URL` | `http://127.0.0.1:9091/api/authz/auth-request` | Forward-auth authorization endpoint. |
| `ORG_DOMAIN` | `example.org` | Organisation domain used to derive defaults. |
| `ADMIN_GROUP` | `admins` | Administrator group name for documentation/messages. |
| `CAPABILITY_PREFIX` | `cap-` | Prefix for capability group names. |

Zero runtime dependencies beyond Node's built-ins (`node:http`,
`node:crypto`, global `fetch`).

## nginx sketch

```nginx
location = /_forum_bind {
  internal;
  proxy_pass http://127.0.0.1:5051/verify;
  proxy_pass_request_body off;
  proxy_set_header Content-Length "";
  proxy_set_header Cookie $http_cookie;
  proxy_set_header X-Original-URL $request_uri;
  proxy_set_header X-Original-Method $request_method;
  proxy_set_header X-Real-IP $remote_addr;
}

location = /forum-sso {
  proxy_pass http://127.0.0.1:5051;
  proxy_set_header Remote-Email $upstream_http_remote_email;
  proxy_set_header Remote-User $upstream_http_remote_user;
  proxy_set_header Remote-Groups $upstream_http_remote_groups;
}
```
