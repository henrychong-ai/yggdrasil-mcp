import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PersistenceManager, type PlanIndexEntry, type PlansIndex } from '../persistence.js';
import type { PlanningSession } from '../planning.js';

const INDEX = 'yggdrasil-plans-index.json';
const LOCK_PREFIX = 'yggdrasil-plans-index.lock-';
const WORKER = path.join(import.meta.dirname, 'fixtures', 'index-worker.mjs');

let dir: string;
let pm: PersistenceManager;
let stderr: ReturnType<typeof vi.spyOn>;
const children: ChildProcess[] = [];

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ygg-storage-'));
  vi.stubEnv('YGGDRASIL_PLANS_DIR', dir);
  pm = new PersistenceManager();
  stderr = vi.spyOn(console, 'error').mockImplementation(vi.fn());
});

afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  stderr.mockRestore();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

function entryFor(sessionId: string, overrides: Partial<PlanIndexEntry> = {}): PlanIndexEntry {
  return {
    problem: `Problem ${sessionId}`,
    createdAt: '2026-02-06T10:00:00.000Z',
    finalizedAt: null,
    selectedBranch: null,
    phase: 'init',
    filePaths: { jsonl: `${sessionId}.jsonl`, markdown: null },
    ...overrides,
  };
}

const promoted = entryFor('promoted-20260301-kept', {
  problem: 'Kept plan',
  name: 'kept',
  phase: 'promoted',
  finalizedAt: '2026-03-01T10:00:00.000Z',
  filePaths: { jsonl: '', markdown: '20260301-kept.md' },
});

function eventLine(sessionId: string, overrides: Partial<PlanningSession> = {}): string {
  const session: PlanningSession = {
    sessionId,
    problem: `Problem ${sessionId}`,
    constraints: [],
    phase: 'init',
    clarifications: [],
    approaches: [],
    evaluations: [],
    steps: [],
    risks: [],
    assumptions: [],
    successCriteria: [],
    createdAt: '2026-02-06T10:00:00.000Z',
    updatedAt: '2026-02-06T10:00:00.000Z',
    ...overrides,
  };
  return `${JSON.stringify({ timestamp: session.updatedAt, phase: session.phase, session })}\n`;
}

const file = (name: string) => path.join(dir, name);
const writeLog = (id: string, content = eventLine(id)) => writeFile(file(`${id}.jsonl`), content);
const writeIndex = (index: PlansIndex) =>
  writeFile(file(INDEX), `${JSON.stringify(index, null, 2)}\n`);
const indexOnDisk = () => JSON.parse(readFileSync(file(INDEX), 'utf8')) as PlansIndex;
const filesStartingWith = (prefix: string) => readdirSync(dir).filter((f) => f.startsWith(prefix));

const reportsOf = (name: string) =>
  stderr.mock.calls.filter(([text]) => String(text).includes(name)).length;

function startWorker(...args: string[]): ChildProcess {
  const child = spawn(process.execPath, ['--no-warnings', WORKER, ...args], {
    env: { ...process.env, YGGDRASIL_PLANS_DIR: dir },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  children.push(child);
  return child;
}

async function startHolder(): Promise<ChildProcess> {
  const child = startWorker('hold');
  const [output] = (await once(child.stdout!, 'data')) as [Buffer];
  expect(output.toString()).toContain('held');
  return child;
}

describe('saving to the index from several writers', () => {
  // No session logs are written here, so nothing but the lock can keep the entries.
  it('keeps every entry when several processes save at once', async () => {
    const workers = ['a', 'b', 'c', 'd'].map((prefix) => startWorker('save', prefix, '15'));
    const exits = await Promise.all(workers.map((w) => once(w, 'exit')));
    expect(exits.map(([code]) => code as number)).toEqual([0, 0, 0, 0]);
    expect(Object.keys(indexOnDisk())).toHaveLength(60);
    expect(filesStartingWith(LOCK_PREFIX)).toEqual([]);
  }, 30_000);

  it('keeps every entry when one process saves in parallel', async () => {
    const other = new PersistenceManager();
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        (i % 2 ? pm : other).updateIndex(`dp-par${i}`, entryFor(`dp-par${i}`))
      )
    );
    expect(Object.keys(indexOnDisk())).toHaveLength(20);
  });

  it('applies two saves of one session in the order they were made', async () => {
    await Promise.all([
      pm.updateIndex('dp-order', entryFor('dp-order')),
      pm.updateIndex('dp-order', entryFor('dp-order', { phase: 'done' })),
    ]);
    expect(indexOnDisk()['dp-order']?.phase).toBe('done');
  });
});

