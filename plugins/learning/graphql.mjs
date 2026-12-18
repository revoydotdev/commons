// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * GraphQL schema module for learning/v1, composed by the gateway (@commons/gateway).
 * SDL only; no graphql-js import. Resolvers get the resolved provider's plugin object and
 * use its `learning` service, so any learning/v1 provider works.
 *
 * Grants (declared by learning-moodle in its manifest):
 *   cap-learning-read    list/read courses, read one's own enrolments and progress
 *   cap-learning-manage  enrol, unenrol, export, change guest preview
 * Who may read whose progress is the gateway's policy layer, not this module's: resolvers
 * take the learner uid from arguments and trust the grant check that ran before them.
 */

const unsupported = (message) => Object.assign(new Error(message), { code: 'unsupported', extensions: { code: 'UNSUPPORTED' } });

export const schemaModule = {
  interface: 'learning/v1',

  typeDefs: /* GraphQL */ `
    type LearningCourse implements Node {
      id: ID!
      shortName: String!
      title: String!
      summary: String!
      visible: Boolean!
      "Anonymous visitors can read this course without enrolling."
      guestPreview: Boolean!
      selfEnrolment: Boolean!
      completionEnabled: Boolean!
    }

    type LearningCoursePage {
      courses: [LearningCourse!]!
      total: Int!
    }

    type LearningEnrolment {
      courseId: ID!
      learner: String!
      enrolled: Boolean!
    }

    enum LearningActivityState {
      COMPLETE
      INCOMPLETE
      FAILED
    }

    type LearningActivity {
      id: ID!
      type: String!
      state: LearningActivityState!
      completedAt: String
    }

    type LearningCompletion {
      courseId: ID!
      learner: String!
      "Null when the course has no completion tracking."
      complete: Boolean
      activities: [LearningActivity!]!
    }

    type LearningExport {
      format: String!
      filename: String!
      path: String!
    }

    type LearningCapabilities {
      export: Boolean!
      setGuestPreview: Boolean!
    }

    extend type Query {
      learningCourses(visibleOnly: Boolean, limit: Int, offset: Int): LearningCoursePage!
      learningCourse(id: ID!): LearningCourse
      learningEnrolments(learner: String!): [ID!]!
      learningCompletion(courseId: ID!, learner: String!): LearningCompletion!
      learningCapabilities: LearningCapabilities!
    }

    extend type Mutation {
      learningEnrol(courseId: ID!, learner: String!): LearningEnrolment!
      learningUnenrol(courseId: ID!, learner: String!): Boolean!
      learningExportCourse(courseId: ID!, format: String): LearningExport!
      learningSetGuestPreview(courseId: ID!, enabled: Boolean!): LearningCourse!
    }
  `,

  resolvers: ({ provider }) => {
    const svc = () => {
      const s = provider?.learning;
      if (!s) throw unsupported('no learning/v1 provider is available');
      return s;
    };
    return {
      Query: {
        learningCourses: (_r, a) => svc().listCourses(a ?? {}),
        learningCourse: async (_r, { id }) => {
          try { return await svc().getCourse(id); } catch (e) { if (e.code === 'not_found') return null; throw e; }
        },
        learningEnrolments: (_r, { learner }) => svc().listEnrolments(learner),
        learningCompletion: (_r, { courseId, learner }) => svc().completionState(courseId, learner),
        learningCapabilities: async () => {
          const { export: exp, setGuestPreview } = await svc().capabilities();
          return { export: exp, setGuestPreview };
        },
      },
      Mutation: {
        learningEnrol: (_r, { courseId, learner }) => svc().enrol(courseId, learner),
        learningUnenrol: async (_r, { courseId, learner }) => { await svc().unenrol(courseId, learner); return true; },
        learningExportCourse: (_r, { courseId, format }) => svc().exportCourse(courseId, { format: format ?? 'mbz' }),
        learningSetGuestPreview: (_r, { courseId, enabled }) => svc().setGuestPreview(courseId, enabled),
      },
      LearningActivity: { state: (a) => String(a.state).toUpperCase() },
    };
  },

  access: {
    'Query.learningCourses': 'cap-learning-read',
    'Query.learningCourse': 'cap-learning-read',
    'Query.learningEnrolments': 'cap-learning-read',
    'Query.learningCompletion': 'cap-learning-read',
    'Query.learningCapabilities': 'cap-learning-read',
    'Mutation.learningEnrol': 'cap-learning-manage',
    'Mutation.learningUnenrol': 'cap-learning-manage',
    'Mutation.learningExportCourse': 'cap-learning-manage',
    'Mutation.learningSetGuestPreview': 'cap-learning-manage',
    'Node.LearningCourse': 'cap-learning-read', // same grant as reading it by query
  },

  nodes: {
    LearningCourse: {
      prefix: 'learning.course',
      load: async (localId, { provider }) => {
        try { return await provider.learning.getCourse(localId); } catch (e) { if (e.code === 'not_found') return null; throw e; }
      },
    },
  },
};

export default schemaModule;
