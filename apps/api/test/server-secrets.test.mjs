// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Plinth contributors

import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSecretsFromEnv } from '../src/server.mjs';

test('secrets load from env and reject malformed node tokens', async () => {
  const s = await loadSecretsFromEnv({
    PLINTH_ADMIN_TOKEN: ' admin-secret ',
    PLINTH_COMPUTE_NODE_TOKENS: '{"node-a":"0123456789abcdef"}',
  });
  assert.equal(s.adminToken, 'admin-secret');
  assert.equal(s.computeServiceToken, null);
  assert.deepEqual(s.nodeTokens, { 'node-a': '0123456789abcdef' });
  await assert.rejects(() => loadSecretsFromEnv({ PLINTH_COMPUTE_NODE_TOKENS: '{"node-a":"short"}' }), /16\+ characters/);
  await assert.rejects(() => loadSecretsFromEnv({ PLINTH_COMPUTE_NODE_TOKENS: '[]' }), /JSON object/);
});
