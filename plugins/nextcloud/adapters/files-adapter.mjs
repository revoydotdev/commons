// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * files/v1 over Nextcloud: Groupfolders (OCS) for spaces, WebDAV for content,
 * files_sharing OCS for group shares.
 *
 *   const files = createNextcloudFiles({ baseUrl, user, password, fetch });
 *
 * `user` is a service account that is a member of every group whose folders
 * should be reachable (Groupfolders mount into that user's WebDAV root by
 * mount point). Space ids are Groupfolder ids.
 *
 * Declared gaps, refused rather than faked:
 *  - actorAttribution: every write is made by the service account, so
 *    Nextcloud's activity log names it, not the member. Passing `actor` is refused.
 *  - createParents: WebDAV PUT does not create parents; this adapter does not
 *    emulate it with a MKCOL walk, so the option is refused.
 *
 * Unverified against a live Nextcloud (tested against a fake that follows the
 * documented WebDAV and OCS shapes): PROPFIND property names on NC 33/34, and
 * the OCS share permission bitmasks (1 read, 15 read+write).
 */

import { FilesError, normalizePath, parentOf, toBytes, normalizeShare, sortEntries } from '../../files/interface.mjs';
import { createNcClient, encodePath, xmlBlocks, xmlText } from './client.mjs';

export const UNSUPPORTED = Object.freeze({
  actorAttribution: 'writes run as one service account; Nextcloud records that account, not the member',
  createParents: 'WebDAV PUT does not create parent folders and this adapter does not emulate it',
});

const PROPFIND_BODY =
  '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getlastmodified/><d:getcontentlength/><d:getcontenttype/><d:resourcetype/><d:getetag/></d:prop></d:propfind>';