describe('the index lock', () => {
  it('does not wait for a process that was killed while holding it', async () => {
    const holder = await startHolder();
    expect(filesStartingWith(LOCK_PREFIX)).toHaveLength(1);
    holder.kill('SIGKILL');
    await once(holder, 'exit');

    await pm.updateIndex('dp-after', entryFor('dp-after'));
    expect(indexOnDisk()['dp-after']).toBeDefined();
    expect(filesStartingWith(LOCK_PREFIX)).toEqual([]);
  });

  it('gives up on a live holder instead of hanging or taking the lock', async () => {
    const holder = await startHolder();
    const [ticket] = filesStartingWith(LOCK_PREFIX);
    // However old the lock looks, its holder is alive: a sleeping laptop looks the same.
    await utimes(file(ticket!), new Date(0), new Date(0));

    const impatient = new PersistenceManager(undefined, 200);
    await impatient.updateIndex('dp-blocked', entryFor('dp-blocked'));
    expect(existsSync(file(INDEX))).toBe(false);
    expect(filesStartingWith(LOCK_PREFIX)).toEqual([ticket]);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining(ticket!));

    holder.stdin!.write('release\n');
    await once(holder, 'exit');
    await impatient.updateIndex('dp-blocked', entryFor('dp-blocked'));
    expect(indexOnDisk()['dp-blocked']).toBeDefined();
  });

  it('leaves a lock from another machine alone', async () => {
    const foreign = `${LOCK_PREFIX}0123456789abcdef-00000000-999999`;
    await writeFile(file(foreign), '');
    await new PersistenceManager(undefined, 100).updateIndex('dp-x', entryFor('dp-x'));
    expect(existsSync(file(INDEX))).toBe(false);
    expect(existsSync(file(foreign))).toBe(true);
  });

  it('still answers queries while another process holds it', async () => {
    await startHolder();
    await writeLog('dp-unindexed');
    const result = await new PersistenceManager(undefined, 100).listPlans();
    expect(result.plans.map((p) => p.id)).toEqual(['dp-unindexed']);
  });
});

describe('recovering a damaged index', () => {
  it('keeps the promoted plans and sessions of a cut-off index on the next save', async () => {
    await writeLog('dp-logged');
    await writeIndex({
      'promoted-20260301-kept': promoted,
      'dp-logged': entryFor('dp-logged'),
      'dp-cut': entryFor('dp-cut'),
    });
    const damaged = readFileSync(file(INDEX), 'utf8').slice(0, -60);
    await writeFile(file(INDEX), damaged);

    await pm.updateIndex('dp-new', entryFor('dp-new'));

    const index = indexOnDisk();
    expect(Object.keys(index).toSorted()).toEqual([
      'dp-logged',
      'dp-new',
      'promoted-20260301-kept',
    ]);
    expect(index['promoted-20260301-kept']).toEqual(promoted);

    const copies = filesStartingWith('yggdrasil-plans-index.damaged-');
    expect(copies).toHaveLength(1);
    expect(readFileSync(file(copies[0]!), 'utf8')).toBe(damaged);
  });

  it.each(['not json', '', '[]', 'null'])(
    'rebuilds from the logs when the index is %j',
    async (text) => {
      await writeLog('dp-logged');
      await writeFile(file(INDEX), text);
      expect(Object.keys(await pm.readIndex())).toEqual(['dp-logged']);
      expect(Object.keys(indexOnDisk())).toEqual(['dp-logged']);
    }
  );

  it('drops a malformed entry, keeps the rest and keeps a copy', async () => {
    const mixed = { 'dp-good': entryFor('dp-good'), 'dp-bad': { problem: 'no other fields' } };
    await writeFile(file(INDEX), JSON.stringify(mixed));
    const result = await pm.listPlans();
    expect(result.plans.map((p) => p.id)).toEqual(['dp-good']);
    expect(filesStartingWith('yggdrasil-plans-index.damaged-')).toHaveLength(1);
  });

  it('does not replace an index that it cannot read', async () => {
    await mkdir(file(INDEX));
    await pm.updateIndex('dp-new', entryFor('dp-new'));
    expect(statSync(file(INDEX)).isDirectory()).toBe(true);
    await expect(pm.listPlans()).rejects.toThrow('EISDIR');
  });
});

