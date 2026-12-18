// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * learning/v1: courses that learners can browse, join and finish.
 *
 * A provider exposes a `learning` service with these async methods:
 *
 *   capabilities()                         -> Capabilities
 *   listCourses({ visibleOnly?, limit?, offset? }) -> { courses: Course[], total }
 *   getCourse(courseId)                    -> Course           (throws not_found)
 *   enrol(courseId, learner)               -> Enrolment        (idempotent)
 *   unenrol(courseId, learner)             -> void             (idempotent)
 *   listEnrolments(learner)                -> string[]         (course ids)
 *   completionState(courseId, learner)     -> CompletionState  (throws not_enrolled)
 *   exportCourse(courseId, { format })     -> CourseExport     (needs capabilities().export)
 *   setGuestPreview(courseId, enabled)     -> Course           (needs capabilities().setGuestPreview)
 *
 * `learner` is the member's directory uid (the same string the identity provider
 * signs them in with). A provider never invents an account: a uid the upstream
 * does not know is `not_found`.
 *
 * Course:     { id, shortName, title, summary, visible, guestPreview, selfEnrolment, completionEnabled }
 * Enrolment:  { courseId, learner, enrolled: true }
 * CompletionState: { courseId, learner, complete: boolean|null, activities: Activity[] }
 *   `complete` is null when the course has no completion tracking: unknown is not
 *   "not complete".
 * Activity:   { id, type, state: 'complete'|'incomplete'|'failed', completedAt: string|null }
 * CourseExport: { format: 'mbz', filename, path }
 *
 * `guestPreview` means anonymous visitors can read the course without enrolling.
 * Reading it is mandatory; changing it is optional (`setGuestPreview`).
 *
 * Optional behaviour is declared in `capabilities()`; a provider must refuse an
 * unsupported call with LearningError('unsupported') and a reason in
 * `capabilities().unsupported[key]`. It must not pretend to succeed.
 */

export const INTERFACE_ID = 'learning/v1';

export const CAPABILITY_KEYS = Object.freeze(['export', 'setGuestPreview']);
export const EXPORT_FORMATS = Object.freeze(['mbz']);
export const ACTIVITY_STATES = Object.freeze(['complete', 'incomplete', 'failed']);

export class LearningError extends Error {
  /** @param {'validation'|'not_found'|'not_enrolled'|'unsupported'|'upstream'} code */
  constructor(code, message, details) {
    super(message);
    this.name = 'LearningError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const LEARNING_METHODS = Object.freeze([
  'capabilities',
  'listCourses',
  'getCourse',
  'enrol',
  'unenrol',
  'listEnrolments',
  'completionState',
  'exportCourse',
  'setGuestPreview',
]);

export function assertLearningService(service) {
  for (const m of LEARNING_METHODS) {
    if (typeof service?.[m] !== 'function') throw new TypeError(`learning/v1 service is missing ${m}()`);
  }
  return service;
}

export function requireId(value, what = 'course id') {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (!s) throw new LearningError('validation', `${what} is required`);
  return s;
}

export function requireLearner(value) {
  if (typeof value !== 'string' || !value.trim()) throw new LearningError('validation', 'learner must be a non-empty uid string');
  return value.trim();
}

/** Apply listCourses options to an already-fetched array. */
export function pageCourses(all, { visibleOnly = false, limit, offset = 0 } = {}) {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new LearningError('validation', 'limit must be a positive integer');
  if (!Number.isInteger(offset) || offset < 0) throw new LearningError('validation', 'offset must be a non-negative integer');
  const rows = visibleOnly ? all.filter((c) => c.visible) : all;
  return { courses: rows.slice(offset, limit === undefined ? undefined : offset + limit), total: rows.length };
}
