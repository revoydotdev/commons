// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Provider-agnostic conformance suite for files/v1.
 *
 *   await runFilesConformance(test, async () => ({ service, spaceId, groups }));
 *
 * `makeProvider` must return a fresh provider with one empty space:
 * `{ service, spaceId, groups }` where `groups` lists the groups that own the
 * space. Capabilities reported false skip their tests with the provider's own
 * stated reason.
 */

import assert from 'node:assert/strict';
import { FilesError, assertFilesService } from './interface.mjs';

async function rejects(promise, code) {
  await assert.rejects(promise, (e) => {
    assert.ok(e instanceof FilesError || e?.name === 'FilesError', `expected FilesError, got ${e?.name}: ${e?.message}`);
    assert.equal(e.code, code, `expected code ${code}, got ${e.code} (${e.message})`);
    return true;
  });
}

const BINARY = Uint8Array.from([0, 1, 2, 253, 254, 255, 10, 13, 0]);
const text = (u8) => new TextDecoder().decode(u8);

export async function runFilesConformance(t, makeProvider) {
  const fresh = async () => {
    const p = await makeProvider();
    assertFilesService(p.service);
    return p;
  };
  const probe = await fresh();
  const caps = await probe.service.capabilities();
  const reason = (key) => `capability "${key}" not provided: ${caps.unsupported?.[key] ?? 'no reason given'}`;
  const sub = (name, opts, fn) => {
    const o = typeof opts === 'function' ? {} : opts;
    const f = typeof opts === 'function' ? opts : fn;
    return typeof t.test === 'function' ? t.test(name, o, f) : t(name, o, f);
  };
  const needs = (key) => (caps[key] ? {} : { skip: reason(key) });

  await sub('lists spaces and gets one by id', async () => {
    const { service: s, spaceId, groups } = await fresh();
    const spaces = await s.listSpaces();
    const sp = spaces.find((x) => x.id === spaceId);
    assert.ok(sp, 'space is listed');
    assert.equal(typeof sp.name, 'string');
    assert.deepEqual([...sp.groups].sort(), [...groups].sort());
    assert.equal((await s.getSpace(spaceId)).id, spaceId);
    assert.equal((await s.listSpaces({ groups: [groups[0]] })).some((x) => x.id === spaceId), true);
    assert.equal((await s.listSpaces({ groups: ['no-such-group'] })).some((x) => x.id === spaceId), false);
    await rejects(s.getSpace('no-such-space'), 'not_found');
    await rejects(s.list('no-such-space', '/'), 'not_found');
  });

  await sub('write then read round-trips text and binary bytes', async () => {
    const { service: s, spaceId } = await fresh();
    const e = await s.write(spaceId, '/hello.txt', 'héllo wörld');
    assert.equal(e.type, 'file');
    assert.equal(e.path, '/hello.txt');
    assert.equal(e.size, new TextEncoder().encode('héllo wörld').length);
    assert.equal(text((await s.read(spaceId, '/hello.txt')).data), 'héllo wörld');
    await s.write(spaceId, '/bin.dat', BINARY);
    assert.deepEqual([...(await s.read(spaceId, '/bin.dat')).data], [...BINARY]);
  });

  await sub('overwrite replaces content and keeps one entry', async () => {
    const { service: s, spaceId } = await fresh();
    await s.write(spaceId, '/a.txt', 'one');
    await s.write(spaceId, '/a.txt', 'two!');
    assert.equal(text((await s.read(spaceId, '/a.txt')).data), 'two!');
    assert.equal((await s.list(spaceId, '/')).filter((x) => x.name === 'a.txt').length, 1);
    assert.equal((await s.stat(spaceId, '/a.txt')).size, 4);
  });

  await sub('names with spaces and non-ASCII characters work', async () => {
    const { service: s, spaceId } = await fresh();
    await s.mkdir(spaceId, '/Réunions 2027');
    await s.write(spaceId, '/Réunions 2027/notes #1 & more.txt', 'x');
    const list = await s.list(spaceId, '/Réunions 2027');
    assert.deepEqual(list.map((x) => x.name), ['notes #1 & more.txt']);
    assert.equal(list[0].path, '/Réunions 2027/notes #1 & more.txt');
  });

  await sub('lists directories first, then by name, with correct types', async () => {
    const { service: s, spaceId } = await fresh();
    await s.write(spaceId, '/b.txt', 'b');
    await s.write(spaceId, '/a.txt', 'a');
    await s.mkdir(spaceId, '/zdir');
    await s.mkdir(spaceId, '/adir');
    const list = await s.list(spaceId, '/');
    assert.deepEqual(list.map((x) => [x.name, x.type]), [['adir', 'dir'], ['zdir', 'dir'], ['a.txt', 'file'], ['b.txt', 'file']]);
    await s.write(spaceId, '/adir/inner.txt', 'i');
    assert.deepEqual((await s.list(spaceId, '/adir')).map((x) => x.name), ['inner.txt']);
    assert.equal((await s.stat(spaceId, '/')).type, 'dir');
    assert.equal((await s.stat(spaceId, '/adir')).type, 'dir');
  });

  await sub('missing paths are not_found, and a missing parent is not created', async () => {
    const { service: s, spaceId } = await fresh();
    await rejects(s.read(spaceId, '/nope.txt'), 'not_found');
    await rejects(s.stat(spaceId, '/nope.txt'), 'not_found');
    await rejects(s.list(spaceId, '/nodir'), 'not_found');
    await rejects(s.delete(spaceId, '/nope.txt'), 'not_found');
    await rejects(s.write(spaceId, '/no/parent/f.txt', 'x'), 'not_found');
    await rejects(s.mkdir(spaceId, '/no/parent'), 'not_found');
    await rejects(s.move(spaceId, '/nope.txt', '/other.txt'), 'not_found');
  });

  await sub('createParents creates missing directories', needs('createParents'), async () => {
    const { service: s, spaceId } = await fresh();
    await s.write(spaceId, '/x/y/z.txt', 'deep', { createParents: true });
    assert.equal(text((await s.read(spaceId, '/x/y/z.txt')).data), 'deep');
    assert.equal((await s.stat(spaceId, '/x/y')).type, 'dir');
  });

  await sub('createParents is refused, not ignored, when unsupported', caps.createParents ? { skip: 'provider supports createParents' } : {}, async () => {
    const { service: s, spaceId } = await fresh();
    await rejects(s.write(spaceId, '/x/y.txt', 'deep', { createParents: true }), 'unsupported');
  });

  await sub('mkdir twice is a conflict; mkdir over a file is a conflict', async () => {
    const { service: s, spaceId } = await fresh();
    await s.mkdir(spaceId, '/d');
    await rejects(s.mkdir(spaceId, '/d'), 'conflict');
    await s.write(spaceId, '/f', 'x');
    await rejects(s.mkdir(spaceId, '/f'), 'conflict');
  });

  await sub('move renames files and folders, conflicts without overwrite', async () => {
    const { service: s, spaceId } = await fresh();
    await s.write(spaceId, '/a.txt', 'A');
    await s.write(spaceId, '/b.txt', 'B');
    const moved = await s.move(spaceId, '/a.txt', '/c.txt');
    assert.equal(moved.path, '/c.txt');
    await rejects(s.stat(spaceId, '/a.txt'), 'not_found');
    await rejects(s.move(spaceId, '/c.txt', '/b.txt'), 'conflict');
    assert.equal(text((await s.read(spaceId, '/b.txt')).data), 'B', 'refused move changed nothing');
    await s.move(spaceId, '/c.txt', '/b.txt', { overwrite: true });
    assert.equal(text((await s.read(spaceId, '/b.txt')).data), 'A');
    await s.mkdir(spaceId, '/d1');
    await s.write(spaceId, '/d1/k.txt', 'K');
    await s.move(spaceId, '/d1', '/d2');
    assert.equal(text((await s.read(spaceId, '/d2/k.txt')).data), 'K');
    await rejects(s.move(spaceId, '/d2', '/d2/inside'), 'validation');
  });

  await sub('delete removes files and whole folders', async () => {
    const { service: s, spaceId } = await fresh();
    await s.mkdir(spaceId, '/d');
    await s.write(spaceId, '/d/f.txt', 'x');
    await s.delete(spaceId, '/d');
    await rejects(s.stat(spaceId, '/d'), 'not_found');
    await rejects(s.stat(spaceId, '/d/f.txt'), 'not_found');
    await rejects(s.delete(spaceId, '/'), 'validation');
  });

  await sub('paths that escape or are malformed are rejected before any request', async () => {
    const { service: s, spaceId } = await fresh();
    for (const p of ['', 'rel/path', '/a/../b', '/a/./b', '/a//b', '/a\\b', '/a\u0000b', '/..']) {
      await rejects(s.read(spaceId, p), 'validation');
      await rejects(s.write(spaceId, p, 'x'), 'validation');
    }
    await rejects(s.write(spaceId, '/f', 42), 'validation');
    await rejects(s.write(spaceId, '/', 'x'), 'validation');
  });

  await sub('actor attribution is refused, not silently dropped, when unsupported', caps.actorAttribution ? { skip: 'provider records the actor' } : {}, async () => {
    const { service: s, spaceId } = await fresh();
    await rejects(s.write(spaceId, '/f.txt', 'x', { actor: 'someone' }), 'unsupported');
    await rejects(s.stat(spaceId, '/f.txt'), 'not_found');
  });

  await sub('shares a path to a group and lists it', needs('share'), async () => {
    const { service: s, spaceId } = await fresh();
    await s.mkdir(spaceId, '/shared');
    const sh = await s.shareToGroup(spaceId, '/shared', { group: 'other-group', permission: 'read' });
    assert.equal(sh.group, 'other-group');
    assert.equal(sh.permission, 'read');
    assert.equal(sh.path, '/shared');
    await s.shareToGroup(spaceId, '/shared', { group: 'third-group', permission: 'write' });
    const list = await s.listShares(spaceId, '/shared');
    assert.deepEqual(list.map((x) => [x.group, x.permission]).sort(), [['other-group', 'read'], ['third-group', 'write']]);
    await rejects(s.shareToGroup(spaceId, '/shared', { group: 'g', permission: 'admin' }), 'validation');
    await rejects(s.shareToGroup(spaceId, '/shared', { permission: 'read' }), 'validation');
    await rejects(s.shareToGroup(spaceId, '/missing', { group: 'g', permission: 'read' }), 'not_found');
  });

  await sub('sharing is refused when unsupported', caps.share ? { skip: 'provider supports share' } : {}, async () => {
    const { service: s, spaceId } = await fresh();
    await rejects(s.shareToGroup(spaceId, '/', { group: 'g', permission: 'read' }), 'unsupported');
    await rejects(s.listShares(spaceId, '/'), 'unsupported');
  });

  await sub('quota reports used bytes that follow writes', async () => {
    const { service: s, spaceId } = await fresh();
    const before = await s.quota(spaceId);
    assert.equal(typeof before.usedBytes, 'number');
    assert.ok(before.totalBytes === null || typeof before.totalBytes === 'number');
    await s.write(spaceId, '/q.bin', new Uint8Array(1000));
    const after = await s.quota(spaceId);
    assert.ok(after.usedBytes >= before.usedBytes + 1000, `used ${before.usedBytes} -> ${after.usedBytes}`);
  });

  await sub('exportSpace lists every file recursively with sizes', async () => {
    const { service: s, spaceId } = await fresh();
    await s.mkdir(spaceId, '/d');
    await s.write(spaceId, '/a.txt', 'abc');
    await s.write(spaceId, '/d/b.txt', 'de');
    const ex = await s.exportSpace(spaceId);
    assert.equal(ex.spaceId, spaceId);
    assert.deepEqual(ex.files.map((f) => [f.path, f.size]).sort(), [['/a.txt', 3], ['/d/b.txt', 2]]);
    assert.equal(ex.totalBytes, 5);
    assert.match(await s.davUrl(spaceId), /^https?:\/\//);
  });
}
