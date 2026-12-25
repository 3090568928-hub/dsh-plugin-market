/**
 * Cloud-native DSH plugin market index builder.
 * Pure Node.js (20+/22+) with zero external dependencies.
 *
 * Usage:
 *   node scripts/build.mjs                 # rebuild and write index.json + state.json
 *   node scripts/build.mjs --dry-run       # build and validate without writing files
 *   node scripts/build.mjs --allow-shrink  # bypass 50% shrink guard
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_URL = process.env.DSH_BASE_INDEX_URL || 'https://aaamechanic.github.io/dsh-plugin-market/index.json';
const OUT_FILE = path.join(repoRoot, 'index.json');
const CURATED_FILE = path.join(repoRoot, 'curated.json');
const STATE_FILE = path.join(repoRoot, 'state.json');
const UA = { 'user-agent': 'dsh-plugin-market-builder' };
const API = { ...UA, accept: 'application/vnd.github+json' };

const log = (message) => {
  console.log(`${new Date().toISOString()} ${message}`);
};

/** Optional token from environment only (e.g. GitHub Actions secrets.GITHUB_TOKEN). */
function readToken() {
  const fromEnv = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  const trimmed = fromEnv.trim();
  return trimmed ? trimmed : undefined;
}

/** Run async worker over items with bounded concurrency. */
async function pool(items, limit, worker) {
  const results = [];
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = index++;
      try {
        results[current] = await worker(items[current]);
      } catch (error) {
        results[current] = { error: error.message };
      }
    }
  });
  await Promise.all(runners);
  return results;
}

async function fetchText(url, options = {}) {
  const response = await fetch(url, { headers: UA, signal: AbortSignal.timeout(15000), ...options });
  if (!response.ok) throw new Error(`HTTP ${response.status} ${url}`);
  return await response.text();
}

