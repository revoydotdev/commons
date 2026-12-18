// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * GraphQL schema module for projects/v1. Plain data: no graphql-js import.
 * `provider` is a projects/v1 service.
 *
 * Grants: every field needs `cap-nextcloud`, the grant the Nextcloud manifest
 * already declares. On top of the grant:
 *  - a project is visible only to its members (or a global admin); anyone
 *    else gets "not found", never "forbidden", so slugs cannot be probed;
 *  - board writes (create, move, delete a card) need tier `active` or
 *    `chair`; `observer` is read-only. A global admin may write.
 *
 * The viewer's `id` is assumed to be the directory uid the provider uses for
 * membership. Not exposed: project creation and membership writes (the silo
 * runner and the portal own them).
 *
 * Link ids (`links.folderId`, `roomId`, `calendarIds`) are the local ids of
 * files/v1, chat/v1 and calendar/v1; the cross-capability fields that resolve
 * them live in a link module, loaded only when both interfaces are enabled.
 */

const notFound = (what) => Object.assign(new Error(`${what} not found`), { code: 'not_found' });
const forbidden = (m) => Object.assign(new Error(m), { code: 'forbidden' });
const nullIfMissing = (e) => {
  if (e?.code === 'not_found') return null;
  throw e;
};
const join = (...parts) => parts.join(':');
const split = (id, n) => {
  const parts = String(id).split(':');
  if (parts.length !== n || parts.some((p) => !p)) throw Object.assign(new Error('invalid id'), { code: 'validation' });
  return parts;
};

