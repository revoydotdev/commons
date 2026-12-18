#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

// The component tests in nextcloud/projecthub/src/**/*.test.js import vitest
// and need a Vite/Vue toolchain, so they cannot run under plain `node --test`.
// This wrapper runs them with the project's own vitest and says so if the
// project's dependencies have not been installed.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'nextcloud', 'projecthub');
if (!existsSync(path.join(dir, 'node_modules', '.bin', 'vitest'))) {
  console.error(
    'test:projecthub needs the ProjectHub toolchain (vitest, Vue, Vite), which is not\n' +
      'installed. Run once:\n  npm --prefix nextcloud/projecthub ci\nthen retry.',
  );
  process.exit(1);
}
const r = spawnSync('npx', ['vitest', 'run', ...process.argv.slice(2)], { cwd: dir, stdio: 'inherit' });
process.exit(r.status ?? 1);
