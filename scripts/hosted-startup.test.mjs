import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig, parseStartupConfig, configId, reserve, executeModel } from './hosted-guide.mjs';
import { createHostedServer } from './hosted-server.mjs';

const yaml = expires => `frog:
  enabled: true
  backend: model-api
  access: public
  model_provider: azure-openai
  endpoint: https://example.openai.azure.com/
  deployment: gpt-5-mini
  origin: https://ortizjorge639.github.io
  ledger_endpoint: https://example.documents.azure.com/dbs/frog/colls/quota/docs/global
  expires: ${expires}
  lifetime_requests: 2
  daily_requests: 2
  lifetime_tokens: 100000
  lifetime_microusd: 100000
`;

async function start(t, text) {
  const dir = await mkdtemp(join(tmpdir(), 'hosted-startup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = join(dir, 'frog.yaml'), guard = join(dir, 'guard.mjs'), network = join(dir, 'network');
  await writeFile(config, text);
  // Fail closed on any outbound fetch; an expired startup must not contact
  // identity, ledger or model services, even when chat is submitted.
  await writeFile(guard, `import { appendFileSync } from 'node:fs';
    globalThis.fetch = async () => { appendFileSync(${JSON.stringify(network)}, 'fetch\\n'); throw Error('outbound_forbidden'); };
  `);
  const socket = createServer();
  socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, ['--experimental-strip-types', '--import', guard, 'scripts/hosted-server.mjs'], {
    cwd: new URL('../', import.meta.url),
    env: { ...process.env, GUIDE_CONFIG: config, PORT: String(port), GUIDE_KILL_SWITCH: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const exited = once(child, 'exit');
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await exited; } });
  return { child, exited, output: () => output, url: `http://127.0.0.1:${port}/api/guide`, network };
}

async function status(process) {
  for (let attempt = 0; attempt < 100; attempt++) {
    assert.equal(process.child.exitCode, null, `server exited before HTTP status: ${process.output()}`);
    try { return await fetch(process.url + '/status'); } catch { await new Promise(resolve => setTimeout(resolve, 25)); }
  }
  assert.fail('server did not start: ' + process.output());
}

test('real expired-config startup serves HTTP 200 expired status and refuses chat without outbound calls', async t => {
  const process = await start(t, yaml('2026-11-20T00:00:00.000Z'));
  const response = await status(process);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.available, false);
  assert.equal(data.reason, 'expired');
  assert.equal(data.authVerified, false);
  assert.ok(data.sourceCount > 0);
  const chat = await fetch(process.url + '/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'What is Just Play?', projectId: 'just-play', history: [] }),
  });
  assert.equal(chat.status, 503);
  assert.equal((await chat.json()).code, 'disabled');
  assert.equal(await readFile(process.network, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; }), '');
});

test('real startup still rejects unsafe expired and excessive future configurations', { timeout: 15_000 }, async t => {
  for (const text of [
    yaml('2026-11-20T00:00:00.000Z').replace('lifetime_requests: 2', 'lifetime_requests: 101'),
    yaml('2026-11-20T00:00:00.000Z').replace('https://example.openai.azure.com/', 'http://example.openai.azure.com/'),
    yaml('not-a-date'),
    yaml(new Date(Date.now() + 8 * 86400_000).toISOString()),
  ]) {
    const process = await start(t, text);
    const [code] = await process.exited;
    assert.notEqual(code, 0, 'invalid configuration must fail startup');
    assert.match(process.output(), /Error:/);
  }
});

test('startup parser preserves strict activation validation, expiry boundary and config digest', () => {
  const expiry = Date.parse('2026-11-20T00:00:00.000Z'), text = yaml(new Date(expiry).toISOString());
  const original = parseConfig(text, expiry - 1000);
  for (const now of [expiry - 1, expiry, expiry + 86400_000]) {
    const parsed = parseStartupConfig(text, now);
    assert.deepEqual(parsed, original);
    assert.equal(configId(parsed), configId(original));
    assert.equal(parsed.enabled, true);
    assert.equal(Object.isFrozen(parsed), true);
  }
  for (const now of [expiry, expiry + 1]) assert.throws(() => parseConfig(text, now), /seven days/);
  const now = expiry - 7 * 86400_000;
  assert.deepEqual(parseStartupConfig(text, now), parseConfig(text, now));
  for (const parse of [parseConfig, parseStartupConfig]) {
    assert.throws(() => parse(text, now - 1), /seven days/);
    for (const invalid of [
      text.replace('lifetime_tokens: 100000', 'lifetime_tokens: 2000001'),
      text.replace('daily_requests: 2', 'daily_requests: 0'),
      text.replace('lifetime_microusd: 100000', 'lifetime_microusd: 2000001'),
      text.replace('lifetime_requests: 2', 'lifetime_requests: 101'),
      text.replace('model_provider: azure-openai', 'model_provider: copilot'),
      text.replace('  daily_requests: 2\n', ''),
      text + '  enabled: true\n',
      text + '  unknown: true\n',
      text.replace('2026-11-20T00:00:00.000Z', 'invalid'),
    ]) assert.throws(() => parse(invalid, expiry + 1));
  }
});

test('expired startup preserves spent counters and refuses before store, reservation, identity or executor', async t => {
  const text = yaml('2026-11-20T00:00:00.000Z');
  const config = parseStartupConfig(text);
  // Synthetic spent state: no real ledger is read, written or initialized.
  const spent = { requests: 2, tokens: 73000, microusd: 99000, attempts: 8, leaseUntil: Number.MAX_SAFE_INTEGER };
  const before = structuredClone(spent);
  let reads = 0, writes = 0, calls = 0;
  const store = { read: async () => { reads++; return { value: spent, etag: 'fixture' }; }, replace: async () => { writes++; return true; } };
  const server = createHostedServer({ config, store, executor: async () => { calls++; throw Error('forbidden'); } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/api/guide`;
  const response = await fetch(url + '/status');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).reason, 'expired');
  // Invalid body intentionally proves expiry is enforced even before parsing.
  const chat = await fetch(url + '/chat', { method: 'POST', body: '{' });
  assert.equal(chat.status, 503);
  assert.equal((await chat.json()).code, 'disabled');
  for (const kind of ['attempt', 'dispatch']) await assert.rejects(reserve(store, config, { kind }), /disabled/);
  await assert.rejects(executeModel('fixture', { config, reserveCall: async () => { calls++; }, token: async () => { calls++; }, fetchImpl: async () => { calls++; } }), /disabled/);
  assert.deepEqual({ reads, writes, calls }, { reads: 0, writes: 0, calls: 0 });
  assert.deepEqual(spent, before);
});