export const schemaModule = {
  interface: 'projects/v1',

  typeDefs: /* GraphQL */ `
    type ProjectsProject implements Node {
      id: ID!
      name: String!
      group: String!
      links: ProjectsLinks!
      members: [ProjectsMember!]!
      boards: [ProjectsBoard!]!
    }

    type ProjectsLinks {
      folderId: ID
      boardIds: [ID!]!
      roomId: ID
      calendarIds: [ID!]!
      collectiveId: ID
    }

    type ProjectsMember {
      id: ID!
      tier: String!
    }

    type ProjectsBoard implements Node {
      id: ID!
      projectId: ID!
      title: String!
      columns: [ProjectsColumn!]!
    }

    type ProjectsColumn {
      id: ID!
      title: String!
      cards: [ProjectsCard!]!
    }

    type ProjectsCard implements Node {
      id: ID!
      projectId: ID!
      boardId: ID!
      columnId: ID!
      title: String!
      description: String!
      dueDate: String
      position: Int!
    }

    input ProjectsCardInput {
      title: String!
      description: String
      dueDate: String
    }

    extend type Query {
      projectsMine: [ProjectsProject!]!
      project(id: ID!): ProjectsProject
      projectsBoard(projectId: ID!, boardId: ID!): ProjectsBoard
    }

    extend type Mutation {
      projectsCreateCard(projectId: ID!, boardId: ID!, columnId: ID!, card: ProjectsCardInput!): ProjectsCard!
      projectsMoveCard(projectId: ID!, boardId: ID!, cardId: ID!, toColumnId: ID!, position: Int): ProjectsCard!
      projectsDeleteCard(projectId: ID!, boardId: ID!, cardId: ID!): Boolean!
    }
  `,

  resolvers: ({ provider }) => {
    const loadProject = async (id, ctx) => {
      const viewer = ctx?.viewer;
      if (!viewer) return null;
      const mine = await provider.listProjects(viewer.isAdmin ? {} : { memberOf: viewer.id });
      return mine.find((p) => p.id === String(id)) ?? null;
    };
    const mustWrite = async (projectId, ctx) => {
      const p = await loadProject(projectId, ctx);
      if (!p) throw notFound('project');
      if (!ctx.viewer.isAdmin) {
        const me = (await provider.listMembers(p.id)).find((m) => m.id === ctx.viewer.id);
        if (!me || me.tier === 'observer') throw forbidden('observers cannot change boards');
      }
      return p;
    };
    const withBoard = (projectId) => (b) => ({ ...b, projectId });
    const withCard = (projectId, boardId) => (c) => ({ ...c, projectId, boardId });
    return {
      Query: {
        projectsMine: (_r, _a, ctx) => provider.listProjects({ memberOf: ctx.viewer.id }),
        project: (_r, a, ctx) => loadProject(a.id, ctx),
        projectsBoard: async (_r, a, ctx) => {
          if (!(await loadProject(a.projectId, ctx))) return null;
          return provider.getBoard(a.projectId, a.boardId).then(withBoard(a.projectId)).catch(nullIfMissing);
        },
      },
      Mutation: {
        projectsCreateCard: async (_r, a, ctx) => {
          await mustWrite(a.projectId, ctx);
          return withCard(a.projectId, a.boardId)(await provider.createCard(a.projectId, a.boardId, a.columnId, a.card));
        },
        projectsMoveCard: async (_r, a, ctx) => {
          await mustWrite(a.projectId, ctx);
          const opts = { toColumnId: a.toColumnId };
          if (a.position !== undefined && a.position !== null) opts.position = a.position;
          return withCard(a.projectId, a.boardId)(await provider.moveCard(a.projectId, a.boardId, a.cardId, opts));
        },
        projectsDeleteCard: async (_r, a, ctx) => {
          await mustWrite(a.projectId, ctx);
          await provider.deleteCard(a.projectId, a.boardId, a.cardId);
          return true;
        },
      },
      ProjectsProject: {
        members: (p) => provider.listMembers(p.id),
        boards: async (p) => (await provider.listBoards(p.id)).map(withBoard(p.id)),
      },
      ProjectsBoard: {
        id: (b) => join(b.projectId, b.id),
        columns: async (b) => {
          if (b.columns) return b.columns.map((c) => ({ ...c, cards: c.cards.map(withCard(b.projectId, b.id)) }));
          const full = await provider.getBoard(b.projectId, b.id);
          return full.columns.map((c) => ({ ...c, cards: c.cards.map(withCard(b.projectId, b.id)) }));
        },
      },
      ProjectsCard: { id: (c) => join(c.projectId, c.boardId, c.id) },
    };
  },

  access: {
    'Query.projectsMine': 'cap-nextcloud',
    'Query.project': 'cap-nextcloud',
    'Query.projectsBoard': 'cap-nextcloud',
    'Mutation.projectsCreateCard': 'cap-nextcloud',
    'Mutation.projectsMoveCard': 'cap-nextcloud',
    'Mutation.projectsDeleteCard': 'cap-nextcloud',
    'Node.ProjectsProject': 'cap-nextcloud', // same grant as reading it by query
    'Node.ProjectsBoard': 'cap-nextcloud', // same grant as reading it by query
    'Node.ProjectsCard': 'cap-nextcloud', // same grant as reading it by query
  },

  nodes: {
    ProjectsProject: {
      prefix: 'projects.project',
      load: async (localId, { provider, ctx }) => {
        const v = ctx?.viewer;
        if (!v) return null;
        const mine = await provider.listProjects(v.isAdmin ? {} : { memberOf: v.id });
        return mine.find((p) => p.id === localId) ?? null;
      },
    },
    ProjectsBoard: {
      prefix: 'projects.board',
      load: async (localId, { provider, ctx }) => {
        const [projectId, boardId] = split(localId, 2);
        const v = ctx?.viewer;
        if (!v) return null;
        const mine = await provider.listProjects(v.isAdmin ? {} : { memberOf: v.id });
        if (!mine.some((p) => p.id === projectId)) return null;
        const b = await provider.getBoard(projectId, boardId).catch(nullIfMissing);
        return b ? { ...b, projectId } : null;
      },
    },
    ProjectsCard: {
      prefix: 'projects.card',
      load: async (localId, { provider, ctx }) => {
        const [projectId, boardId, cardId] = split(localId, 3);
        const v = ctx?.viewer;
        if (!v) return null;
        const mine = await provider.listProjects(v.isAdmin ? {} : { memberOf: v.id });
        if (!mine.some((p) => p.id === projectId)) return null;
        const b = await provider.getBoard(projectId, boardId).catch(nullIfMissing);
        const c = b?.columns.flatMap((x) => x.cards).find((x) => x.id === cardId);
        return c ? { ...c, projectId, boardId } : null;
      },
    },
  },
};
