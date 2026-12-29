import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * Starts the built server and stops it with a signal while its client is still connected.
 * The build goes to a temporary directory, so the test never runs a stale `dist/`.
 */

const root = path.resolve(import.meta.dirname, '..');
const LOCK_HOLDER = path.join(import.meta.dirname, 'fixtures', 'index-worker.mjs');

let build: string;
let dir: string;
const children: ChildProcess[] = [];

beforeAll(() => {
  build = mkdtempSync(path.join(tmpdir(), 'ygg-shutdown-build-'));
  writeFileSync(path.join(build, 'package.json'), '{"type":"module"}');
  symlinkSync(path.join(root, 'node_modules'), path.join(build, 'node_modules'), 'junction');
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  execFileSync(process.execPath, [tsc, '-p', root, '--outDir', path.join(build, 'dist')]);
}, 60_000);

afterAll(() => {
  rmSync(build, { recursive: true, force: true });
});

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'ygg-shutdown-'));
});

afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  rmSync(dir, { recursive: true, force: true });
});

function start(...args: string[]): ChildProcess {
  const child = spawn(process.execPath, args, {
    env: { PATH: process.env['PATH'], HOME: dir, YGGDRASIL_PLANS_DIR: dir },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  children.push(child);
  return child;
}

/** A server that has completed the MCP handshake. */
async function startServer() {
  const child = start(path.join(build, 'dist', 'index.js'));
  // Only after `close` has all output been read.
  const exit = once(child, 'close') as Promise<[number | null, NodeJS.Signals | null]>;
  let stderr = '';
  child.stderr!.on('data', (chunk: Buffer) => (stderr += chunk.toString()));

  const answers = new Map<number, unknown>();
  createInterface({ input: child.stdout! }).on('line', (line) => {
    const message = JSON.parse(line) as { id: number; result: unknown };
    answers.set(message.id, message.result);
  });
  const send = (message: object) =>
    child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const answered = (id: number) => expect.poll(() => answers.has(id), { timeout: 5000 }).toBe(true);
  const call = (id: number, name: string, args: object) =>
    send({ id, method: 'tools/call', params: { name, arguments: args } });

  send({
    id: 0,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    },
  });
  await answered(0);
  send({ method: 'notifications/initialized' });
  return { child, exit, answers, answered, call, stderr: () => stderr };
}

/** Another process that holds the index lock until something is written to it. */
async function holdIndexLock(): Promise<ChildProcess> {
  const holder = start('--no-warnings', LOCK_HOLDER, 'hold');
  await once(holder.stdout!, 'data');
  return holder;
}

const indexFile = () => path.join(dir, 'yggdrasil-plans-index.json');
const sessionLogs = () => readdirSync(dir).filter((name) => name.endsWith('.jsonl'));
const indexedPlans = () => {
  const index = JSON.parse(readFileSync(indexFile(), 'utf8')) as Record<string, { name: string }>;
  return Object.values(index).map(({ name }) => name);
};

// Windows has no signals to handle: `kill` ends the process there.
describe.skipIf(process.platform === 'win32')('stopping the server with a signal', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)('exits cleanly on %s', async (signal) => {
    const { child, exit, stderr } = await startServer();
    const before = performance.now();
    child.kill(signal);
    expect(await exit).toEqual([0, null]);
    expect(performance.now() - before).toBeLessThan(2000);
    expect(stderr()).not.toContain('Exiting without it');
  });

  it('finishes the running saves and answers, even if the signal is repeated', async () => {
    const server = await startServer();
    const holder = await holdIndexLock();
    writeFileSync(path.join(dir, 'silly-parrot.md'), '# A plan\n');
    server.call(2, 'deep_planning', { phase: 'init', problem: 'Problem', planName: 'planned' });
    server.call(1, 'promote_plan', { filename: 'silly-parrot.md', name: 'promoted' });
    // The step has its log and waits for the lock. The promotion waits for the step.
    await expect.poll(sessionLogs, { timeout: 5000 }).toHaveLength(1);

    server.child.kill('SIGTERM');
    await sleep(200);
    server.child.kill('SIGINT');
    await sleep(200);
    expect(server.child.exitCode).toBeNull();
    expect(server.answers.has(2)).toBe(false);
    expect(existsSync(indexFile())).toBe(false);
    holder.stdin!.write('release');

    expect(await server.exit).toEqual([0, null]);
    expect(indexedPlans().toSorted()).toEqual(['planned', 'promoted']);
    expect(JSON.stringify(server.answers.get(1))).toContain('-promoted.md');
    expect(JSON.stringify(server.answers.get(2))).toContain('-planned');
  });

  it('gives up after 5 seconds and says so', async () => {
    const server = await startServer();
    await holdIndexLock(); // Never released.
    server.call(1, 'deep_planning', { phase: 'init', problem: 'Problem', planName: 'planned' });
    await expect.poll(sessionLogs, { timeout: 5000 }).toHaveLength(1);

    const before = performance.now();
    server.child.kill('SIGTERM');
    expect(await server.exit).toEqual([1, null]);
    const waited = performance.now() - before;
    expect(waited).toBeGreaterThan(4500);
    expect(waited).toBeLessThan(8000);
    expect(server.stderr()).toContain('SIGTERM: work was still running after 5 seconds');
  }, 20_000);
});