describe('sessions that are on disk but not in the index', () => {
  it('brings them back on the first query without touching any session file', async () => {
    const done = { phase: 'done', selectedApproach: 'a', updatedAt: '2026-02-06T12:00:00.000Z' };
    const finished = 'dp-20260206-finished';
    await writeIndex({ 'promoted-20260301-kept': promoted, 'dp-known': entryFor('dp-known') });
    await writeLog('dp-known');
    await writeLog('dp-lost');
    await writeLog(finished, eventLine(finished) + eventLine(finished, done as object));
    await writeFile(file('20260206-finished.md'), '# Plan: Finished');
    const snapshot = () =>
      readdirSync(dir)
        .filter((f) => f !== INDEX)
        .map((f) => [f, readFileSync(file(f), 'utf8'), statSync(file(f)).mtimeMs]);
    const before = snapshot();

    const result = await pm.listPlans();

    expect(result.total).toBe(4);
    expect(indexOnDisk()['promoted-20260301-kept']).toEqual(promoted);
    expect(indexOnDisk()[finished]).toEqual({
      problem: `Problem ${finished}`,
      name: 'finished',
      createdAt: '2026-02-06T10:00:00.000Z',
      finalizedAt: '2026-02-06T12:00:00.000Z',
      selectedBranch: 'a',
      phase: 'done',
      filePaths: { jsonl: `${finished}.jsonl`, markdown: '20260206-finished.md' },
    });
    expect(snapshot()).toEqual(before);
    expect((await pm.getPlan('dp-lost', 'jsonl')).found).toBe(true);
  });

  it('writes nothing once the index is complete', async () => {
    await writeLog('dp-lost');
    await pm.listPlans();
    await utimes(file(INDEX), new Date(0), new Date(0));
    await new PersistenceManager().listPlans();
    expect(statSync(file(INDEX)).mtimeMs).toBe(0);
  });

  it('reads an unusable log once, and again only after it changes', async () => {
    await writeLog('dp-broken', 'not json\n');
    await pm.listPlans();
    await pm.listPlans();
    expect(reportsOf('dp-broken.jsonl')).toBe(1);
    expect(existsSync(file(INDEX))).toBe(false);

    await writeLog('dp-broken');
    expect((await pm.listPlans()).total).toBe(1);
  });

  it('uses the last whole event of a log that ends mid-write', async () => {
    await writeLog('dp-torn', `${eventLine('dp-torn', { phase: 'explore' })}{"timestamp":"2026`);
    expect((await pm.readIndex())['dp-torn']?.phase).toBe('explore');
  });

  it('ignores a log whose name is not its session ID', async () => {
    await writeLog('dp-copy 2', eventLine('dp-copy'));
    expect(await pm.readIndex()).toEqual({});
  });

  it('repairs an entry whose finalize update was lost', async () => {
    const id = 'dp-20260206-stale';
    await writeIndex({ [id]: entryFor(id) });
    await writeLog(id, eventLine(id) + eventLine(id, { phase: 'done' }));
    await writeFile(file('20260206-stale.md'), '# Plan: Stale');
    const result = await pm.listPlans({ status: 'complete' });
    expect(result.plans.map((p) => p.id)).toEqual([id]);
    expect((await pm.getPlan(id)).content).toBe('# Plan: Stale');
  });

  it('answers from memory when the directory is read-only', async () => {
    await writeLog('dp-lost');
    await chmod(dir, 0o555);
    try {
      expect((await pm.listPlans()).total).toBe(1);
    } finally {
      await chmod(dir, 0o755);
    }
    expect(existsSync(file(INDEX))).toBe(false);
  });

  it('does not bring archived sessions back', async () => {
    await writeLog('dp-lost');
    await pm.archivePlans({ sessionIds: ['dp-lost'], dryRun: false });
    expect(existsSync(file('archive/2026/dp-lost.jsonl'))).toBe(true);
    expect((await pm.listPlans()).total).toBe(0);
  });
});

