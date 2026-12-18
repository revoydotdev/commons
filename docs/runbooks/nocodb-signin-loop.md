# Runbook — a member is stranded on NocoDB's `/signin`

**Symptom as reported:** "I click Database and it just takes me to a NocoDB login
screen, and my portal password doesn't work." Often reported while travelling.

**Check the device clock first.** This has been the cause every time it has been
investigated, and it is the one cause that looks like everything else.

---

## Why the clock does it

NocoDB's `signedIn` getter (`nc-gui/composables/useGlobal/getters.ts`) decides
whether the user is logged in with:

```ts
jwtPayload.exp > state.timestamp.value / 1000
```

`state.timestamp` is `useTimestamp()` — the **browser's** `Date.now()`. There is no
tolerance and no server correction. `middleware/03.auth.global.ts` routes to
`/signin` whenever that is false.

The access token we mint is valid for **10h** (`NC_JWT_EXPIRES_IN` is unset, so
NocoDB's default applies). So if a device clock is more than ~10h fast, **every
token is born expired in that browser** — including each fresh one a retry
fetches. The server never disagrees: `/api/v1/auth/user/me` and
`/auth/token/refresh` both keep returning **200**, because the server evaluates
the same token against its own, correct clock.

That combination is the tell: **200s everywhere server-side, user stuck on the
login form.** No 401 appears anywhere.

## Confirm it in 30 seconds

The portal embeds the browser's own clock in every SSO handoff
(`/api/nocodb-sso?...&handoff=<Date.now()>`, `src/App.jsx`), and the bridge now
logs the measured difference:

```bash
${COMMONS_HOST} "sudo journalctl -u commons-nocodb-sso --since '7 days ago' --no-pager | grep clockSkewMs"
```

`clockSkewMs` is `client - server` in milliseconds. Sustained **positive** values
of hours mean a fast device clock. Ignore isolated negative values — a reloaded or
bookmarked URL carries a stale `handoff` and reads as negative.

To attribute a value to a person, match `subject` (an HMAC, not an email) across
their other bridge log lines, or read the raw IP from the nginx access log:

```bash
${COMMONS_HOST} "sudo zgrep -h '<their-ip>' /var/log/nginx/access.log* | grep nocodb-sso"
```

Ask them to open <https://time.is>, which names the offset directly.

## Fix

The user turns on automatic date & time (and automatic time zone) on their
device. Nothing to change server-side.

If the clock will not hold: some corporate VPNs block NTP (UDP 123), which leaves
a wrong clock uncorrected indefinitely. Have them disconnect the VPN, let the
clock sync, then reconnect.

The SSO handoff detects this itself — it decodes the token's own
`exp`, asks the same question NocoDB will ask, and shows a "This device's clock is
wrong" panel with the measured offset **instead of** redirecting into the dead
end. A user reporting that panel has already been diagnosed for you.

## If the clock is genuinely fine

Then it is something else. In rough order of likelihood:

1. **Storage blocked** — private window, Brave Shields, privacy extension. The
   handoff shows its own "Your browser is blocking the NocoDB sign-in" panel for
   this; it is a distinct screen from the clock one.
2. **Capability missing** — the bridge logs `blocked: "no-cap-nocodb-*"` and
   serves a 403 pointing at the permissions manager. Grant
   `cap-nocodb-viewer`/`-creator`/`-super`.
3. **Stale cookie path-shadowing** — a leftover `nc_xc_auth` at a deeper `Path`
   outranks the fresh one in nginx's `$cookie_nc_xc_auth`. The bridge pre-expires
   these across `/`, `/api`, `/nocodb`, `/dashboard` in both scopes; if you
   suspect it, have the user clear site data and retry.

## Do not

- **Do not blame the network.** The original recovery guard did, on a theory that
  was never supported by evidence; it cost three sessions. Bandwidth has never
  been the cause of this symptom here.
- **Do not raise `NC_JWT_EXPIRES_IN` to paper over a skewed clock.** It lengthens
  every session on a shared service and still strands anyone whose skew exceeds
  the new value.
- **Do not retry the handoff repeatedly.** `/auth/token/refresh` rotates
  single-use (compare-and-swap), so each retry burns a refresh token, and against
  a skewed clock the outcome is identical every time.