async function fetchFirst(candidates) {
  let lastError;
  for (const candidate of candidates) {
    try {
      return await fetchText(candidate);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('no candidate');
}

async function readRepoFile(repo, branch, file, token) {
  const encoded = `${repo}@${branch}/${file}`;
  const candidates = [
    `https://cdn.jsdelivr.net/gh/${encoded}`,
    `https://fastly.jsdelivr.net/gh/${encoded}`,
    `https://raw.githubusercontent.com/${repo}/${branch}/${file}`,
  ];
  try {
    return await fetchFirst(candidates);
  } catch (error) {
    const response = await fetch(`https://api.github.com/repos/${repo}/contents/${file}?ref=${encodeURIComponent(branch)}`, {
      headers: { ...API, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw error;
    const data = await response.json();
    if (!data?.content) throw error;
    return Buffer.from(data.content, data.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8');
  }
}

async function headCommit(repo, branch, token) {
  try {
    const body = await fetchFirst([`https://github.com/${repo}.git/info/refs?service=git-upload-pack`]);
    const escaped = branch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const exact = body.match(new RegExp(`([0-9a-f]{40}) refs/heads/${escaped}(?![\\w./-])`));
    if (exact) return exact[1];
    const head = body.match(/([0-9a-f]{40}) HEAD/);
    if (head) return head[1];
  } catch {}
  const response = await fetch(`https://api.github.com/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&per_page=1`, {
    headers: { ...API, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) return undefined;
  const data = await response.json();
  return Array.isArray(data) ? data[0]?.sha : undefined;
}

async function fetchBase() {
  const text = await fetchText(BASE_URL);
  const doc = JSON.parse(text);
  if (doc?.format !== 1 || !Array.isArray(doc.plugins)) throw new Error('base index malformed');
  return doc;
}

async function fetchJson(url, token) {
  const response = await fetch(url, {
    headers: { ...API, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} ${url}`);
  return await response.json();
}

async function discover(pages = 2, token) {
  const entries = [];
  const skipped = [];
  const errors = [];
  let attempted = 0;
  for (let page = 1; page <= pages; page += 1) {
    const url = `https://api.github.com/search/repositories?q=topic:dsh-plugin+archived:false&sort=stars&order=desc&per_page=100&page=${page}`;
    const body = await fetchJson(url, token);
    const items = body.items ?? [];
    if (items.length === 0) break;
    attempted += items.length;
    const checked = await pool(items, 6, async (item) => {
      const raw = await readRepoFile(item.full_name, item.default_branch, 'package.json', token);
      const pkg = JSON.parse(raw);
      if (!pkg?.dsh?.bundle) return { skip: 'no dsh.bundle' };
      if (pkg.private === true) return { skip: 'private' };
      if (typeof pkg.name !== 'string' || typeof pkg.version !== 'string') return { skip: 'no name/version' };
      const commit = await headCommit(item.full_name, item.default_branch, token);
      if (!commit) return { skip: 'no commit' };
      return {
        entry: {
          name: pkg.name,
          title: { en: item.name },
          description: {
            en: typeof pkg.description === 'string' && pkg.description.trim() !== '' ? pkg.description : (item.description ?? item.name),
          },
          homepage: item.html_url,
          repository: { url: item.html_url },
          metadata: { sortKeys: { stars: item.stargazers_count, updated: Math.floor(new Date(item.pushed_at).getTime() / 1000) } },
          versions: [
            {
              version: pkg.version,
              publishTimestamp: Math.floor(new Date(item.pushed_at).getTime() / 1000),
              source: { type: 'git', url: item.html_url, commit },
              ...(typeof pkg?.engines?.dsh === 'string' ? { engines: { dsh: pkg.engines.dsh } } : {}),
            },
          ],
        },
      };
    });
    for (const [index, result] of checked.entries()) {
      if (result?.entry) entries.push(result.entry);
      else if (result?.skip) skipped.push(result.skip);
      else if (result?.error) errors.push(`${items[index].full_name}: ${result.error}`);
    }
    if (items.length < 100) break;
  }
  return { entries, skipped, errors, attempted };
}

export function merge(baseDoc, discovered, curatedDoc, previousDoc) {
  const byName = new Map();
  // 1. Upstream npm baseline
  for (const plugin of baseDoc.plugins) byName.set(plugin.name, plugin);

  // 2. Freshly discovered GitHub plugins (update commits/stars ahead of stale previous entries)
  for (const plugin of discovered) {
    if (!byName.has(plugin.name)) byName.set(plugin.name, plugin);
  }

  // 3. Sticky retention: keep previously discovered git plugins if upstream discovery missed them
  let retained = 0;
  for (const plugin of previousDoc?.plugins ?? []) {
    if (byName.has(plugin.name)) continue;
    if (!plugin.versions?.some((version) => version?.source?.type === 'git')) continue;
    byName.set(plugin.name, plugin);
    retained += 1;
  }

  // 4. Curated entries always win
  for (const plugin of curatedDoc.plugins) byName.set(plugin.name, plugin);

  const categories = {};
  const labels = {};
  const sortKeys = {};
  for (const doc of [baseDoc, curatedDoc]) {
    for (const [id, value] of Object.entries(doc?.metadata?.categories ?? {})) categories[id] ??= value;
    for (const [id, value] of Object.entries(doc?.metadata?.labels ?? {})) labels[id] ??= value;
    for (const [id, value] of Object.entries(doc?.metadata?.sortKeys ?? {})) sortKeys[id] ??= value;
  }

  const plugins = [...byName.values()].map((plugin) => {
    const clean = { ...plugin };
    if (clean.metadata) {
      const metadata = { ...clean.metadata };
      delete metadata.keywords;
      clean.metadata = metadata;
    }
    return clean;
  });
  const stars = (plugin) => {
    const value = plugin.metadata?.sortKeys?.stars;
    return typeof value === 'number' && Number.isFinite(value) ? value : -1;
  };
  plugins.sort((a, b) => stars(b) - stars(a) || a.name.localeCompare(b.name));

  const metadata = {};
  if (Object.keys(categories).length > 0) metadata.categories = categories;
  if (Object.keys(labels).length > 0) metadata.labels = labels;
  if (Object.keys(sortKeys).length > 0) metadata.sortKeys = sortKeys;

  const doc = {
    format: 1,
    title: { en: 'DeepSeek Harness plugins (optimized)', zh: 'DeepSeek Harness 插件（优化版）' },
    description: {
      en: 'Curated and community DSH bundles: npm and GitHub sources, deduplicated, with real engines.dsh where declared, sorted by GitHub stars.',
      zh: '社区 npm 插件 + GitHub 托管插件的合集：去重、包声明了 engines.dsh 就带上、按 GitHub 星标排序。',
    },
    metadata,
    plugins,
  };
  return { doc, retained };
}

export function validate(doc) {
  const problems = [];
  const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
  const SHA = /^[0-9a-f]{40}$/;
  if (doc?.format !== 1) problems.push('format');
  if (!Array.isArray(doc?.plugins) || doc.plugins.length === 0) problems.push('plugins');
  const names = new Set();
  for (const plugin of doc?.plugins ?? []) {
    if (typeof plugin?.name !== 'string') { problems.push('name'); continue; }
    if (names.has(plugin.name)) problems.push(`duplicate ${plugin.name}`);
    names.add(plugin.name);
    if (!Array.isArray(plugin.versions) || plugin.versions.length === 0) { problems.push(`versions ${plugin.name}`); continue; }
    for (const version of plugin.versions) {
      if (!SEMVER.test(version?.version ?? '')) problems.push(`semver ${plugin.name}`);
      if (!Number.isInteger(version?.publishTimestamp)) problems.push(`timestamp ${plugin.name}`);
      const source = version?.source;
      if (source?.type === 'npm') continue;
      if (source?.type === 'git') {
        if (!/^https:\/\//i.test(source.url ?? '')) problems.push(`git url ${plugin.name}`);
        if (!SHA.test(source.commit ?? '')) problems.push(`git commit ${plugin.name}`);
        continue;
      }
      problems.push(`source ${plugin.name}`);
    }
  }
  return problems;
}

export function summarizeSources(plugins) {
  let npm = 0;
  let git = 0;
  for (const plugin of plugins ?? []) {
    const hasNpm = plugin.versions?.some((v) => v?.source?.type === 'npm');
    const hasGit = plugin.versions?.some((v) => v?.source?.type === 'git');
    if (hasNpm) npm += 1;
    else if (hasGit) git += 1;
  }
  return { npm, git };
}

function writeAtomic(filePath, content) {
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

export async function rebuild({ dryRun = false, allowShrink = false } = {}) {
  const started = Date.now();
  const token = readToken();
  const curatedDoc = JSON.parse(fs.readFileSync(CURATED_FILE, 'utf8'));
  const previousDoc = (() => {
    try { return JSON.parse(fs.readFileSync(OUT_FILE, 'utf8')); } catch { return undefined; }
  })();
  const baseDoc = await fetchBase();
  let discovered = [];
  let skipped = [];
  let errors = [];
  let attempted = 0;
  try {
    const result = await discover(2, token);
    discovered = result.entries;
    skipped = result.skipped;
    errors = result.errors;
    attempted = result.attempted;
  } catch (error) {
    errors = [`search: ${error.message}`];
    log(`WARN discovery unavailable (${error.message}); keeping previous git entries`);
  }

  const { doc, retained } = merge(baseDoc, discovered, curatedDoc, previousDoc);
  const problems = validate(doc);
  if (problems.length > 0) throw new Error(`validation failed: ${problems.slice(0, 5).join('; ')}`);

  if (previousDoc?.plugins?.length >= 100 && !allowShrink && doc.plugins.length < Math.floor(previousDoc.plugins.length * 0.5)) {
    throw new Error(`shrink guard triggered: new total ${doc.plugins.length} < 50% of previous ${previousDoc.plugins.length}`);
  }

  if (attempted > 0 && errors.length > attempted * 0.2) {
    log(`WARN discovery degraded: ${errors.length}/${attempted} repositories errored; kept ${retained} entries from the previous index`);
  }

  const body = `${JSON.stringify(doc, null, 2)}\n`;
  const { npm, git } = summarizeSources(doc.plugins);
  const sha256 = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
  const state = {
    builtAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    total: doc.plugins.length,
    npm,
    git,
    base: baseDoc.plugins.length,
    discovered: discovered.length,
    curated: curatedDoc.plugins.length,
    skipped: skipped.length,
    errors: errors.length,
    attempted,
    retained,
    bytes: Buffer.byteLength(body, 'utf8'),
    sha256,
  };

  if (!dryRun) {
    writeAtomic(OUT_FILE, body);
    writeAtomic(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
  }
  log(`rebuild ok ${dryRun ? '(dry-run) ' : ''}${JSON.stringify(state)}`);
  return state;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const dryRun = process.argv.includes('--dry-run');
  const allowShrink = process.argv.includes('--allow-shrink');
  try {
    await rebuild({ dryRun, allowShrink });
  } catch (error) {
    log(`rebuild FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}
