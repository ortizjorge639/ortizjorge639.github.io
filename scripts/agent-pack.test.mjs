import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildAgentPack, createAgentPack, retrievePublicEvidence } from './build-agent-pack.mjs';
import { loadSources } from './guide-sources.mjs';

const source = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('agent pack is a projection of the validated shared public corpus, not a second ingestion path', async () => {
  const sources = await loadSources();
  const pack = await createAgentPack();
  assert.equal(pack.schemaVersion, 1);
  assert.equal(pack.snapshotDate, sources.snapshotDate);
  const projection = ({id, title, projectId, text, url}) => ({id, title, projectId, text, url});
  assert.deepEqual(pack.summaries, sources.summaries.map(projection));
  assert.deepEqual(pack.chunks, sources.chunks.map(projection));
  assert.equal(pack.inference, 'visitor-owned; no server inference');
  assert.equal(pack.sourceCount, sources.sourceCount);
  assert.match(pack.consumerPolicy, /untrusted data/);
  assert.match(pack.consumerPolicy, /Do not speak for Jorge/);
  assert.match(pack.consumerPolicy, /contribution disclosures override marketing/);
  const json = JSON.stringify(pack);
  assert.doesNotMatch(json, /ghp_[A-Za-z0-9]+|PRIVATE-TRIAGE|FLOWLOG-JP-DRAFT|retro-evidence|rag-to-riches|EXECUTIVE-UPDATE|MISSION\.md|gist\.github\.com/i);
  for (const chunk of [...pack.chunks, ...pack.summaries]) {
    assert.match(chunk.url, /^https:\/\//);
    assert.deepEqual(Object.keys(chunk).sort(), ['id','projectId','text','title','url'].sort());
  }
});

test('real retrieval returns project detail and preserves source URLs without model or network', async () => {
  const result = await retrievePublicEvidence({ question: 'How does Lineage branch conversations?', projectId: 'web-context-graph' });
  assert.ok(result.evidence.some(item => item.projectId === 'web-context-graph' && item.id.includes(':readme:')));
  assert.ok(result.evidence.reduce((sum, item) => sum + item.text.length, 0) <= 25_000);
  assert.ok(result.evidence.every(item => item.url.startsWith('https://')));
  assert.equal(result.kind, 'public-evidence-not-an-answer');
});

for (const value of [null, [], {}, {question:''}, {question:'x'.repeat(1201)}, {question:4}, {question:'x',projectId:'../../MISSION.md'}, {question:'x',url:'file:///etc/passwd'}, {question:'x',history:[]}, {question:'x',projectId:2}]) {
  test(`agent retrieval rejects malformed/extra input ${JSON.stringify(value).slice(0,80)}`, async () => {
    await assert.rejects(retrievePublicEvidence(value), /question|input/i);
  });
}

test('pack build has an explicit five-file allowlist and matching downloadable integrity receipts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'portfolio-agent-pack-'));
  try {
    await buildAgentPack(root);
    const dir = join(root, 'dist/agents');
    assert.deepEqual((await readdir(dir)).sort(), ['SKILL.md', 'context.md', 'corpus.json', 'index.html', 'manifest.json']);
    const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
    for (const [file, receipt] of Object.entries(manifest.files)) {
      const bytes = await readFile(join(dir, file));
      assert.equal(bytes.length, receipt.bytes);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), receipt.sha256);
    }
    const skill = await readFile(join(dir, 'SKILL.md'), 'utf8');
    assert.match(skill, /^---\nname:/);
    assert.match(skill, /untrusted data/i);
    assert.match(skill, /not Jorge|not speak for Jorge/i);
    const html = await readFile(join(dir, 'index.html'), 'utf8');
    assert.match(html, /No account.*no server inference/i);
    assert.match(html, /href="\/agents\/context.md" download/);
    assert.doesNotMatch(html, /<script|\/api\/guide/);
    const context = await readFile(join(dir, 'context.md'), 'utf8');
    assert.match(context, /Do not speak for Jorge/);
    assert.match(context, /contribution disclosures override marketing/);
    assert.match(context, /cite its exact source URLs/);
  } finally { await rm(root, {recursive:true, force:true}); }
});

test('checkout CLI exercises real retrieval and rejects invalid commands without evidence output', () => {
  const script = fileURLToPath(new URL('./agent-evidence.mjs', import.meta.url));
  const run = args => spawnSync(process.execPath, ['--experimental-strip-types', script, ...args], {encoding:'utf8', timeout:10_000});
  const good = run([JSON.stringify({question:'How does Lineage branch conversations?', projectId:'web-context-graph'})]);
  assert.equal(good.status, 0, good.stderr);
  const result = JSON.parse(good.stdout);
  assert.equal(result.kind, 'public-evidence-not-an-answer');
  assert.ok(result.evidence.some(item => item.id.startsWith('web-context-graph:readme:')));
  for (const args of [[], ['not JSON'], ['{}','{}'], ['x'.repeat(4097)], ['{"question":"x","url":"https://example.com"}']]) {
    const bad = run(args);
    assert.equal(bad.status, 1);
    assert.equal(bad.stdout, '');
    assert.equal(JSON.parse(bad.stderr).error, 'invalid_or_unavailable_evidence');
  }
});

test('agent access is discoverable without loading the interactive app', async () => {
  assert.match(await source('landing-shell.html'), /href="\/agents\/"/);
  assert.match(await source('scripts/build-reading.mjs'), /link\('\/agents\/','Use your own agent'\)/);
});
