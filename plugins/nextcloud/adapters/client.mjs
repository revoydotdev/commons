// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Small Nextcloud HTTP client shared by the files, projects, calendar and chat
 * adapters. Basic auth with a service account's app password. `fetch` is
 * injected (defaults to globalThis.fetch). Errors are mapped into the calling
 * interface's error class by `makeError(code, message)`.
 *
 * Nothing here logs or returns the credentials; upstream bodies are truncated
 * and never include request headers.
 */

export function createNcClient({ baseUrl, user, password, fetch: f, makeError }) {
  const base = String(baseUrl ?? '').replace(/\/+$/, '');
  const doFetch = f ?? globalThis.fetch;
  if (!base || !user || !password) throw new TypeError('Nextcloud adapter needs baseUrl, user and password');
  if (typeof doFetch !== 'function') throw new TypeError('no fetch available; inject config.fetch');
  const auth = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;

  function mapStatus(status, detail, what) {
    if (status === 404) return makeError('not_found', `Nextcloud: ${what} not found`, { status });
    if (status === 405 || status === 409 || status === 412) return makeError('conflict', `Nextcloud: ${what} conflicts with existing state`, { status });
    if (status === 400 || status === 422) return makeError('validation', `Nextcloud rejected ${what}: ${detail}`);
    if (status === 401 || status === 403) return makeError('upstream', `Nextcloud refused the service account (${status}) for ${what}`);
    return makeError('upstream', `Nextcloud ${status} for ${what}`);
  }

  async function raw(method, path, { headers = {}, body, query } = {}) {
    const qs = query ? `?${new URLSearchParams(query)}` : '';
    let res;
    try {
      res = await doFetch(`${base}${path}${qs}`, { method, headers: { authorization: auth, ...headers }, body });
    } catch (e) {
      throw makeError('upstream', `Nextcloud unreachable: ${e?.message ?? e}`);
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    return { status: res.status, ok: res.ok, headers: res.headers, bytes: buf, text: () => new TextDecoder().decode(buf) };
  }

  /** WebDAV-style request; non-2xx throws a mapped error. */
  async function dav(method, path, opts = {}, what = path) {
    const res = await raw(method, path, opts);
    if (!res.ok) throw mapStatus(res.status, res.text().slice(0, 160), what);
    return res;
  }

  /** OCS or app REST call returning parsed JSON. `ocs` unwraps ocs.data. */
  async function json(method, path, { body, query, ocs = false, form = false } = {}, what = path) {
    const headers = { accept: 'application/json', 'OCS-APIRequest': 'true' };
    let payload;
    if (body !== undefined) {
      headers['content-type'] = form ? 'application/x-www-form-urlencoded' : 'application/json';
      payload = form ? new URLSearchParams(body).toString() : JSON.stringify(body);
    }
    const res = await raw(method, path, { headers, body: payload, query: { ...(ocs ? { format: 'json' } : {}), ...(query ?? {}) } });
    const text = res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      /* non-JSON */
    }
    if (!res.ok) {
      const detail = parsed?.ocs?.meta?.message ?? parsed?.message ?? text.slice(0, 160);
      throw mapStatus(res.status, detail, what);
    }
    return ocs ? parsed?.ocs?.data : parsed;
  }

  return { base, raw, dav, json, user };
}

export function encodePath(path) {
  return path.split('/').map(encodeURIComponent).join('/');
}

/** Tiny tolerant XML helpers for WebDAV multistatus bodies. */
export function xmlBlocks(xml, tag) {
  const re = new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, 'g');
  return [...xml.matchAll(re)].map((m) => m[1]);
}
export function xmlText(xml, tag) {
  const b = xmlBlocks(xml, tag)[0];
  return b === undefined ? null : b.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}
export function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
