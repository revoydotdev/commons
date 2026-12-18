# Nextcloud theming

Placeholder theming helper for the Commons cloud stack. It applies a name,
slogan, URL, palette and optional operator-supplied logo/background/favicon
through `occ theming:config`.

License: AGPL-3.0-or-later, copyright SL Revoy / Commons contributors.

## No bundled logos

This directory intentionally contains no organization logos or brand assets.
Supply placeholder or deployment-owned files with the environment variables
below; keep binary assets out of the repository.

## Placeholder defaults

| Variable | Default | Meaning |
|---|---|---|
| `ORG_DOMAIN` | `example.org` | Base domain, used for the public URL |
| `ORG_NAME` | `Example Org` | Display name / slogan base |
| `NEXTCLOUD_URL` | `https://${ORG_DOMAIN}/cloud` | Public Nextcloud URL |
| `PRIMARY_COLOR` | `#4f46e5` | Placeholder accent color |
| `BACKGROUND_COLOR` | `#ffffff` | Placeholder background color |
| `THEME_NAME` | `${ORG_NAME}` | Theming display name |
| `SLOGAN` | `${ORG_NAME} Cloud` | Header slogan |
| `LOGO_FILE` | unset | Optional logo file supplied at deploy time |
| `BACKGROUND_FILE` | unset | Optional login background image |
| `FAVICON_FILE` | unset | Optional favicon |

`OCC_PATH` defaults to `/var/www/nextcloud/occ` and `NEXTCLOUD_OS_USER`
defaults to `nextcloud`; override them when the PHP-FPM/Nextcloud layout
differs.

## Usage

```bash
# Placeholder palette, no logo assets:
./apply-theming.sh

# Deployment palette and operator-supplied placeholder logo:
PRIMARY_COLOR="#4f46e5" BACKGROUND_COLOR="#ffffff" \
LOGO_FILE=/path/to/placeholder-logo.svg \
./apply-theming.sh
```

## Verification

- Reload the cloud page in a fresh browser session (theming is cached).
- Confirm the login page shows the configured name/slogan and the placeholder
  palette; check that `occ theming:config` reports no errors.
- The script only changes Nextcloud theming state; it does not touch mail,
  identities, or application data.
