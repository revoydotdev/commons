// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import test from 'node:test';
import assert from 'node:assert/strict';

import { createNextcloudProjects } from '../nextcloud/adapters/projects-adapter.mjs';
import { startFakeNextcloud } from '../nextcloud/adapters/fake-nextcloud.mjs';
import { runProjectsConformance } from '../projects/conformance.mjs';
import { ProjectsError } from '../projects/interface.mjs';

function seed(fake) {
  fake.addUser('ann', ['proj-podcast', 'tier-active-podcast']);
  fake.addUser('bo', ['proj-podcast', 'chair-podcast', 'tier-active-podcast']);
  fake.addUser('cy', ['proj-podcast']);
  fake.addUser('zed', ['proj-speaker']);
  fake.addUser('root', ['proj-admin', 'proj-podcast']);
  fake.addFolder({ name: 'Podcast Working Group', groups: ['proj-podcast'] });
  fake.addFolder({ name: 'Speaker Series', groups: ['proj-speaker'] });
  fake.addCollective('Podcast Working Group');
  fake.addRoom({ name: 'Podcast Working Group', groups: ['proj-podcast'] });
  fake.addCalendar({ uri: 'podcast-cal', name: 'Episodes', groups: ['proj-podcast'] });
  fake.addBoard({ title: 'Podcast Working Group', stacks: ['Uphill', 'Crest', 'Downhill', 'Done'] });
  return { otherBoardId: String(fake.addBoard({ title: 'Speaker Series' })) };
}

test('nextcloud adapter passes the projects/v1 conformance suite', async (t) => {
  const servers = [];
  try {
    await runProjectsConformance(t, async () => {
      const fake = await startFakeNextcloud();
      servers.push(fake);
      const { otherBoardId } = seed(fake);
      const service = createNextcloudProjects({ baseUrl: fake.baseUrl, user: fake.user, password: fake.password });
      return {
        service,
        fixture: {
          projectId: 'podcast',
          name: 'Podcast Working Group',
          members: { chair: ['bo'], active: ['ann'], observer: ['cy', 'root'] },
          board: { title: 'Podcast Working Group', columns: ['Uphill', 'Crest', 'Downhill', 'Done'] },
          otherProjectId: 'speaker',
          outsider: 'zed',
          otherBoardId,
        },
      };
    });
  } finally {
    await Promise.all(servers.map((s) => s.close()));
  }
});

test('project home links the folder, room, calendar and collective by the platform conventions', async () => {
  const fake = await startFakeNextcloud();
  try {
    seed(fake);
    const s = createNextcloudProjects({ baseUrl: fake.baseUrl, user: fake.user, password: fake.password });
    const p = await s.getProject('podcast');
    assert.equal(p.group, 'proj-podcast');
    assert.ok(p.links.folderId && p.links.roomId && p.links.collectiveId);
    assert.deepEqual(p.links.calendarIds, ['podcast-cal']);
    assert.equal(p.links.boardIds.length, 1);
    const o = createNextcloudProjects({ baseUrl: fake.baseUrl, user: fake.user, password: fake.password, links: { podcast: { boardIds: ['999'] } } });
    assert.deepEqual((await o.getProject('podcast')).links.boardIds, ['999']);
    // Hidden global-admin groups are never projects.
    await assert.rejects(s.getProject('admin'), (e) => e instanceof ProjectsError && e.code === 'not_found');
    assert.ok(!(await s.listProjects()).some((x) => x.id === 'admin'));
  } finally {
    await fake.close();
  }
});

test('a project without optional apps still loads, with null links', async () => {
  const fake = await startFakeNextcloud();
  try {
    fake.addUser('ann', ['proj-lonely']);
    const s = createNextcloudProjects({ baseUrl: fake.baseUrl, user: fake.user, password: fake.password });
    const p = await s.getProject('lonely');
    assert.deepEqual(p.links, { folderId: null, boardIds: [], roomId: null, calendarIds: [], collectiveId: null });
    assert.equal(p.name, 'lonely');
    assert.deepEqual(await s.listBoards('lonely'), []);
  } finally {
    await fake.close();
  }
});

import { schemaModule } from '../projects/graphql.mjs';
import { checkSchemaModule } from './schema-module-helpers.mjs';

test('projects schema module is well-formed and uses the declared grant', () => {
  checkSchemaModule(schemaModule, {
    grants: ['cap-nextcloud'],
    types: ['ProjectsProject', 'ProjectsBoard', 'ProjectsCard', 'ProjectsMember', 'ProjectsLinks'],
    prefix: 'Projects',
  });
});

test('projects resolvers scope by membership and block observers from writing', async () => {
  const fake = await startFakeNextcloud();
  try {
    const { otherBoardId } = seed(fake);
    const provider = createNextcloudProjects({ baseUrl: fake.baseUrl, user: fake.user, password: fake.password });
    const r = schemaModule.resolvers({ provider });
    const as = (id, isAdmin = false) => ({ viewer: { id, groups: [], isAdmin } });
    assert.deepEqual((await r.Query.projectsMine(null, {}, as('ann'))).map((p) => p.id), ['podcast']);
    assert.equal(await r.Query.project(null, { id: 'speaker' }, as('ann')), null);
    assert.equal((await r.Query.project(null, { id: 'speaker' }, as('ann', true))).id, 'speaker');
    const p = await r.Query.project(null, { id: 'podcast' }, as('ann'));
    const board = (await r.ProjectsProject.boards(p))[0];
    const full = await r.Query.projectsBoard(null, { projectId: 'podcast', boardId: board.id }, as('ann'));
    const col = full.columns[0];
    const card = await r.Mutation.projectsCreateCard(null, { projectId: 'podcast', boardId: board.id, columnId: col.id, card: { title: 'T' } }, as('ann'));
    assert.match(r.ProjectsCard.id(card), /^podcast:\d+:\d+$/);
    await assert.rejects(r.Mutation.projectsCreateCard(null, { projectId: 'podcast', boardId: card.boardId, columnId: col.id, card: { title: 'no' } }, as('cy')), { code: 'forbidden' });
    await assert.rejects(r.Mutation.projectsCreateCard(null, { projectId: 'podcast', boardId: card.boardId, columnId: col.id, card: { title: 'no' } }, as('zed')), { code: 'not_found' });
    assert.equal(await r.Query.projectsBoard(null, { projectId: 'podcast', boardId: otherBoardId }, as('ann')), null);
    const viaNode = await schemaModule.nodes.ProjectsCard.load(r.ProjectsCard.id(card), { provider, ctx: as('ann') });
    assert.equal(viaNode.title, 'T');
    assert.equal(await schemaModule.nodes.ProjectsCard.load(r.ProjectsCard.id(card), { provider, ctx: as('zed') }), null);
  } finally {
    await fake.close();
  }
});
