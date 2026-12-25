import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { merge, validate, summarizeSources } from '../scripts/build.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    console.log(`  PASS  ${name}`);
    passed += 1;
  } catch (error) {
    console.error(`  FAIL  ${name}: ${error?.stack || error?.message || error}`);
    failed += 1;
  }
}

const SHA_A = '1111111111111111111111111111111111111111';
const SHA_B = '2222222222222222222222222222222222222222';
const SHA_C = '3333333333333333333333333333333333333333';

console.log('=== Suite 1: Syntax & Workflow Template ===');
check('node --check passes on scripts/build.mjs and tests/test-build.mjs', () => {
  execFileSync(process.execPath, ['--check', path.join(repoRoot, 'scripts/build.mjs')]);
  execFileSync(process.execPath, ['--check', path.join(repoRoot, 'tests/test-build.mjs')]);
});

check('.github/workflows/refresh-index.yml contains required workflow fields', () => {
  const wf = fs.readFileSync(path.join(repoRoot, '.github/workflows/refresh-index.yml'), 'utf8');
  assert.ok(!wf.startsWith('---'), 'Must not start with YAML front matter for Jekyll safety');
  for (const token of [
    'schedule:',
    'workflow_dispatch:',
    'contents: write',
    'scripts/build.mjs',
    'GITHUB_TOKEN',
    'secrets.GITHUB_TOKEN',
    'git diff --quiet -- index.json',
  ]) {
    assert.ok(wf.includes(token), `Missing token in workflow template: ${token}`);
  }
});

console.log('\n=== Suite 2: Repository Data Integrity ===');
check('curated.json is valid JSON and passes validate()', () => {
  const curated = JSON.parse(fs.readFileSync(path.join(repoRoot, 'curated.json'), 'utf8'));
  const problems = validate(curated);
  assert.deepEqual(problems, []);
  assert.ok(curated.plugins.length >= 1);
});

check('index.json is valid, non-empty, unique, sorted and passes validate()', () => {
  const index = JSON.parse(fs.readFileSync(path.join(repoRoot, 'index.json'), 'utf8'));
  const problems = validate(index);
  assert.deepEqual(problems, []);
  assert.ok(index.plugins.length >= 1000, `Expected >=1000 plugins, got ${index.plugins.length}`);
  const stars = (p) => {
    const v = p.metadata?.sortKeys?.stars;
    return typeof v === 'number' && Number.isFinite(v) ? v : -1;
  };
  for (let i = 1; i < index.plugins.length; i += 1) {
    const prev = index.plugins[i - 1];
    const curr = index.plugins[i];
    const diff = stars(curr) - stars(prev);
    assert.ok(diff <= 0, `Sort order violated at index ${i}: ${prev.name} (${stars(prev)}) before ${curr.name} (${stars(curr)})`);
    if (diff === 0) {
      assert.ok(prev.name.localeCompare(curr.name) <= 0, `Tie-break order violated at ${i}: ${prev.name} vs ${curr.name}`);
    }
  }
});

check('state.json matches index.json exact count, bytes, sha256 and source distribution', () => {
  const indexBytes = fs.readFileSync(path.join(repoRoot, 'index.json'));
  const indexDoc = JSON.parse(indexBytes.toString('utf8'));
  const state = JSON.parse(fs.readFileSync(path.join(repoRoot, 'state.json'), 'utf8'));
  const expectedSha = crypto.createHash('sha256').update(indexBytes).digest('hex');
  const expectedDist = summarizeSources(indexDoc.plugins);
  assert.ok(!Number.isNaN(Date.parse(state.builtAt)), 'Invalid builtAt ISO timestamp');
  assert.equal(state.total, indexDoc.plugins.length);
  assert.equal(state.bytes, indexBytes.length);
  assert.equal(state.sha256, expectedSha);
  assert.equal(state.npm, expectedDist.npm);
  assert.equal(state.git, expectedDist.git);
  assert.ok(state.npm > 0 && state.git > 0);
});

console.log('\n=== Suite 3: Merge, Dedup, Sort, Retention & Validation Unit Tests ===');
function makeNpm(name, stars) {
  return {
    name,
    metadata: { sortKeys: { stars }, keywords: ['drop-me'] },
    versions: [{ version: '1.0.0', publishTimestamp: 1700000000, source: { type: 'npm' } }],
  };
}