describe('archiving', () => {
  it.each([{}, { source: 'all' as const }])(
    'refuses to archive everything with %j',
    async (options) => {
      await writeLog('dp-active');
      await writeFile(file('cc-plan.md'), '# CC plan');
      await expect(pm.archivePlans({ ...options, dryRun: false })).rejects.toThrow(
        'needs a filter'
      );
      expect(existsSync(file('dp-active.jsonl'))).toBe(true);
      expect(existsSync(file('cc-plan.md'))).toBe(true);
      // The preview stays available, because it moves nothing.
      expect((await pm.archivePlans(options)).archived.length).toBeGreaterThan(0);
    }
  );

  it('never overwrites an archived file, and keeps the files of one plan together', async () => {
    const id = 'dp-20260206-twice';
    await mkdir(file('archive/2026'), { recursive: true });
    await writeFile(file('archive/2026/20260206-twice.md'), 'first');
    await writeFile(file('archive/2026/20260206-twice-2.md'), 'second');
    await writeLog(id, eventLine(id, { phase: 'done' }));
    await writeFile(file('20260206-twice.md'), 'third');

    const result = await pm.archivePlans({ sessionIds: [id], dryRun: false });

    const archived = (name: string) => readFile(file(`archive/2026/${name}`), 'utf8');
    expect(await archived('20260206-twice.md')).toBe('first');
    expect(await archived('20260206-twice-2.md')).toBe('second');
    expect(await archived('20260206-twice-3.md')).toBe('third');
    expect(await archived(`${id}-3.jsonl`)).toBe(eventLine(id, { phase: 'done' }));
    expect(result.archived[0]).toEqual({
      sessionId: id,
      files: [`${id}.jsonl`, '20260206-twice.md'],
      archivedAs: [`${id}-3.jsonl`, '20260206-twice-3.md'],
      year: '2026',
    });
  });

  it('never overwrites an archived Claude Code plan', async () => {
    await mkdir(file('archive/2026'), { recursive: true });
    await writeFile(file('archive/2026/20260101-plan.md'), 'first');
    await writeFile(file('20260101-plan.md'), 'second');
    await pm.archivePlans({ source: 'cc', dryRun: false });
    expect(await readFile(file('archive/2026/20260101-plan.md'), 'utf8')).toBe('first');
    expect(await readFile(file('archive/2026/20260101-plan-2.md'), 'utf8')).toBe('second');
  });

  it('goes on with the next plan when one cannot be moved', async () => {
    await writeLog('dp-first');
    await writeLog('dp-third');
    await writeLog('dp-second', eventLine('dp-second', { createdAt: '2025-02-06T10:00:00.000Z' }));
    await mkdir(file('archive'));
    await writeFile(file('archive/2025'), 'a file where the folder should be');
    const sessionIds = ['dp-first', 'dp-second', 'constructor', 'dp-third'];
    const { archived, skipped } = await pm.archivePlans({ sessionIds, dryRun: false });
    expect(archived.map(({ sessionId }) => sessionId)).toEqual(['dp-first', 'dp-third']);
    expect(skipped).toEqual([
      'constructor: not found in index',
      expect.stringMatching(/^dp-second: (?:EEXIST|ENOTDIR)/),
    ]);
    expect(Object.keys(indexOnDisk())).toEqual(['dp-second']);
    expect(existsSync(file('dp-second.jsonl'))).toBe(true);
  });

  it('says which file of a plan was moved before another could not be', async () => {
    await writeLog('dp-half');
    // The archive folder cannot be moved into itself.
    await writeIndex({
      'dp-half': entryFor('dp-half', {
        filePaths: { jsonl: 'dp-half.jsonl', markdown: 'archive' },
      }),
    });
    await mkdir(file('archive'));
    const { archived, skipped } = await pm.archivePlans({ source: 'yggdrasil', dryRun: false });
    expect(archived).toEqual([]);
    expect(skipped).toEqual([
      expect.stringMatching(/^dp-half: .*Already in archive\/2026: dp-half\.jsonl$/),
    ]);
    expect(Object.keys(indexOnDisk())).toEqual(['dp-half']);
  });

  it.each([true, false])('skips a name too long to get a number (dry run: %s)', async (dryRun) => {
    const long = `20260101-${'x'.repeat(243)}.md`; // 255 characters
    await mkdir(file('archive/2026'), { recursive: true });
    await writeFile(file(`archive/2026/${long}`), 'first');
    await writeFile(file(long), 'second');
    await writeFile(file('20260101-plan.md'), 'plan');
    const { archived, skipped } = await pm.archivePlans({ source: 'cc', dryRun });
    expect(archived.map(({ files }) => files)).toEqual([['20260101-plan.md']]);
    expect(skipped).toEqual([expect.stringContaining('too long to get a number')]);
    expect(await readFile(file(long), 'utf8')).toBe('second');
  });
});

describe('the status of promoted plans', () => {
  it('counts them as complete, not in progress', async () => {
    await writeIndex({ 'promoted-20260301-kept': promoted, 'dp-open': entryFor('dp-open') });
    const complete = await pm.listPlans({ status: 'complete' });
    const inProgress = await pm.listPlans({ status: 'in-progress' });
    expect(complete.plans.map((p) => p.id)).toEqual(['promoted-20260301-kept']);
    expect(inProgress.plans.map((p) => p.id)).toEqual(['dp-open']);
  });
});
