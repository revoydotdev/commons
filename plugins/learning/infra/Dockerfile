# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
#
# Moodle 5.3 LTS on PHP 8.3 + Apache. Every source is pinned by tag AND by commit; the build
# fails if a tag has moved. Update a pin deliberately (see ../README.md "Upgrade notes").
FROM php:8.3-apache-bookworm

ARG MOODLE_REF=v5.3.0
ARG MOODLE_SHA=42622298fe06f9626d988d60b2bf589bd8f850e8
ARG STUDENTQUIZ_REF=v5.5.0
ARG STUDENTQUIZ_SHA=00fee57d3c5f71ac55d089efb89359a62c72d567
ARG CUSTOMCERT_REF=v5.3.4
ARG CUSTOMCERT_SHA=e5542659ad9c78e2b3e6d38f5e443aeb8781f8d9
# The Moove theme has no release tag matching Moodle 5.3, so it is pinned to a commit on main.
ARG MOOVE_SHA=b2c44a8eb64532dbe3fa0f0d574fffcbc88e4293

RUN apt-get update && apt-get install -y --no-install-recommends \
      git libcurl4-openssl-dev libfreetype6-dev libicu-dev libjpeg62-turbo-dev \
      libldap2-dev libonig-dev libpng-dev libpq-dev libxml2-dev libzip-dev unzip \
    && docker-php-ext-configure gd --with-freetype --with-jpeg \
    && docker-php-ext-configure ldap --with-libdir="lib/$(dpkg-architecture -qDEB_HOST_MULTIARCH)" \
    && docker-php-ext-install -j"$(nproc)" curl gd intl ldap mbstring opcache pgsql pdo_pgsql soap zip \
    && a2enmod rewrite headers \
    && rm -rf /var/lib/apt/lists/*

# clone_pinned <url> <ref-or-empty> <sha> <dest>
RUN set -eu; \
    clone_pinned() { \
      git clone --quiet "$1" "$4"; \
      if [ -n "$2" ]; then git -C "$4" checkout --quiet "$2"; else git -C "$4" checkout --quiet "$3"; fi; \
      test "$(git -C "$4" rev-parse HEAD)" = "$3" || { echo "pin mismatch for $1 ($2)" >&2; exit 1; }; \
      rm -rf "$4/.git"; \
    }; \
    clone_pinned https://github.com/moodle/moodle.git "${MOODLE_REF}" "${MOODLE_SHA}" /var/www/html; \
    clone_pinned https://github.com/studentquiz/moodle-mod_studentquiz.git "${STUDENTQUIZ_REF}" "${STUDENTQUIZ_SHA}" /var/www/html/public/mod/studentquiz; \
    clone_pinned https://github.com/mdjnelson/moodle-mod_customcert.git "${CUSTOMCERT_REF}" "${CUSTOMCERT_SHA}" /var/www/html/public/mod/customcert; \
    clone_pinned https://github.com/willianmano/moodle-theme_moove.git "" "${MOOVE_SHA}" /var/www/html/public/theme/moove; \
    chown -R www-data:www-data /var/www/html

COPY --chown=www-data:www-data theme/commons /var/www/html/public/theme/commons
COPY --chown=www-data:www-data cli /var/www/html/commons-cli
COPY --chown=www-data:www-data seed /var/www/html/commons-seed

COPY apache-moodle.conf /etc/apache2/sites-available/000-default.conf
COPY php.ini /usr/local/etc/php/conf.d/zz-moodle.ini
COPY docker-entrypoint.sh /usr/local/bin/moodle-entrypoint
RUN chmod 0755 /usr/local/bin/moodle-entrypoint \
    && mkdir -p /var/www/moodledata /var/www/moodle-config \
    && chown www-data:www-data /var/www/moodledata /var/www/moodle-config

VOLUME ["/var/www/moodledata", "/var/www/moodle-config"]
EXPOSE 80
ENTRYPOINT ["moodle-entrypoint"]
CMD ["apache2-foreground"]
