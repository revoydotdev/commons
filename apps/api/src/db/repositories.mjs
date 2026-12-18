// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Parameterized PostgreSQL repositories aligned with
 * `apps/api/migrations/001_baseline_schema.sql`.
 */

function rowsOf(result) {
  return Array.isArray(result?.rows) ? result.rows : [];
}

function firstRow(result) {
  return rowsOf(result)[0] ?? null;
}

function jsonParam(value) {
  return JSON.stringify(value ?? {});
}

export function createRepositories(pool) {
  if (!pool || typeof pool.query !== 'function') {
    throw new TypeError('createRepositories requires a pool with a query method');
  }

  async function query(sql, params = []) {
    return pool.query(sql, params);
  }

  async function all(sql, params = []) {
    return rowsOf(await query(sql, params));
  }

  async function one(sql, params = []) {
    return firstRow(await query(sql, params));
  }

  const memberships = {
    async create({
      id,
      email,
      username = null,
      displayName,
      bio = '',
      status = 'pending',
      approvedAt = null,
      approvedBy = null,
    } = {}) {
      return one(
        `INSERT INTO memberships
           (id, email, username, display_name, bio, status, approved_at, approved_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [id, email, username, displayName, bio, status, approvedAt, approvedBy],
      );
    },

    async findById(id) {
      return one('SELECT * FROM memberships WHERE id = $1', [id]);
    },

    async findByEmail(email) {
      return one('SELECT * FROM memberships WHERE email = $1', [email]);
    },

    async findByUsername(username) {
      return one('SELECT * FROM memberships WHERE username = $1', [username]);
    },

    async list({ status = null, limit = 100, offset = 0 } = {}) {
      return all(
        `SELECT * FROM memberships
         WHERE ($1::text IS NULL OR status = $1)
         ORDER BY created_at ASC, id ASC
         LIMIT $2 OFFSET $3`,
        [status, limit, offset],
      );
    },

    async updateStatus(id, status, { approvedBy = null } = {}) {
      return one(
        `UPDATE memberships
         SET status = $2,
             approved_at = CASE WHEN $2 = 'approved' THEN NOW() ELSE approved_at END,
             approved_by = CASE WHEN $2 = 'approved' THEN $3 ELSE approved_by END
         WHERE id = $1
         RETURNING *`,
        [id, status, approvedBy],
      );
    },

    async approve(id, approvedBy) {
      return one(
        `UPDATE memberships
         SET status = 'approved', approved_at = NOW(), approved_by = $2
         WHERE id = $1
         RETURNING *`,
        [id, approvedBy],
      );
    },

    async getProfile(username) {
      return one('SELECT * FROM member_profiles WHERE username = $1', [username]);
    },

    async saveProfile({
      username,
      displayName,
      affiliation = '',
      bio = '',
      publicFields = {},
    } = {}) {
      return one(
        `INSERT INTO member_profiles
           (username, display_name, affiliation, bio, public_fields, updated_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, NOW())
         ON CONFLICT (username) DO UPDATE
           SET display_name = EXCLUDED.display_name,
               affiliation = EXCLUDED.affiliation,
               bio = EXCLUDED.bio,
               public_fields = EXCLUDED.public_fields,
               updated_at = NOW()
         RETURNING *`,
        [username, displayName, affiliation, bio, jsonParam(publicFields)],
      );
    },
  };

  const cmsBlocks = {
    async get(key) {
      return one('SELECT * FROM site_content_blocks WHERE key = $1', [key]);
    },

    async list(pageSlug = null) {
      return all(
        `SELECT * FROM site_content_blocks
         WHERE ($1::text IS NULL OR page_slug = $1)
         ORDER BY page_slug ASC, key ASC`,
        [pageSlug],
      );
    },

    async upsert({
      key,
      pageSlug,
      liveHtml = '',
      draftHtml = '',
      updatedBy = 'system',
    } = {}) {
      return one(
        `INSERT INTO site_content_blocks
           (key, page_slug, live_html, draft_html, updated_at, updated_by)
         VALUES ($1, $2, $3, $4, NOW(), $5)
         ON CONFLICT (key) DO UPDATE
           SET page_slug = EXCLUDED.page_slug,
               live_html = EXCLUDED.live_html,
               draft_html = EXCLUDED.draft_html,
               updated_at = NOW(),
               updated_by = EXCLUDED.updated_by
         RETURNING *`,
        [key, pageSlug, liveHtml, draftHtml, updatedBy],
      );
    },

    async saveDraft(key, draftHtml, updatedBy = 'system') {
      return one(
        `UPDATE site_content_blocks
         SET draft_html = $2, updated_at = NOW(), updated_by = $3
         WHERE key = $1
         RETURNING *`,
        [key, draftHtml, updatedBy],
      );
    },

    async publish(key, actor) {
      const block = await one(
        `UPDATE site_content_blocks
         SET live_html = draft_html, updated_at = NOW(), updated_by = $2
         WHERE key = $1
         RETURNING *`,
        [key, actor],
      );
      if (!block) return { block: null, revision: null };

      const revision = await one(
        `INSERT INTO site_content_revisions (block_key, version, html, actor)
         VALUES (
           $1,
           (SELECT COALESCE(MAX(version), 0) + 1
              FROM site_content_revisions
             WHERE block_key = $1),
           $2,
           $3
         )
         RETURNING *`,
        [key, block.live_html, actor],
      );
      return { block, revision };
    },

    async listRevisions(blockKey) {
      return all(
        `SELECT * FROM site_content_revisions
         WHERE block_key = $1
         ORDER BY version DESC`,
        [blockKey],
      );
    },
  };

  const durableJobs = {
    async enqueue({
      id,
      type,
      payload = {},
      maxAttempts = 3,
      status = 'pending',
    } = {}) {
      return one(
        `INSERT INTO durable_jobs
           (id, type, payload, status, max_attempts)
         VALUES ($1, $2, $3::jsonb, $4, $5)
         RETURNING *`,
        [id, type, jsonParam(payload), status, maxAttempts],
      );
    },

    async get(id) {
      return one('SELECT * FROM durable_jobs WHERE id = $1', [id]);
    },

    async leaseNext({ owner, leaseMs = 30000 } = {}) {
      return one(
        `WITH candidate AS (
           SELECT id FROM durable_jobs
           WHERE status IN ('pending', 'leased')
             AND (
               status = 'pending'
               OR lease_expires_at IS NULL
               OR lease_expires_at <= NOW()
             )
           ORDER BY created_at ASC, id ASC
           FOR UPDATE SKIP LOCKED
           LIMIT 1
         )
         UPDATE durable_jobs AS j
         SET status = 'leased',
             lease_owner = $1,
             lease_expires_at = NOW() + ($2::integer * INTERVAL '1 millisecond'),
             attempts = j.attempts + 1
         FROM candidate
         WHERE j.id = candidate.id
         RETURNING j.*`,
        [owner, leaseMs],
      );
    },

    async complete(id, owner = null) {
      return one(
        `UPDATE durable_jobs
         SET status = 'completed',
             completed_at = NOW(),
             lease_owner = NULL,
             lease_expires_at = NULL,
             last_error = NULL
         WHERE id = $1
           AND ($2::text IS NULL OR lease_owner = $2)
         RETURNING *`,
        [id, owner],
      );
    },

    async fail(id, error, { owner = null } = {}) {
      return one(
        `UPDATE durable_jobs
         SET status = CASE
               WHEN attempts >= max_attempts THEN 'dead_letter'
               ELSE 'pending'
             END,
             last_error = $2,
             lease_owner = NULL,
             lease_expires_at = NULL,
             completed_at = CASE
               WHEN attempts >= max_attempts THEN NOW()
               ELSE completed_at
             END
         WHERE id = $1
           AND ($3::text IS NULL OR lease_owner = $3)
         RETURNING *`,
        [id, error instanceof Error ? error.message : String(error ?? ''), owner],
      );
    },

    async deadLetter(id, error) {
      return one(
        `UPDATE durable_jobs
         SET status = 'dead_letter',
             last_error = $2,
             lease_owner = NULL,
             lease_expires_at = NULL,
             completed_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [id, error instanceof Error ? error.message : String(error ?? '')],
      );
    },

    async list({ status = null, limit = 100, offset = 0 } = {}) {
      return all(
        `SELECT * FROM durable_jobs
         WHERE ($1::text IS NULL OR status = $1)
         ORDER BY created_at ASC, id ASC
         LIMIT $2 OFFSET $3`,
        [status, limit, offset],
      );
    },
  };

  const auditLog = {
    async append({
      idempotencyKey,
      commandType,
      actor,
      payload = {},
    } = {}) {
      return one(
        `INSERT INTO audit_log
           (idempotency_key, command_type, actor, payload)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING *`,
        [idempotencyKey, commandType, actor, jsonParam(payload)],
      );
    },

    async findByKey(idempotencyKey) {
      return one(
        'SELECT * FROM audit_log WHERE idempotency_key = $1',
        [idempotencyKey],
      );
    },

    async list({ commandType = null, actor = null, limit = 100, offset = 0 } = {}) {
      return all(
        `SELECT * FROM audit_log
         WHERE ($1::text IS NULL OR command_type = $1)
           AND ($2::text IS NULL OR actor = $2)
         ORDER BY id DESC
         LIMIT $3 OFFSET $4`,
        [commandType, actor, limit, offset],
      );
    },
  };

  const webmail = {
    async insertInboxMessage({
      id,
      mailbox,
      sender,
      subject,
      bodyText = '',
      receivedAt = null,
    } = {}) {
      return one(
        `INSERT INTO email_inbox
           (id, mailbox, sender, subject, body_text, received_at)
         VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, NOW()))
         RETURNING *`,
        [id, mailbox, sender, subject, bodyText, receivedAt],
      );
    },

    async getInboxMessage(id) {
      return one('SELECT * FROM email_inbox WHERE id = $1', [id]);
    },

    async listInbox(mailbox = null, { limit = 100, offset = 0 } = {}) {
      return all(
        `SELECT * FROM email_inbox
         WHERE ($1::text IS NULL OR mailbox = $1)
         ORDER BY received_at DESC, id DESC
         LIMIT $2 OFFSET $3`,
        [mailbox, limit, offset],
      );
    },

    async createThread({ token, inboxId, mailbox } = {}) {
      return one(
        `INSERT INTO email_relay_threads (token, inbox_id, mailbox)
         VALUES ($1, $2, $3)
         RETURNING *`,
        [token, inboxId, mailbox],
      );
    },

    async getThread(token) {
      return one(
        `SELECT t.token,
                t.inbox_id,
                t.mailbox,
                t.created_at AS thread_created_at,
                i.sender,
                i.subject,
                i.body_text,
                i.received_at
         FROM email_relay_threads AS t
         JOIN email_inbox AS i ON i.id = t.inbox_id
         WHERE t.token = $1`,
        [token],
      );
    },

    async listThreads(mailbox = null) {
      return all(
        `SELECT t.token,
                t.inbox_id,
                t.mailbox,
                t.created_at AS thread_created_at,
                i.sender,
                i.subject,
                i.received_at
         FROM email_relay_threads AS t
         JOIN email_inbox AS i ON i.id = t.inbox_id
         WHERE ($1::text IS NULL OR t.mailbox = $1)
         ORDER BY t.created_at DESC`,
        [mailbox],
      );
    },
  };

  return { memberships, cmsBlocks, durableJobs, auditLog, webmail };
}

export default createRepositories;
