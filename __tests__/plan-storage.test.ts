import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import fs, { chmod, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PersistenceManager, type PlanIndexEntry, type PlansIndex } from '../persistence.js';
import { planToMarkdown } from '../plan-markdown.js';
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

function sessionWith(sessionId: string, overrides: Partial<PlanningSession>): PlanningSession {
  return {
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
}

const planOf = (sessionId: string, overrides: Partial<PlanningSession>) =>
  planToMarkdown(sessionWith(sessionId, overrides));

function eventLine(sessionId: string, overrides: Partial<PlanningSession> = {}): string {
  const session = sessionWith(sessionId, overrides);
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

type Answer = { isError?: boolean; content: Array<{ text: string }> };

const callArchivePlans = (calls: object[]) =>
  callServer(calls.map((args) => ['archive_plans', args]));

/** Send all calls to a real server at once. Returns the answers in the order in which they came. */
async function callServer(calls: Array<[tool: string, args: object]>): Promise<Answer[]> {
  const child = startWorker('server');
  const clientInfo = { name: 'test', version: '1' };
  const params = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo };
  const requests = [
    { id: 0, method: 'initialize', params },
    { method: 'notifications/initialized' },
    ...calls.map(([name, args], i) => ({
      id: i + 1,
      method: 'tools/call',
      params: { name, arguments: args },
    })),
  ];
  for (const request of requests) {
    child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', ...request })}\n`);
  }
  const answers: Answer[] = [];
  for await (const line of createInterface({ input: child.stdout! })) {
    const { id, result } = JSON.parse(line) as { id: number; result: Answer };
    if (id > 0) answers.push(result);
    if (answers.length === calls.length) break;
  }
  return answers;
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
    const failure = await impatient.updateIndex('dp-blocked', entryFor('dp-blocked'));
    expect(failure).toBe('Another server is holding the lock of the plans index.');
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
    await expect(pm.listPlans()).rejects.toThrow('is not a regular file');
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
    await writeFile(file('20260206-finished.md'), planOf(finished, done as object));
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
    await writeFile(file('20260206-stale.md'), planOf(id, { phase: 'done' }));
    const result = await pm.listPlans({ status: 'complete' });
    expect(result.plans.map((p) => p.id)).toEqual([id]);
    expect(await pm.getPlan(id)).toMatchObject({ format: 'markdown' });
  });

  it('knows a Markdown file by its text, which is the same since version 1.0.0', () => {
    const text = planOf('dp-golden01', {
      problem: 'The problem',
      context: 'The context',
      constraints: ['Small'],
      clarifications: [{ question: 'Why?' }, { question: 'When?', answer: 'Now' }],
      approaches: [
        { branchId: 'a', name: 'Alpha', description: '', pros: ['Fast'], cons: ['New'] },
        { branchId: 'b', name: 'Beta', description: '', pros: [], cons: [] },
      ],
      evaluations: ['a', 'b'].map((branchId) => ({
        branchId,
        scores: { feasibility: 7, completeness: 8, coherence: 6, risk: 2.5 },
        weightedScore: 7.1,
        rationale: 'Because',
        recommendation: 'pursue',
      })),
      selectedApproach: 'a',
      steps: [
        { title: 'One', description: 'First' },
        { title: 'Two', description: '', files: ['x', 'y'], dependencies: [1], complexity: 'low' },
      ],
      risks: [{ description: 'Late', mitigation: 'Start' }],
      assumptions: ['Time'],
      successCriteria: ['Done'],
    });
    const scores =
      '| Criterion | Score |\n|-----------|-------|\n| Feasibility | 7/10 |\n' +
      '| Completeness | 8/10 |\n| Coherence | 6/10 |\n| Risk | 2.5/10 |';
    // If this has to change, the repair must still know the text of the earlier versions.
    expect(text).toBe(
      [
        '# Plan: Alpha\n\n## Problem\nThe problem\n\n## Context\nThe context',
        '## Constraints\n- Small',
        '## Clarifications\n\n| Question | Answer |\n|----------|--------|',
      ].join('\n\n') +
        '\n| Why? | Pending |\n| When? | Now |\n\n' +
        [
          '## Selected Approach: Alpha\n\n**Score:** 7.10/10\n**Rationale:** Because',
          `**Recommendation:** pursue\n\n${scores}\n\n**Pros:**\n- Fast\n\n**Cons:**\n- New\n`,
          '## Rejected Approaches\n\n### Beta',
          '**Score:** 7.10/10 | **Recommendation:** pursue\n**Rationale:** Because\n',
          '## Implementation Steps\n\n### Step 1: One\nFirst\n\n### Step 2: Two\n',
          '- **Files:** x, y\n- **Depends on:** Step 1\n- **Complexity:** low\n',
          '## Risks\n\n| Risk | Mitigation |\n|------|------------|\n| Late | Start |\n',
          '## Assumptions\n- Time\n\n## Success Criteria\n- [ ] Done\n',
        ].join('\n')
    );
  });

  it.each([
    ['has another text', 'done', '# Another plan'],
    ['belongs to a session that is not finished', 'evaluate', planOf('dp-20260206-other', {})],
  ] as const)('gives a session no Markdown file that %s', async (_, phase, plan) => {
    const id = 'dp-20260206-other';
    await writeLog(id, eventLine(id, { phase }));
    await writeFile(file('20260206-other.md'), plan);
    expect((await pm.readIndex())[id]).toMatchObject({ phase, filePaths: { markdown: null } });
    expect(await pm.getPlan(id)).toMatchObject({ found: true, format: 'jsonl' });
    // The name goes with a session log, so the file is no Claude Code plan either.
    expect((await pm.listPlans({ source: 'cc' })).plans).toEqual([]);
    expect((await pm.archivePlans({ source: 'cc', dryRun: false })).archived).toEqual([]);
    await expect(pm.promotePlan('20260206-other.md', 'mine')).rejects.toThrow('plan of a session');
    expect(readFileSync(file('20260206-other.md'), 'utf8')).toBe(plan);
  });

  it('gives a session no Markdown file that another entry has', async () => {
    const id = 'dp-20260206-shared';
    await writeLog(id, eventLine(id, { phase: 'done' }));
    await writeFile(file('20260206-shared.md'), planOf(id, { phase: 'done' }));
    const filePaths = { jsonl: '', markdown: '20260206-shared.md' };
    await writeIndex({ 'promoted-20260206-shared': { ...promoted, filePaths } });
    expect((await pm.readIndex())[id]).toMatchObject({
      phase: 'done',
      filePaths: { markdown: null },
    });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'decides about a Markdown file only when it can be read',
    async () => {
      const id = 'dp-20260206-hidden';
      const markdown = file('20260206-hidden.md');
      await writeLog(id, eventLine(id, { phase: 'done' }));
      await writeFile(markdown, planOf(id, { phase: 'done' }));
      await chmod(markdown, 0o000);
      expect((await pm.listPlans({ source: 'all' })).plans).toEqual([]);
      await pm.updateIndex('dp-new', entryFor('dp-new'));
      expect(Object.keys(indexOnDisk())).toEqual(['dp-new']);
      await chmod(markdown, 0o644);
      expect((await pm.readIndex())[id]?.filePaths.markdown).toBe('20260206-hidden.md');
    }
  );

  const isRoot = process.getuid?.() === 0; // Root may write everywhere.
  it.skipIf(isRoot)('answers from memory when the directory is read-only', async () => {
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

  it('waits for the planning steps that were sent before, and so does promoting', async () => {
    const id = 'dp-20260206-busy';
    const approach = { branchId: 'a', name: 'Alpha', description: '', pros: [], cons: [] };
    await writeLog(id, eventLine(id, { phase: 'evaluate', approaches: [approach] }));
    await writeFile(file('silly-parrot.md'), '# Plan');
    const answers = await callServer([
      ['deep_planning', { phase: 'finalize', selectedBranch: 'a', sessionId: id }],
      ['promote_plan', { filename: 'silly-parrot.md', name: 'promoted' }],
      ['archive_plans', { sessionIds: JSON.stringify([id]), dryRun: 'false' }],
    ]);
    expect(answers.map(({ content }) => content[0]!.text)).toEqual([
      expect.stringContaining('Plan finalized'),
      expect.stringContaining('-promoted.md'),
      expect.stringContaining('"totalFiles": 2'),
    ]);
    expect(Object.keys(indexOnDisk())).toEqual([expect.stringMatching(/^promoted-/)]);
    expect(readdirSync(file('archive/2026')).toSorted()).toEqual([
      '20260206-busy.md',
      `${id}.jsonl`,
    ]);
  });

  it('leaves a file that a plan outside the selection has too', async () => {
    const filePaths = { jsonl: '', markdown: '20260206-shared.md' };
    const entries = {
      'dp-20260206-shared': entryFor('dp-20260206-shared', {
        filePaths: { ...filePaths, jsonl: 'dp-20260206-shared.jsonl' },
      }),
      'promoted-20260206-shared': { ...promoted, filePaths },
    };
    await writeIndex(entries);
    await writeLog('dp-20260206-shared');
    await writeFile(file('20260206-shared.md'), '# Shared');
    for (const source of ['yggdrasil', 'promoted'] as const) {
      const { archived, skipped } = await pm.archivePlans({ source, dryRun: false });
      expect(archived).toEqual([]);
      expect(skipped).toEqual([expect.stringContaining('"20260206-shared.md" also belongs to')]);
    }
    expect(indexOnDisk()).toEqual(entries);
    const sessionIds = ['dp-20260206-shared', 'promoted-20260206-shared'];
    expect((await pm.archivePlans({ sessionIds })).skipped).toEqual([]);
  });

  describe('a plan must meet every filter', () => {
    const old = '2020-01-01T10:00:00.000Z';
    const recent = new Date().toISOString();

    beforeEach(async () => {
      await writeIndex({ 'promoted-20260301-kept': { ...promoted, createdAt: old } });
      await writeFile(file('20260301-kept.md'), '# Kept');
      await writeLog('dp-old', eventLine('dp-old', { createdAt: old }));
      await writeLog('dp-new', eventLine('dp-new', { createdAt: recent }));
      await writeLog('dp-unnamed', eventLine('dp-unnamed', { createdAt: old }));
    });

    const sessionIds = ['dp-old', 'dp-new', 'promoted-20260301-kept'];
    it.each([
      [{ source: 'yggdrasil' }, ['dp-old', 'dp-new'], [/^promoted-.*"promoted", not "yggdrasil"$/]],
      [{ source: 'promoted' }, ['promoted-20260301-kept'], [/^dp-old: /, /^dp-new: /]],
      [{ source: 'cc' }, [], [/^dp-old: /, /^dp-new: /, /^promoted-/]],
      [{ olderThan: 30 }, ['dp-old', 'promoted-20260301-kept'], [/^dp-new: .* 30 days$/]],
      [{ source: 'yggdrasil', olderThan: 30 }, ['dp-old'], [/^dp-new: /, /^promoted-/]],
      [{ source: 'all' }, sessionIds, []],
    ] as const)('sessionIds with %j', async (filters, expected, reasons) => {
      for (const dryRun of [true, false]) {
        const { archived, skipped } = await pm.archivePlans({ ...filters, sessionIds, dryRun });
        expect(archived.map(({ sessionId }) => sessionId)).toEqual(expected);
        expect(skipped).toEqual(reasons.map((reason) => expect.stringMatching(reason) as string));
      }
      expect(existsSync(file('dp-unnamed.jsonl'))).toBe(true);
      const left = sessionIds.filter((id) => !(expected as readonly string[]).includes(id));
      expect(Object.keys(indexOnDisk()).toSorted()).toEqual(['dp-unnamed', ...left].toSorted());
    });

    it('an ID that is given twice counts once', async () => {
      const ids = ['dp-old', 'dp-old', 'dp-gone', 'dp-gone'];
      const { archived, skipped } = await pm.archivePlans({ sessionIds: ids, dryRun: false });
      expect(archived.map(({ sessionId }) => sessionId)).toEqual(['dp-old']);
      expect(skipped).toEqual(['dp-gone: not found in index']);
    });

    it('a plan without a readable date is never old enough', async () => {
      await writeIndex({ 'dp-odd': entryFor('dp-odd', { createdAt: 'last week' }) });
      await writeLog('dp-odd');
      for (const filters of [{}, { sessionIds: ['dp-odd'] }]) {
        const { skipped } = await pm.archivePlans({ ...filters, olderThan: 30, dryRun: false });
        expect(skipped).toEqual(['dp-odd: its date cannot be read']);
      }
      expect(existsSync(file('dp-odd.jsonl'))).toBe(true);
    });

    it('the age has a limit, so that it is a date', async () => {
      await writeFile(file('cc.md'), '# Plan');
      const farthest = { source: 'all', olderThan: 100_000_000, dryRun: false } as const;
      expect(await pm.archivePlans(farthest)).toMatchObject({ archived: [], skipped: [] });
      for (const olderThan of [100_000_001, 1e300, Number.NaN]) {
        await expect(pm.archivePlans({ ...farthest, olderThan })).rejects.toThrow('at most');
      }
      expect(existsSync(file('dp-old.jsonl'))).toBe(true);
    });

    it('a Claude Code plan is as old as its file', async () => {
      const day = 86_400_000;
      const names = { '20200101-new.md': 0.5, '20200101-old.md': 1.01, '29990101-old.md': 1.01 };
      for (const [name, days] of Object.entries(names)) {
        await writeFile(file(name), '# Plan');
        const changed = new Date(Date.now() - days * day);
        await utimes(file(name), changed, changed);
      }
      const { archived } = await pm.archivePlans({ source: 'cc', olderThan: 1, dryRun: false });
      expect(archived.flatMap(({ files }) => files).toSorted()).toEqual([
        '20200101-old.md',
        '29990101-old.md',
      ]);
    });

    it.each([
      ['changed', 'it is not older than 30 days'],
      ['replaced', 'it was replaced just now'],
    ])('a Claude Code plan that is %s at the last moment stays', async (change, reason) => {
      const name = '20200101-late.md';
      const longAgo = new Date(old);
      await writeFile(file(name), '# Plan');
      await utimes(file(name), longAgo, longAgo);
      const { mkdir: makeFolder } = fs;
      vi.spyOn(fs, 'mkdir').mockImplementation(async (folder, options) => {
        if (String(folder).includes('archive')) {
          await writeFile(file('new'), '# New');
          if (change === 'replaced') {
            await utimes(file('new'), longAgo, longAgo);
            await fs.rename(file('new'), file(name));
          } else {
            await writeFile(file(name), '# New');
          }
        }
        return makeFolder(folder, options);
      });
      syncBuiltinESMExports();
      const { archived, skipped } = await pm.archivePlans({
        source: 'cc',
        olderThan: 30,
        dryRun: false,
      });
      vi.mocked(fs.mkdir).mockRestore();
      syncBuiltinESMExports();
      expect(archived).toEqual([]);
      expect(skipped).toEqual([`cc:${name}: ${reason}`]);
      expect(readFileSync(file(name), 'utf8')).toBe('# New');
    });

    it('a run over all plans archives what its preview says', async () => {
      // This file is no Claude Code plan while the log is there. The log moves first.
      await writeLog('dp-20200101-edited', eventLine('dp-20200101-edited', { createdAt: old }));
      await writeFile(file('20200101-edited.md'), '# Edited');
      await utimes(file('20200101-edited.md'), new Date(0), new Date(0));
      const filters = { source: 'all', olderThan: 30 } as const;
      const preview = await pm.archivePlans(filters);
      expect(await pm.archivePlans({ ...filters, dryRun: false })).toEqual({
        ...preview,
        dryRun: false,
      });
      expect(existsSync(file('20200101-edited.md'))).toBe(true);
    });

    it('a folder is not archived as a plan', async () => {
      await mkdir(file('folder.md'));
      await writeIndex({
        'dp-old': entryFor('dp-old', {
          filePaths: { jsonl: 'dp-old.jsonl', markdown: 'folder.md' },
        }),
      });
      const { archived, skipped } = await pm.archivePlans({
        source: 'yggdrasil',
        olderThan: 30,
        dryRun: false,
      });
      expect(archived.map(({ sessionId }) => sessionId)).toEqual(['dp-unnamed']);
      expect(skipped).toEqual(['dp-old: "folder.md" is not a regular file.']);
      expect(existsSync(file('dp-old.jsonl'))).toBe(true);
    });

    // Through the server, because that is where the text becomes a list.
    it('an empty sessionIds is an error and moves nothing', async () => {
      const before = readdirSync(dir).toSorted();
      const answers = await callArchivePlans(
        ['', ' ', '[]', 'null', '"dp-old"'].map((ids) => ({
          sessionIds: ids,
          source: 'yggdrasil',
          dryRun: 'false',
        }))
      );
      expect(answers).toHaveLength(5);
      for (const { isError, content } of answers) {
        expect(isError).toBe(true);
        expect(content[0]!.text).toMatch(/^sessionIds must be a JSON array with at least one/);
      }
      expect(readdirSync(dir).toSorted()).toEqual(before);

      const [answer] = await callArchivePlans([{ sessionIds: '["dp-old"]', source: 'yggdrasil' }]);
      expect(answer!.content[0]!.text).toContain('dp-old.jsonl');
      expect(answer!.content[0]!.text).not.toContain('dp-unnamed');
    });
  });

  it('never overwrites an archived file, and keeps the files of one plan together', async () => {
    const id = 'dp-20260206-twice';
    await mkdir(file('archive/2026'), { recursive: true });
    await writeFile(file('archive/2026/20260206-twice.md'), 'first');
    await writeFile(file('archive/2026/20260206-twice-2.md'), 'second');
    await writeLog(id, eventLine(id, { phase: 'done' }));
    await writeFile(file('20260206-twice.md'), planOf(id, { phase: 'done' }));

    const result = await pm.archivePlans({ sessionIds: [id], dryRun: false });

    const archived = (name: string) => readFile(file(`archive/2026/${name}`), 'utf8');
    expect(await archived('20260206-twice.md')).toBe('first');
    expect(await archived('20260206-twice-2.md')).toBe('second');
    expect(await archived('20260206-twice-3.md')).toBe(planOf(id, { phase: 'done' }));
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
    await writeFile(file('half.md'), '# Half');
    await writeIndex({
      'dp-half': entryFor('dp-half', {
        filePaths: { jsonl: 'dp-half.jsonl', markdown: 'half.md' },
      }),
    });
    const { rename } = fs;
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (from === file('half.md')) throw new Error('EIO: i/o error, rename');
      await rename(from, to);
    });
    syncBuiltinESMExports();
    const { archived, skipped } = await pm.archivePlans({ source: 'yggdrasil', dryRun: false });
    vi.mocked(fs.rename).mockRestore();
    syncBuiltinESMExports();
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
