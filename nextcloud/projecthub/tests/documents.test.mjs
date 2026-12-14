// M2 Office documents. Behaviour comes from tests/php/documents-harness.php, which
// runs the real DocumentsService/DocumentsController against fakes. php is not
// installed on the workstation, so it runs through `docker run php:8.3-cli` when
// php is missing (tests fail loudly if neither exists).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const appDir = new URL('../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

function runHarness() {
  const hasPhp = spawnSync('php', ['-v']).status === 0;
  const [cmd, args] = hasPhp
    ? ['php', ['tests/php/documents-harness.php']]
    : ['docker', ['run', '--rm', '-v', `${appDir}:/a:ro`, 'php:8.3-cli', 'php', '/a/tests/php/documents-harness.php']];
  return JSON.parse(execFileSync(cmd, args, { cwd: appDir, encoding: 'utf8' }));
}
const r = runHarness();

test('name sanitising', () => {
  assert.deepEqual(r.sanitize, ['a b c', 'Untitled document', 'x', 'Untitled presentation', 100, 'Budget']);
  assert.equal(r.default_docx, 'Untitled document.docx');
  assert.equal(r.default_xlsx, 'Untitled spreadsheet.xlsx');
  assert.equal(r.default_pptx, 'Untitled presentation.pptx');
  assert.equal(r.default_odg, 'Untitled drawing.odg');
  assert.equal(r.default_md, 'Untitled note.md');
  assert.equal(r.default_txt, 'Untitled text file.txt');
});

test('creates in <GroupFolder> with the Files viewer URL', () => {
  assert.equal(r.create.path, '/Team/Agenda.docx');
  assert.deepEqual(r.create.created, ['/Team/Agenda.docx']);
  assert.equal(r.create.url, '/apps/files/files/77?dir=%2FTeam&openfile=true');
});

test('drawing uses the Office template path; md/txt are plain files without Office', () => {
  assert.deepEqual(r.odg, ['Map.odg', ['/Team/Map.odg']]);
  assert.deepEqual(r.md_no_office, ['Notes.md', 'md', [], ['Notes.md']]);
  assert.equal(r.txt_no_office, 'Todo.txt');
  assert.equal(r.docx_no_office, 'office_unavailable');
  assert.equal(r.md_readonly, 'forbidden');
  assert.deepEqual(r.type_for_mime, ['odg', 'md', 'docx']);
});

test('name collisions get a numeric suffix', () => {
  assert.equal(r.collision, 'Agenda (2).docx');
  assert.equal(r.collision3, 'Agenda (3).docx');
});

test('service error branches', () => {
  assert.equal(r.invalid_type, 'invalid_type');
  assert.equal(r.richdocuments_disabled, 'office_unavailable');
  assert.equal(r.no_wopi, 'office_unavailable');
  assert.equal(r.no_group_folder, 'no_folder');
  assert.equal(r.shadowed_mount, 'no_folder');
  assert.equal(r.readonly_no_documents, 'forbidden');
  assert.equal(r.template_denied, 'forbidden');
  assert.equal(r.docs_is_file, 'ok');
});

test('Create New File in Files - Folders creates in the folder being shown', () => {
  assert.deepEqual(r.subdir_docx, {
    path: '/Team/Docs/Minutes.docx',
    url: '/apps/files/files/' + r.subdir_docx.url.split('/files/files/')[1].split('?')[0] + '?dir=%2FTeam%2FDocs&openfile=true',
    created: ['/Team/Docs/Minutes.docx'],
    inDocs: true,
  });
  assert.match(r.subdir_docx.url, /\?dir=%2FTeam%2FDocs&openfile=true$/);
  assert.deepEqual(r.subdir_md_new, { path: '/Team/New/Deeper/Notes.md', made: true });
  assert.deepEqual(r.subdir_bad, ['invalid_dir', 'invalid_dir', 'invalid_dir', 'invalid_dir', 'invalid_dir']);
  assert.equal(r.subdir_is_file, 'invalid_dir');
});

test('0-byte file is filled from the richdocuments template, or removed', () => {
  assert.equal(r.zero_fallback_ok, 'Zero.docx');
  assert.equal(r.zero_fallback_size, 6);
  assert.equal(r.zero_fallback_missing_template, 'office_unavailable');
  assert.equal(r.zero_fallback_deleted, true);
});

test('explorer meta: mount name only; no_folder for outsiders', () => {
  assert.deepEqual(r.explorer, { mount: 'Team' });
  assert.equal(r.explorer_no_folder, 'no_folder');
  assert.equal(r.explorer_shadowed, 'no_folder');
  assert.deepEqual(r.ctl_nonmember_explorer, [404, 0]);
  assert.deepEqual(r.ctl_ok, [201, 200, 200]);
});

test('controller: non-member 404 without touching the service; anon 401', () => {
  assert.deepEqual(r.ctl_nonmember_create, [404, 0]);
  assert.deepEqual(r.ctl_nonmember_index, [404, 0]);
  assert.equal(r.ctl_anon, 401);
  });

test('controller maps error codes to statuses', () => {
  assert.deepEqual(r.ctl_forbidden, [403, 'forbidden']);
  assert.deepEqual(r.ctl_office_unavailable, [503, 'office_unavailable']);
  assert.deepEqual(r.ctl_invalid_name, [400, 'invalid_name']);
  assert.deepEqual(r.ctl_invalid_type, [400, 'invalid_type']);
  assert.deepEqual(r.ctl_no_folder, [404, 'no_folder']);
  assert.deepEqual(r.ctl_create_failed, [500, 'create_failed']);
});

test('routes: append-only Documents block, id constrained, POST keeps CSRF', () => {
  const routes = read('appinfo/routes.php');
  assert.match(routes, /'name' => 'documents#index', 'url' => '\/p\/\{id\}\/documents', 'verb' => 'GET'/);
  assert.match(routes, /'name' => 'documents#create', 'url' => '\/p\/\{id\}\/documents', 'verb' => 'POST'/);
  assert.match(routes, /'name' => 'documents#explorer', 'url' => '\/p\/\{id\}\/explorer'/);
  assert.match(routes, /'name' => 'project#data'/);
  const ctl = read('lib/Controller/DocumentsController.php');
  const create = ctl.slice(ctl.indexOf('public function create('), ctl.indexOf('public function explorer('));
  assert.doesNotMatch(create, /NoCSRFRequired/);
  assert.doesNotMatch(ctl.slice(ctl.indexOf('public function explorer('), ctl.indexOf('TEMPORARY')), /NoCSRFRequired/);
});

test('service goes through the caller user folder and core template API', () => {
  const svc = read('lib/Service/DocumentsService.php');
  assert.match(svc, /getUserFolder\(\$uid\)/);
  assert.match(svc, /createFromTemplate\(/);
  assert.match(svc, /getById\(/);
});
