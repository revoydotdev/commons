import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(testDir, '../../..');

const FILES = {
  threadView: 'src/components/webmail/ThreadView.jsx',
  composeModal: 'src/components/webmail/ComposeModal.jsx',
  adminWebmail: 'src/pages/AdminWebmail.jsx',
  accountSettings: 'src/pages/AccountSettings.jsx',
};

const FORBIDDEN_TOKENS = [
  ['la', 'bor', 'tech', 'research', 'network'].join(''),
  ['la', 'bor', 'tech'].join(''),
  ['l', 't', 'r', 'n'].join(''),
  ['he', 'ph', 'aes', 'tus'].join(''),
  ['l', 't', '-', 'ad', 'min', 's'].join(''),
  ['l', 't', '-', 'mem', 'ber', 's'].join(''),
  ['wf6', 'f7v7', 'v'].join(''),
  ['pfyi', '7ngz', 'd5dw', 'npl'].join(''),
  ['no', 'co', 'db', '-pat', 'ch-ee'].join(''),
  ['se', 'da', '-de', 'sign'].join(''),
  ['se', 'da', '-lo', 'go'].join(''),
];

const PRIVATE_IP_PATTERN = new RegExp(
  `(?:${['192', '168'].join('\\.')}\\.|${['100', '64'].join('\\.')}\\.)\\d{1,3}`,
);
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const ALLOWED_EMAIL_SUFFIXES = ['example.org', 'example.com'];

async function readSource(relativePath) {
  return readFile(path.join(webRoot, relativePath), 'utf8');
}

test('all four admin webmail and account JSX files exist', async () => {
  for (const relativePath of Object.values(FILES)) {
    await access(path.join(webRoot, relativePath));
  }
});

test('webmail and account JSX files use --ph-* design tokens', async () => {
  for (const relativePath of Object.values(FILES)) {
    const source = await readSource(relativePath);
    assert.match(source, /--ph-[a-z0-9-]+/i, `${relativePath} should reference --ph-* tokens`);
  }
});

test('ThreadView renders relay badge and posts inline replies', async () => {
  const source = await readSource(FILES.threadView);
  assert.match(source, /reply\+/);
  assert.match(source, /\/api\/webmail\/threads\//);
  assert.match(source, /\/reply/);
  assert.match(source, /method:\s*'POST'/);
});

test('ComposeModal selects signatures and saves drafts', async () => {
  const source = await readSource(FILES.composeModal);
  assert.match(source, /<select/);
  assert.match(source, /signature/i);
  assert.match(source, /\/api\/webmail\/drafts/);
  assert.match(source, /method:\s*'POST'/);
});

test('AdminWebmail loads the inbox and mounts ThreadView and ComposeModal', async () => {
  const source = await readSource(FILES.adminWebmail);
  assert.match(source, /\/api\/webmail\/inbox/);
  assert.match(source, /ThreadView/);
  assert.match(source, /ComposeModal/);
});

test('AccountSettings reads session status and renders capability badges', async () => {
  const source = await readSource(FILES.accountSettings);
  assert.match(source, /\/api\/auth\/session/);
  assert.match(source, /capabilit/i);
  assert.match(source, /ph-badge/);
});

test('webmail and account sources contain zero proprietary strings, IPs, or real emails', async () => {
  const paths = [...Object.values(FILES), path.relative(webRoot, fileURLToPath(import.meta.url))];
  for (const relativePath of paths) {
    const text = await readSource(relativePath);
    const lowerName = relativePath.toLowerCase();
    const lowerText = text.toLowerCase();

    for (const token of FORBIDDEN_TOKENS) {
      assert.ok(!lowerName.includes(token), `${relativePath} filename contains a prohibited token`);
      assert.ok(!lowerText.includes(token), `${relativePath} contains a prohibited token`);
    }

    assert.equal(
      text.match(PRIVATE_IP_PATTERN),
      null,
      `${relativePath} contains a private-range address`,
    );

    for (const email of text.match(EMAIL_PATTERN) ?? []) {
      const lowerEmail = email.toLowerCase();
      assert.ok(
        ALLOWED_EMAIL_SUFFIXES.some((suffix) => lowerEmail.endsWith(`@${suffix}`)),
        `${relativePath} contains a non-placeholder email address: ${email}`,
      );
    }
  }
});