export function createNextcloudFiles(config = {}) {
  const nc = createNcClient({ ...config, makeError: (c, m, d) => new FilesError(c, m, d) });
  const davRoot = `/remote.php/dav/files/${encodeURIComponent(nc.user)}`;

  async function folders() {
    const data = await nc.json('GET', '/ocs/v2.php/apps/groupfolders/folders', { ocs: true }, 'group folders');
    return Object.values(data ?? {}).map((f) => ({
      id: String(f.id),
      name: String(f.mount_point),
      groups: Object.keys(f.groups ?? {}),
      quota: Number(f.quota ?? -3),
      size: Number(f.size ?? 0),
    }));
  }
  async function space(spaceId) {
    const f = (await folders()).find((x) => x.id === String(spaceId));
    if (!f) throw new FilesError('not_found', `space ${spaceId} not found`);
    return f;
  }
  const toSpace = (f) => ({ id: f.id, name: f.name, groups: f.groups });
  const urlFor = (sp, path) => `${davRoot}/${encodeURIComponent(sp.name)}${path === '/' ? '' : encodePath(path)}`;

  function parseEntries(xml, sp) {
    const prefix = `${davRoot}/${encodeURIComponent(sp.name)}`;
    return xmlBlocks(xml, 'response').map((r) => {
      let href = (xmlText(r, 'href') ?? '').replace(/^https?:\/\/[^/]+/, '');
      if (!href.startsWith(prefix)) throw new FilesError('upstream', 'unexpected PROPFIND href outside the space');
      const rel = decodeURIComponent(href.slice(prefix.length)).replace(/\/+$/, '') || '/';
      const isDir = /<(?:[\w-]+:)?collection\b/.test(xmlBlocks(r, 'resourcetype')[0] ?? '');
      const modified = xmlText(r, 'getlastmodified');
      return {
        path: rel,
        name: rel === '/' ? sp.name : rel.slice(rel.lastIndexOf('/') + 1),
        type: isDir ? 'dir' : 'file',
        size: isDir ? 0 : Number(xmlText(r, 'getcontentlength') ?? 0),
        modifiedAt: modified ? new Date(modified).toISOString() : null,
        etag: (xmlText(r, 'getetag') ?? '').replace(/^"|"$/g, '') || null,
        mime: isDir ? null : xmlText(r, 'getcontenttype'),
      };
    });
  }

  async function propfind(sp, path, depth) {
    const res = await nc.dav('PROPFIND', urlFor(sp, path), { headers: { depth: String(depth), 'content-type': 'application/xml' }, body: PROPFIND_BODY }, path);
    return parseEntries(res.text(), sp);
  }

  const refuseOpts = (opts = {}) => {
    if (opts.actor !== undefined) throw new FilesError('unsupported', UNSUPPORTED.actorAttribution);
    if (opts.createParents) throw new FilesError('unsupported', UNSUPPORTED.createParents);
  };

  async function mapMissingParent(promise, path) {
    try {
      return await promise;
    } catch (e) {
      // WebDAV answers 409 when the parent is missing; for a path that does not
      // exist the interface says not_found, not conflict.
      if (e instanceof FilesError && e.code === 'conflict' && e.details?.status === 409) {
        throw new FilesError('not_found', `parent of ${path} does not exist`);
      }
      throw e;
    }
  }

  const service = {
    async capabilities() {
      return { share: true, actorAttribution: false, createParents: false, unsupported: { ...UNSUPPORTED } };
    },
    async listSpaces({ groups } = {}) {
      const all = await folders();
      const want = groups ? new Set(groups) : null;
      return all.filter((f) => !want || f.groups.some((g) => want.has(g))).map(toSpace);
    },
    async getSpace(spaceId) {
      return toSpace(await space(spaceId));
    },
    async list(spaceId, path) {
      const p = normalizePath(path);
      const sp = await space(spaceId);
      const all = await propfind(sp, p, 1);
      const self = all.find((e) => e.path === p);
      if (self && self.type !== 'dir') throw new FilesError('validation', `${p} is a file, not a folder`);
      return sortEntries(all.filter((e) => e.path !== p));
    },
    async stat(spaceId, path) {
      const p = normalizePath(path);
      const sp = await space(spaceId);
      const e = (await propfind(sp, p, 0)).find((x) => x.path === p);
      if (!e) throw new FilesError('not_found', `${p} not found`);
      return e;
    },
    async read(spaceId, path) {
      const p = normalizePath(path);
      const sp = await space(spaceId);
      const entry = await service.stat(spaceId, p);
      if (entry.type !== 'file') throw new FilesError('validation', `${p} is a folder`);
      const res = await nc.dav('GET', urlFor(sp, p), {}, p);
      return { entry, data: res.bytes };
    },
    async write(spaceId, path, data, opts = {}) {
      const p = normalizePath(path);
      if (p === '/') throw new FilesError('validation', 'cannot write to the space root');
      refuseOpts(opts);
      const bytes = toBytes(data);
      const sp = await space(spaceId);
      await mapMissingParent(nc.dav('PUT', urlFor(sp, p), { body: bytes, headers: { 'content-type': 'application/octet-stream' } }, p), p);
      return service.stat(spaceId, p);
    },
    async mkdir(spaceId, path) {
      const p = normalizePath(path);
      if (p === '/') throw new FilesError('conflict', 'the space root already exists');
      const sp = await space(spaceId);
      await mapMissingParent(nc.dav('MKCOL', urlFor(sp, p), {}, p), p);
      return service.stat(spaceId, p);
    },
    async move(spaceId, from, to, opts = {}) {
      const a = normalizePath(from);
      const b = normalizePath(to);
      if (a === '/' || b === '/') throw new FilesError('validation', 'cannot move the space root');
      if (b === a || b.startsWith(`${a}/`)) throw new FilesError('validation', 'cannot move a path into itself');
      const sp = await space(spaceId);
      await service.stat(spaceId, a);
      await mapMissingParent(
        nc.dav('MOVE', urlFor(sp, a), { headers: { destination: `${nc.base}${urlFor(sp, b)}`, overwrite: opts.overwrite ? 'T' : 'F' } }, a),
        b,
      );
      return service.stat(spaceId, b);
    },
    async delete(spaceId, path) {
      const p = normalizePath(path);
      if (p === '/') throw new FilesError('validation', 'cannot delete the space root');
      const sp = await space(spaceId);
      await nc.dav('DELETE', urlFor(sp, p), {}, p);
    },
    async shareToGroup(spaceId, path, share) {
      const p = normalizePath(path);
      const s = normalizeShare(share);
      const sp = await space(spaceId);
      await service.stat(spaceId, p);
      const data = await nc.json(
        'POST',
        '/ocs/v2.php/apps/files_sharing/api/v1/shares',
        { ocs: true, body: { path: `/${sp.name}${p === '/' ? '' : p}`, shareType: 1, shareWith: s.group, permissions: s.permission === 'write' ? 15 : 1 } },
        'share',
      );
      return toShare(data, sp, p);
    },
    async listShares(spaceId, path) {
      const p = normalizePath(path);
      const sp = await space(spaceId);
      await service.stat(spaceId, p);
      const data = await nc.json('GET', '/ocs/v2.php/apps/files_sharing/api/v1/shares', { ocs: true, query: { path: `/${sp.name}${p === '/' ? '' : p}` } }, 'shares');
      return (data ?? []).filter((x) => Number(x.share_type) === 1).map((x) => toShare(x, sp, p));
    },
    async quota(spaceId) {
      const sp = await space(spaceId);
      return { usedBytes: sp.size, totalBytes: sp.quota < 0 ? null : sp.quota };
    },
    async exportSpace(spaceId) {
      await space(spaceId);
      const files = [];
      const walk = async (dir) => {
        for (const e of await service.list(spaceId, dir)) {
          if (e.type === 'dir') await walk(e.path);
          else files.push({ path: e.path, size: e.size, etag: e.etag });
        }
      };
      await walk('/');
      files.sort((a, b) => a.path.localeCompare(b.path));
      return { spaceId: String(spaceId), totalBytes: files.reduce((n, f) => n + f.size, 0), files };
    },
    async davUrl(spaceId) {
      const sp = await space(spaceId);
      return `${nc.base}${urlFor(sp, '/')}`;
    },
  };

  function toShare(x, sp, path) {
    return { id: String(x.id), path, group: String(x.share_with), permission: (Number(x.permissions) & 2) === 2 ? 'write' : 'read' };
  }

  return service;
}
