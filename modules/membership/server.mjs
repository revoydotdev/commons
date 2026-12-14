/**
 * Membership module: application intake, approval, identity provisioning,
 * durable provisioning hand-off, and audit via the command bus.
 * @license AGPL-3.0-or-later
 */

import { randomUUID } from 'node:crypto';

const DEFAULT_MEMBER_GROUP = 'org-members';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function fail(message, code, status) {
  const error = new Error(message);
  error.code = code;
  if (status !== undefined) error.status = status;
  return error;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function normalizeActor(actor) {
  if (typeof actor === 'string' && actor.trim()) return actor.trim();
  if (actor !== null && typeof actor === 'object') {
    for (const key of ['username', 'email', 'id', 'name']) {
      if (isNonEmptyString(actor[key])) return actor[key].trim();
    }
  }
  return 'system';
}

function deriveUsername(email, displayName) {
  const local = email.split('@')[0] ?? '';
  let base = local
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '');
  if (!base) {
    const fallback = typeof displayName === 'string' ? displayName : '';
    base = fallback
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^[-._]+|[-._]+$/g, '');
  }
  return base || 'member';
}

function uniqueUsername(preferred, taken) {
  let candidate = preferred;
  let suffix = 2;
  while (taken.has(candidate)) {
    candidate = `${preferred}-${suffix}`;
    suffix += 1;
  }
  taken.add(candidate);
  return candidate;
}

/**
 * Create the membership module.
 * @param {{
 *   identity: { provisionUser: Function, listMembers?: Function },
 *   jobs: { enqueue: Function },
 *   commands: { execute: Function, auditLog?: Function },
 *   memberGroup?: string
 * }} deps
 * @returns {{
 *   apply: (input: { email: string, displayName?: string, bio?: string }) => object,
 *   approve: (id: string, actor: unknown) => object,
 *   listApplications: () => object[],
 *   listMembers: () => object[]
 * }}
 */
export function createMembershipModule({ identity, jobs, commands, memberGroup } = {}) {
  if (!identity || typeof identity.provisionUser !== 'function') {
    throw new TypeError('createMembershipModule requires identity.provisionUser');
  }
  if (!jobs || typeof jobs.enqueue !== 'function') {
    throw new TypeError('createMembershipModule requires jobs.enqueue');
  }
  if (!commands || typeof commands.execute !== 'function') {
    throw new TypeError('createMembershipModule requires commands.execute');
  }

  const groups = [isNonEmptyString(memberGroup) ? memberGroup.trim() : DEFAULT_MEMBER_GROUP];
  const applications = [];
  const applicationsById = new Map();
  const approvalResults = new Map();

  function findById(id) {
    return typeof id === 'string' ? applicationsById.get(id) : undefined;
  }

  function existingForEmail(email) {
    return applications.find((app) => app.email === email && app.status !== 'rejected');
  }

  function takenUsernames() {
    const taken = new Set();
    for (const app of applications) {
      if (isNonEmptyString(app.username)) taken.add(app.username);
    }
    if (typeof identity.listMembers === 'function') {
      let members = [];
      try {
        members = identity.listMembers() ?? [];
      } catch {
        members = [];
      }
      if (Array.isArray(members)) {
        for (const member of members) {
          if (member && isNonEmptyString(member.username)) taken.add(member.username);
        }
      }
    }
    return taken;
  }

  function apply(input) {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      throw fail('application must be an object', 'INVALID_INPUT', 400);
    }
    const email = normalizeEmail(input.email);
    if (!EMAIL_PATTERN.test(email)) {
      throw fail('a valid email address is required', 'INVALID_EMAIL', 400);
    }
    const displayName =
      input.displayName === undefined || input.displayName === null
        ? ''
        : typeof input.displayName === 'string'
          ? input.displayName.trim()
          : null;
    if (displayName === null) {
      throw fail('displayName must be a string', 'INVALID_DISPLAY_NAME', 400);
    }
    if (input.bio !== undefined && input.bio !== null && typeof input.bio !== 'string') {
      throw fail('bio must be a string', 'INVALID_BIO', 400);
    }
    const bio = typeof input.bio === 'string' ? input.bio.trim() : '';

    if (existingForEmail(email)) {
      throw fail('an application for this email already exists', 'APPLICATION_EXISTS', 409);
    }

    const now = new Date().toISOString();
    const preferredUsername = deriveUsername(email, displayName);
    const username = uniqueUsername(preferredUsername, takenUsernames());
    const application = {
      id: `app-${randomUUID()}`,
      email,
      displayName,
      bio,
      username,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
      decidedAt: null,
      decidedBy: null,
    };
    applications.push(application);
    applicationsById.set(application.id, application);
    return clone(application);
  }

  function approve(id, actor) {
    const application = findById(id);
    if (!application) {
      throw fail('membership application not found', 'APPLICATION_NOT_FOUND', 404);
    }

    const normalizedActor = normalizeActor(actor);
    const idempotencyKey = `membership:approve:${application.id}`;
    const command = {
      idempotencyKey,
      type: 'membership.application.approved',
      actor: normalizedActor,
      payload: {
        applicationId: application.id,
        email: application.email,
        displayName: application.displayName,
      },
    };

    const result = commands.execute(command, () => {
      if (application.status === 'approved') {
        const prior = approvalResults.get(application.id);
        return prior ?? clone(application);
      }
      if (application.status !== 'pending') {
        throw fail('membership application is not pending', 'APPLICATION_NOT_PENDING', 409);
      }

      const taken = takenUsernames();
      taken.delete(application.username);
      const username = uniqueUsername(application.username || deriveUsername(application.email, application.displayName), taken);
      const profile = {
        username,
        email: application.email,
        displayName: application.displayName || username,
        groups: [...groups],
      };

      const provisioned = identity.provisionUser(profile);
      const enqueued = jobs.enqueue('user.provisioned', {
        applicationId: application.id,
        username,
        email: profile.email,
        displayName: profile.displayName,
        groups: [...groups],
      });

      const now = new Date().toISOString();
      application.username = username;
      application.status = 'approved';
      application.updatedAt = now;
      application.decidedAt = now;
      application.decidedBy = normalizedActor;

      const member =
        provisioned && typeof provisioned === 'object'
          ? provisioned
          : {
              username,
              email: profile.email,
              displayName: profile.displayName,
              groups: [...groups],
            };

      const outcome = {
        ...clone(application),
        application: clone(application),
        member: clone(member),
        job: clone(enqueued),
      };
      approvalResults.set(application.id, outcome);
      return outcome;
    });

    return clone(result);
  }

  function listApplications() {
    return applications.map((application) => clone(application));
  }

  function listMembers() {
    if (typeof identity.listMembers === 'function') {
      const members = identity.listMembers();
      return Array.isArray(members) ? clone(members) : [];
    }
    return applications
      .filter((application) => application.status === 'approved')
      .map((application) => clone({
        username: application.username,
        email: application.email,
        displayName: application.displayName || application.username,
        groups: [...groups],
        active: true,
      }));
  }

  return {
    apply,
    approve,
    listApplications,
    listMembers,
  };
}

export default createMembershipModule;
