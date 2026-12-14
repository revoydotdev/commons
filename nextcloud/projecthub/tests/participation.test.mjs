// "I'd Like to Participate" backend: static checks over the PHP source, plus the pure
// portal-reply mapping run under php or the php:8.3-cli-alpine image.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const routes = read('appinfo/routes.php');
const ctrl = read('lib/Controller/ProjectController.php');
const svc = read('lib/Service/MembersService.php');

function methodBody(src, name) {
  const start = src.search(new RegExp(`function ${name}\\(`));
  assert.ok(start >= 0, `method ${name} not found`);
  const rest = src.slice(start + 1);
  const next = rest.search(/\n    (?:#\[[^\n]*\]\s*\n\s*)*(?:public|private|protected) function /);
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}

test('routes: status GET, request POST, step-back POST, all with a numeric id', () => {
  assert.match(routes, /'name' => 'project#participationStatus', 'url' => '\/api\/p\/\{id\}\/participation', 'verb' => 'GET',\s*'requirements' => \['id' => '\\d\+'\]/);
  assert.match(routes, /'name' => 'project#participationRequest', 'url' => '\/api\/p\/\{id\}\/participation', 'verb' => 'POST',\s*'requirements' => \['id' => '\\d\+'\]/);
  assert.match(routes, /'name' => 'project#participationStepBack', 'url' => '\/api\/p\/\{id\}\/participation\/step-back', 'verb' => 'POST',\s*'requirements' => \['id' => '\\d\+'\]/);
});

test('every action gates on project membership before calling the portal', () => {
  const ctx = methodBody(ctrl, 'participationContext');
  assert.ok(ctx.indexOf('->requireMember(') >= 0);
  for (const name of ['participationStatus', 'participationRequest', 'participationStepBack']) {
    const body = methodBody(ctrl, name);
    const gate = body.indexOf('$this->participationContext(');
    const call = body.indexOf('$this->callParticipation(');
    assert.ok(gate >= 0 && call > gate, `${name} must resolve the context first`);
    // The mutating actions keep Nextcloud's CSRF check (no NoCSRFRequired).
    const head = ctrl.slice(Math.max(0, ctrl.indexOf(`function ${name}(`) - 120), ctrl.indexOf(`function ${name}(`));
    assert.doesNotMatch(head, /NoCSRFRequired/);
  }
});

test('request is for observers only; step-back refuses chairs before any portal call', () => {
  assert.match(methodBody(ctrl, 'participationRequest'), /TIER_OBSERVER/);
  const sb = methodBody(ctrl, 'participationStepBack');
  const chair = sb.indexOf('TIER_CHAIR');
  assert.ok(chair >= 0 && chair < sb.indexOf('callParticipation('));
  assert.match(sb, /Ask an admin/);
});

test('portal call reuses the shared secret, never logs request options, allows loopback', () => {
  const body = methodBody(svc, 'participation');
  assert.match(body, /'X-ProjectHub-Secret' => \$secret/);
  assert.match(body, /\/api\/internal\/projecthub\/participation\/' \. \$action/);
  assert.match(body, /'allow_local_address' => true/);
  assert.doesNotMatch(body, /logger->[a-z]+\([^;]*\$options/);
});

function runPhp() {
  let r = spawnSync('php', ['tests/php/participation-harness.php'], { cwd: root, encoding: 'utf8' });
  if (r.error) {
    r = spawnSync('docker', ['run', '--rm', '-v', `${root}:/app`, '-w', '/app', 'php:8.3-cli-alpine', 'php', 'tests/php/participation-harness.php'], { encoding: 'utf8' });
  }
  if (r.error || r.status !== 0) return null;
  return JSON.parse(r.stdout);
}
const out = runPhp();
const opts = { skip: out === null ? 'no php or docker php image available' : false };

test('portal replies: success passes through, member-facing 4xx keep their message, the rest is 502', opts, () => {
  assert.deepEqual(out.ok, { ok: { status: 'pending', created: true } });
  assert.deepEqual(out.chair, { error: "Chairs can't step back from here. Ask an admin to change your role.", code: 409 });
  assert.deepEqual(out.secret, { error: 'Unexpected portal response.', code: 502 });
  assert.deepEqual(out.server, { error: 'Unexpected portal response.', code: 502 });
  assert.deepEqual(out.garbage, { error: 'Unexpected portal response.', code: 502 });
});
