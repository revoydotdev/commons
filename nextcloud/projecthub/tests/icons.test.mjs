import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';

const ICON_DIR = new URL('../img/icons/', import.meta.url);

const REQUIRED = [
	'folder', 'folder-shared', 'folder-open', 'document', 'docs-and-files',
	'checklist', 'calendar', 'chat', 'files', 'pin', 'pinned', 'activity',
	'project', 'members', 'file-pdf', 'file-image', 'file-audio', 'file-video',
	'file-spreadsheet', 'file-presentation', 'file-archive', 'file-generic',
];

const svgFiles = readdirSync(ICON_DIR).filter((f) => f.endsWith('.svg')).sort();
const read = (f) => readFileSync(new URL(f, ICON_DIR), 'utf8');

test('all 22 required icons exist', () => {
	assert.equal(REQUIRED.length, 22);
	const present = new Set(svgFiles.map((f) => f.replace(/\.svg$/, '')));
	const missing = REQUIRED.filter((n) => !present.has(n));
	assert.deepEqual(missing, [], `missing icons: ${missing.join(', ')}`);
});

test('every svg has viewBox="0 0 24 24"', () => {
	const bad = svgFiles.filter((f) => !read(f).includes('viewBox="0 0 24 24"'));
	assert.deepEqual(bad, [], `no 24x24 viewBox: ${bad.join(', ')}`);
});

test('no hard-coded colours (hex, rgb(, hsl()', () => {
	const hex = /#[0-9a-fA-F]{3,8}\b/;
	const fn = /rgb\(|hsl\(/;
	const bad = svgFiles.filter((f) => hex.test(read(f)) || fn.test(read(f)));
	assert.deepEqual(bad, [], `colour literals found in: ${bad.join(', ')}`);
});

test('no <title>, XML prolog, or inkscape/sodipodi/metadata cruft', () => {
	const cruft = /<title>|<\?xml|inkscape|sodipodi|<metadata/i;
	const bad = svgFiles.filter((f) => cruft.test(read(f)));
	assert.deepEqual(bad, [], `cruft found in: ${bad.join(', ')}`);
});

test('each svg is under 1200 bytes', () => {
	const bad = svgFiles.filter((f) => statSync(new URL(f, ICON_DIR)).size >= 1200);
	assert.deepEqual(bad, [], `too large: ${bad.join(', ')}`);
});
