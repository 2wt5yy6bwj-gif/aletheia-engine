import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const state = await mkdtemp(join(tmpdir(), 'aletheia-engine-d1-'));
const wrangler = 'node_modules/wrangler/bin/wrangler.js';
const testPassword = randomBytes(24).toString('hex');
const env = { PATH: process.env.PATH, CI: 'true', WRANGLER_SEND_METRICS: 'false', ALETHEIA_TEST_OWNER_PASSWORD: testPassword };
const run = async args => {
  const [code] = await once(spawn(process.execPath, args, { env, stdio: 'inherit' }), 'exit');
  if (code !== 0) throw new Error(`Command failed (${code}): ${args.join(' ')}`);
};

const sourceUrl = new URL('../tests/fixtures/classic-draft.json', import.meta.url);
const legacy = JSON.parse(await readFile(sourceUrl, 'utf8'));
const sql = join(state, 'fixture.sql');
const quote = text => "'" + text.replaceAll("'", "''") + "'";
await writeFile(sql, `INSERT INTO articles(id,draft,published) VALUES (${quote(legacy.id)},${quote(JSON.stringify(legacy))},${quote(JSON.stringify(legacy))});`);
const auditKey = randomBytes(32).toString('hex');
const socket = createServer().listen(0, '127.0.0.1');
await once(socket, 'listening');
const { port } = socket.address();
const closed = once(socket, 'close');
socket.close();
await closed;
const origin = `http://127.0.0.1:${port}`;

let worker;
try {
  await run(['scripts/build-engine.mjs']);
  const local = ['--local', '--persist-to', state];
  await run([wrangler, 'd1', 'migrations', 'apply', 'DB', ...local]);
  await run([wrangler, 'd1', 'execute', 'DB', ...local, '--file', sql]);
  worker = spawn(process.execPath, [wrangler, 'pages', 'dev', 'dist', '--ip', '127.0.0.1', '--port', String(port), '--persist-to', state, '--binding', 'OWNER_PASSWORD=' + testPassword, '--binding', 'AUDIT_KEY=' + auditKey, '--binding', 'ENV=local'], {
    env, stdio: 'inherit', detached: true,
  });
  let ready = false;
  for (let attempt = 0; attempt < 120 && worker.exitCode === null; attempt++) {
    try { ready = (await fetch(origin + '/', { signal: AbortSignal.timeout(500) })).ok; } catch {}
    if (ready) break;
    await sleep(250);
  }
  if (!ready) throw new Error('The local Pages worker did not become ready');
  const gate = await fetch(origin + '/api/studio/library/diagnostics');
  if (gate.status !== 403 || gate.headers.get('cache-control') !== 'private, no-store') {
    throw new Error('The diagnostics endpoint is not private by default');
  }
  env.ALETHEIA_TEST_URL = origin;
  await run(['--test', 'tests/content-phase3.integration.mjs']);
} finally {
  if (worker?.pid) {
    try { process.kill(-worker.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    if (worker.exitCode === null && worker.signalCode === null) await once(worker, 'exit');
  }
  await rm(state, { recursive: true, force: true });
}
