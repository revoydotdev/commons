// Static checks over ActivityService's feed noise filter. php is not installed
// in this environment, so these assert structure and ordering in the source text.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const src = fs.readFileSync(new URL('../lib/Service/ActivityService.php', import.meta.url), 'utf8');

const MEDIA = [
  'wav', 'mp3', 'flac', 'ogg', 'm4a', 'aac', 'aiff',
  'mp4', 'mov', 'mkv', 'avi', 'webm',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'psd',
  'zip',
];

/** Body of a PHP method: from its signature to the next sibling method signature. */
function methodBody(source, name) {
  const start = source.search(new RegExp(`function ${name}\\(`));
  assert.ok(start >= 0, `method ${name} not found`);
  const rest = source.slice(start + 1);
  const next = rest.search(/\n    (?:#\[[^\n]*\]\s*\n\s*)*(?:public|private|protected) function /);
  return next < 0 ? source.slice(start) : source.slice(start, start + 1 + next);
}

test('file keeps strict_types and balanced braces', () => {
  assert.match(src, /^<\?php\s*\n\s*declare\(strict_types=1\);/);
  const opens = (src.match(/\{/g) || []).length;
  const closes = (src.match(/\}/g) || []).length;
  assert.equal(opens, closes, 'unbalanced braces in ActivityService.php');
});

test('noise extension constant lists every binary media extension', () => {
  const m = src.match(/const NOISE_MEDIA_EXTENSIONS = \[([\s\S]*?)\];/);
  assert.ok(m, 'NOISE_MEDIA_EXTENSIONS constant not found');
  const listed = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  for (const ext of MEDIA) {
    assert.ok(listed.includes(ext), `extension ${ext} missing from NOISE_MEDIA_EXTENSIONS`);
  }
  assert.equal(listed.length, MEDIA.length, 'unexpected extra entries in NOISE_MEDIA_EXTENSIONS');
});

test('isNoisePath checks the .attachments segment case-sensitively and the lowercased extension', () => {
  const body = methodBody(src, 'isNoisePath');
  assert.match(body, /in_array\('\.attachments', \$segments, true\)/);
  assert.match(body, /strtolower\(pathinfo\(end\(\$segments\), PATHINFO_EXTENSION\)\)/);
  assert.match(body, /in_array\(\$ext, self::NOISE_MEDIA_EXTENSIONS, true\)/);
});

test('formatActivity drops noise paths with return null before any other branch', () => {
  const body = methodBody(src, 'formatActivity');
  const gate = body.indexOf('$this->isNoisePath($rest)');
  assert.ok(gate >= 0, 'formatActivity must call isNoisePath');
  const guard = body.slice(gate, gate + 80);
  assert.match(guard, /return null;/, 'noise guard must return null');
  // Only the path normalisation may precede the guard.
  const before = body.slice(0, gate);
  assert.ok(!/\$is(Deleted|Changed|Created|Comment)\s*=/.test(before), 'type branches must come after the noise guard');
  assert.ok(!before.includes('$segments'), 'segment parsing must come after the noise guard');
});

test('markdown page branches are still present and unchanged in ordering', () => {
  const body = methodBody(src, 'formatActivity');
  const md = body.indexOf("$isMarkdown = str_ends_with(strtolower($basename), '.md');");
  const gate = body.indexOf('$this->isNoisePath($rest)');
  assert.ok(md > gate, 'markdown detection must follow the noise guard');
  assert.ok(body.includes("'kind' => 'page-edit'"), 'top-level page-edit branch must remain');
  assert.ok(body.includes("'kind' => 'subpage-edit'"), 'subpage-edit branch must remain');
});
