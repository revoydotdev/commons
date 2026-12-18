// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * GraphQL schema module for calendar/v1. Plain data: no graphql-js import.
 * `provider` is a calendar/v1 service.
 *
 * Grants: every field needs `cap-nextcloud`, the grant the Nextcloud manifest
 * already declares. A calendar is visible only to a viewer who is in one of
 * the groups it is shared to (or a global admin); anything else reads as
 * "not found".
 */

const visible = (cal, viewer) => Boolean(viewer?.isAdmin) || (cal.groups ?? []).some((g) => (viewer?.groups ?? []).includes(g));
const nullIfMissing = (e) => {
  if (e?.code === 'not_found') return null;
  throw e;
};
const split = (id) => {
  const i = String(id).indexOf('|');
  if (i < 1) throw Object.assign(new Error('invalid event id'), { code: 'validation' });
  return { calendarId: id.slice(0, i), eventId: id.slice(i + 1) };
};

export const schemaModule = {
  interface: 'calendar/v1',

  typeDefs: /* GraphQL */ `
    type CalendarCalendar implements Node {
      id: ID!
      name: String!
      groups: [String!]!
      events(from: String!, to: String!): [CalendarEvent!]!
    }

    type CalendarEvent implements Node {
      id: ID!
      calendarId: ID!
      title: String!
      description: String
      location: String
      start: String!
      end: String!
      allDay: Boolean!
      recurring: Boolean!
      attendees: [CalendarAttendee!]!
    }

    type CalendarAttendee {
      email: String!
      status: String!
    }

    type CalendarCapabilities {
      invites: Boolean!
    }

    input CalendarEventInput {
      title: String!
      start: String!
      end: String!
      allDay: Boolean
      description: String
      location: String
      attendees: [String!]
    }

    input CalendarEventPatch {
      title: String
      start: String
      end: String
      description: String
      location: String
    }

    extend type Query {
      calendarCapabilities: CalendarCapabilities!
      calendarCalendars: [CalendarCalendar!]!
      calendarCalendar(id: ID!): CalendarCalendar
      calendarEvent(calendarId: ID!, id: ID!): CalendarEvent
    }

    extend type Mutation {
      calendarCreateEvent(calendarId: ID!, event: CalendarEventInput!): CalendarEvent!
      calendarUpdateEvent(calendarId: ID!, id: ID!, patch: CalendarEventPatch!): CalendarEvent!
      calendarDeleteEvent(calendarId: ID!, id: ID!): Boolean!
      calendarInviteAttendees(calendarId: ID!, id: ID!, emails: [String!]!): CalendarEvent!
    }
  `,

  resolvers: ({ provider }) => {
    const load = async (id, ctx) => {
      const c = await provider.getCalendar(id).catch(nullIfMissing);
      return c && visible(c, ctx?.viewer) ? c : null;
    };
    const must = async (id, ctx) => {
      const c = await load(id, ctx);
      if (!c) throw Object.assign(new Error('calendar not found'), { code: 'not_found' });
      return c;
    };
    return {
      Query: {
        calendarCapabilities: () => provider.capabilities(),
        calendarCalendars: async (_r, _a, ctx) => (await provider.listCalendars()).filter((c) => visible(c, ctx.viewer)),
        calendarCalendar: (_r, a, ctx) => load(a.id, ctx),
        calendarEvent: async (_r, a, ctx) => ((await load(a.calendarId, ctx)) ? provider.getEvent(a.calendarId, a.id).catch(nullIfMissing) : null),
      },
      Mutation: {
        calendarCreateEvent: async (_r, a, ctx) => (await must(a.calendarId, ctx), provider.createEvent(a.calendarId, a.event)),
        calendarUpdateEvent: async (_r, a, ctx) => (await must(a.calendarId, ctx), provider.updateEvent(a.calendarId, a.id, a.patch)),
        calendarDeleteEvent: async (_r, a, ctx) => {
          await must(a.calendarId, ctx);
          await provider.deleteEvent(a.calendarId, a.id);
          return true;
        },
        calendarInviteAttendees: async (_r, a, ctx) => (await must(a.calendarId, ctx), provider.inviteAttendees(a.calendarId, a.id, a.emails)),
      },
      CalendarCalendar: { events: (c, a) => provider.listEvents(c.id, { from: a.from, to: a.to }) },
      CalendarEvent: { id: (e) => `${e.calendarId}|${e.id}` },
    };
  },

  access: {
    'Query.calendarCapabilities': 'cap-nextcloud',
    'Query.calendarCalendars': 'cap-nextcloud',
    'Query.calendarCalendar': 'cap-nextcloud',
    'Query.calendarEvent': 'cap-nextcloud',
    'Mutation.calendarCreateEvent': 'cap-nextcloud',
    'Mutation.calendarUpdateEvent': 'cap-nextcloud',
    'Mutation.calendarDeleteEvent': 'cap-nextcloud',
    'Mutation.calendarInviteAttendees': 'cap-nextcloud',
    'Node.CalendarCalendar': 'cap-nextcloud', // same grant as reading it by query
    'Node.CalendarEvent': 'cap-nextcloud', // same grant as reading it by query
  },

  nodes: {
    CalendarCalendar: {
      prefix: 'calendar.calendar',
      load: async (localId, { provider, ctx }) => {
        const c = await provider.getCalendar(localId).catch(nullIfMissing);
        return c && visible(c, ctx?.viewer) ? c : null;
      },
    },
    CalendarEvent: {
      prefix: 'calendar.event',
      load: async (localId, { provider, ctx }) => {
        const { calendarId, eventId } = split(localId);
        const c = await provider.getCalendar(calendarId).catch(nullIfMissing);
        if (!c || !visible(c, ctx?.viewer)) return null;
        return provider.getEvent(calendarId, eventId).catch(nullIfMissing);
      },
    },
  },
};
