// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Provider-agnostic conformance suite for projects/v1.
 *
 *   await runProjectsConformance(test, async () => ({ service, fixture }));
 *
 * `makeProvider` must return a fresh provider seeded with this fixture:
 *
 *   fixture = {
 *     projectId, name,                       // the main project
 *     members: { chair: [uid], active: [uid], observer: [uid] },
 *     board: { title, columns: [title, title, ...] },   // >= 2 columns, no cards, linked to the project
 *     otherProjectId,                        // a second project the outsider belongs to
 *     outsider,                              // a uid in otherProjectId but not in projectId
 *     otherBoardId,                          // a board linked to otherProjectId only
 *   }
 */

import assert from 'node:assert/strict';
import { ProjectsError, assertProjectsService, TIERS } from './interface.mjs';

async function rejects(promise, code) {
  await assert.rejects(promise, (e) => {
    assert.ok(e instanceof ProjectsError || e?.name === 'ProjectsError', `expected ProjectsError, got ${e?.name}: ${e?.message}`);
    assert.equal(e.code, code, `expected code ${code}, got ${e.code} (${e.message})`);
    return true;
  });
}

export async function runProjectsConformance(t, makeProvider) {
  const fresh = async () => {
    const p = await makeProvider();
    assertProjectsService(p.service);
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

  await sub('lists only the projects a member belongs to', async () => {
    const { service: s, fixture: f } = await fresh();
    const ann = f.members.active[0];
    const mine = await s.listProjects({ memberOf: ann });
    assert.deepEqual(mine.map((p) => p.id), [f.projectId]);
    assert.equal(mine[0].name, f.name);
    const outsiders = await s.listProjects({ memberOf: f.outsider });
    assert.deepEqual(outsiders.map((p) => p.id), [f.otherProjectId]);
    assert.deepEqual(await s.listProjects({ memberOf: 'nobody-at-all' }), []);
    const all = (await s.listProjects()).map((p) => p.id);
    assert.ok(all.includes(f.projectId) && all.includes(f.otherProjectId));
  });

  await sub('project home carries identity and linked resource ids', async () => {
    const { service: s, fixture: f } = await fresh();
    const p = await s.getProject(f.projectId);
    assert.equal(p.id, f.projectId);
    assert.equal(p.name, f.name);
    assert.ok(p.links && typeof p.links === 'object');
    for (const k of ['folderId', 'roomId', 'collectiveId']) assert.ok(k in p.links, `links.${k} present`);
    assert.ok(Array.isArray(p.links.boardIds) && Array.isArray(p.links.calendarIds));
    assert.equal(p.links.boardIds.length, 1);
    assert.ok(!p.links.boardIds.includes(f.otherBoardId), 'other project board is not linked');
    await rejects(s.getProject('no-such-project'), 'not_found');
  });

  await sub('members carry exactly one tier each', async () => {
    const { service: s, fixture: f } = await fresh();
    const ms = await s.listMembers(f.projectId);
    for (const m of ms) assert.ok(TIERS.includes(m.tier), `tier ${m.tier}`);
    const tierOf = (id) => ms.find((m) => m.id === id)?.tier;
    for (const tier of TIERS) for (const id of f.members[tier]) assert.equal(tierOf(id), tier, `${id} is ${tier}`);
    assert.equal(new Set(ms.map((m) => m.id)).size, ms.length, 'no duplicate members');
    assert.equal(tierOf(f.outsider), undefined);
    await rejects(s.listMembers('no-such-project'), 'not_found');
  });

  await sub('a board lists its columns in order, and boards stay within their project', needs('boards'), async () => {
    const { service: s, fixture: f } = await fresh();
    const [b] = await s.listBoards(f.projectId);
    assert.equal(b.title, f.board.title);
    const board = await s.getBoard(f.projectId, b.id);
    assert.deepEqual(board.columns.map((c) => c.title), f.board.columns);
    for (const c of board.columns) assert.deepEqual(c.cards, []);
    await rejects(s.getBoard(f.projectId, f.otherBoardId), 'not_found');
    await rejects(s.getBoard(f.otherProjectId, b.id), 'not_found');
    await rejects(s.getBoard('no-such-project', b.id), 'not_found');
    await rejects(s.listBoards('no-such-project'), 'not_found');
  });

  await sub('creates cards in a column and reads them back', needs('boards'), async () => {
    const { service: s, fixture: f } = await fresh();
    const [b] = await s.listBoards(f.projectId);
    const board = await s.getBoard(f.projectId, b.id);
    const col = board.columns[0];
    const card = await s.createCard(f.projectId, b.id, col.id, { title: 'First', description: 'details', dueDate: '2027-05-01T12:00:00Z' });
    assert.equal(card.title, 'First');
    assert.equal(card.description, 'details');
    assert.equal(card.dueDate, '2027-05-01T12:00:00.000Z');
    assert.equal(card.columnId, col.id);
    await s.createCard(f.projectId, b.id, col.id, { title: 'Second' });
    const again = await s.getBoard(f.projectId, b.id);
    assert.deepEqual(again.columns[0].cards.map((c) => c.title), ['First', 'Second']);
    assert.equal(again.columns[0].cards[1].dueDate, null);
    assert.equal(again.columns[0].cards[1].description, '');
  });

  await sub('rejects invalid cards and unknown columns', needs('boards'), async () => {
    const { service: s, fixture: f } = await fresh();
    const [b] = await s.listBoards(f.projectId);
    const board = await s.getBoard(f.projectId, b.id);
    for (const bad of [null, {}, { title: '' }, { title: '   ' }, { title: 5 }, { title: 'x', dueDate: 'soon' }, { title: 'x', description: 7 }, { title: 'x'.repeat(256) }]) {
      await rejects(s.createCard(f.projectId, b.id, board.columns[0].id, bad), 'validation');
    }
    await rejects(s.createCard(f.projectId, b.id, 'no-such-column', { title: 'x' }), 'not_found');
    assert.deepEqual((await s.getBoard(f.projectId, b.id)).columns[0].cards, [], 'refused creates changed nothing');
  });

  await sub('moves a card between columns and to a position', needs('cardMove'), async () => {
    const { service: s, fixture: f } = await fresh();
    const [b] = await s.listBoards(f.projectId);
    const [c1, c2] = (await s.getBoard(f.projectId, b.id)).columns;
    const a = await s.createCard(f.projectId, b.id, c1.id, { title: 'A' });
    await s.createCard(f.projectId, b.id, c1.id, { title: 'B' });
    await s.createCard(f.projectId, b.id, c2.id, { title: 'X' });
    const moved = await s.moveCard(f.projectId, b.id, a.id, { toColumnId: c2.id, position: 0 });
    assert.equal(moved.columnId, c2.id);
    const after = await s.getBoard(f.projectId, b.id);
    assert.deepEqual(after.columns[0].cards.map((c) => c.title), ['B']);
    assert.deepEqual(after.columns[1].cards.map((c) => c.title), ['A', 'X']);
    await rejects(s.moveCard(f.projectId, b.id, a.id, { toColumnId: 'no-such-column' }), 'not_found');
    await rejects(s.moveCard(f.projectId, b.id, 'no-such-card', { toColumnId: c1.id }), 'not_found');
  });

  await sub('card moves are refused, not faked, when unsupported', caps.cardMove ? { skip: 'provider supports cardMove' } : {}, async () => {
    const { service: s, fixture: f } = await fresh();
    await rejects(s.moveCard(f.projectId, 'b', 'c', { toColumnId: 'x' }), 'unsupported');
  });

  await sub('deletes a card', needs('boards'), async () => {
    const { service: s, fixture: f } = await fresh();
    const [b] = await s.listBoards(f.projectId);
    const col = (await s.getBoard(f.projectId, b.id)).columns[0];
    const card = await s.createCard(f.projectId, b.id, col.id, { title: 'gone' });
    await s.deleteCard(f.projectId, b.id, card.id);
    assert.deepEqual((await s.getBoard(f.projectId, b.id)).columns[0].cards, []);
    await rejects(s.deleteCard(f.projectId, b.id, card.id), 'not_found');
  });

  await sub('cannot touch a card through another project', needs('boards'), async () => {
    const { service: s, fixture: f } = await fresh();
    const [b] = await s.listBoards(f.projectId);
    const col = (await s.getBoard(f.projectId, b.id)).columns[0];
    const card = await s.createCard(f.projectId, b.id, col.id, { title: 'mine' });
    await rejects(s.deleteCard(f.otherProjectId, b.id, card.id), 'not_found');
    await rejects(s.createCard(f.otherProjectId, b.id, col.id, { title: 'x' }), 'not_found');
    assert.equal((await s.getBoard(f.projectId, b.id)).columns[0].cards.length, 1);
  });
}