function makeGit(name, stars, commit) {
  return {
    name,
    metadata: { sortKeys: { stars } },
    versions: [{ version: '1.0.0', publishTimestamp: 1700000000, source: { type: 'git', url: `https://github.com/org/${name}`, commit } }],
  };
}

check('merge deduplicates with precedence curated > base npm > discovered git > previous retained git', () => {
  const baseDoc = { plugins: [makeNpm('shared-npm', 10), makeNpm('alpha', 50)] };
  const discovered = [makeGit('shared-npm', 999, SHA_A), makeGit('fresh-git', 80, SHA_B)];
  const previousDoc = { plugins: [makeGit('fresh-git', 5, SHA_A), makeGit('stale-git', 40, SHA_C), makeNpm('gone-npm', 999)] };
  const curatedDoc = { plugins: [makeGit('alpha', 100, SHA_C)] };

  const { doc, retained } = merge(baseDoc, discovered, curatedDoc, previousDoc);
  assert.equal(retained, 1, 'Only stale-git should be retained (gone-npm must not be retained)');
  const byName = new Map(doc.plugins.map((p) => [p.name, p]));
  assert.equal(byName.size, 4);
  assert.equal(byName.get('shared-npm').versions[0].source.type, 'npm');
  assert.equal(byName.get('shared-npm').metadata.keywords, undefined);
  assert.equal(byName.get('alpha').versions[0].source.type, 'git');
  assert.equal(byName.get('alpha').metadata.sortKeys.stars, 100);
  assert.equal(byName.get('fresh-git').versions[0].source.commit, SHA_B, 'Fresh discovery must update stale commit');
  assert.equal(byName.get('fresh-git').metadata.sortKeys.stars, 80);
  assert.equal(byName.get('stale-git').versions[0].source.commit, SHA_C);
  assert.equal(byName.has('gone-npm'), false);
});

check('merge sorts by stars desc, tie-breaks by name asc, and puts missing stars last', () => {
  const baseDoc = {
    plugins: [
      makeNpm('zeta', 10),
      makeNpm('beta', 10),
      { name: 'no-stars', versions: [{ version: '1.0.0', publishTimestamp: 1700000000, source: { type: 'npm' } }] },
      makeNpm('top', 500),
    ],
  };
  const { doc } = merge(baseDoc, [], { plugins: [] }, undefined);
  assert.deepEqual(doc.plugins.map((p) => p.name), ['top', 'beta', 'zeta', 'no-stars']);
});

check('merge retains git entries when discovery returns empty', () => {
  const baseDoc = { plugins: [makeNpm('base-one', 10)] };
  const previousDoc = { plugins: [makeGit('kept-git', 25, SHA_A)] };
  const { doc, retained } = merge(baseDoc, [], { plugins: [] }, previousDoc);
  assert.equal(retained, 1);
  assert.ok(doc.plugins.some((p) => p.name === 'kept-git'));
});

check('validate rejects bad format, duplicate names, invalid semver, non-HTTPS git URL and bad SHA', () => {
  assert.ok(validate({ format: 2, plugins: [makeNpm('a', 1)] }).includes('format'));
  assert.ok(validate({ format: 1, plugins: [makeNpm('dup', 1), makeNpm('dup', 2)] }).some((p) => p.includes('duplicate')));
  assert.ok(validate({
    format: 1,
    plugins: [{ name: 'bad-ver', versions: [{ version: 'not-semver', publishTimestamp: 1, source: { type: 'npm' } }] }],
  }).some((p) => p.includes('semver')));
  assert.ok(validate({
    format: 1,
    plugins: [{ name: 'bad-url', versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: 'http://github.com/a/b', commit: SHA_A } }] }],
  }).some((p) => p.includes('git url')));
  assert.ok(validate({
    format: 1,
    plugins: [{ name: 'bad-sha', versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: 'https://github.com/a/b', commit: 'abc123' } }] }],
  }).some((p) => p.includes('git commit')));
});

console.log(`\nResult: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
