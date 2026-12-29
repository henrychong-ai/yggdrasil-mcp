import { deepStrictEqual } from 'node:assert';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PersistenceManager, type PlanIndexEntry } from '../persistence.js';
import { planToMarkdown } from '../plan-markdown.js';
import { DeepPlanningServer, type PlanningSession } from '../planning.js';

/**
 * No tool call, and no content of a file in the plans folder, may make the server read, write or
 * move anything outside that folder. The plans folder of each test lies in a parent folder, whose
 * other files stand for the rest of the disk: afterEach checks that they have not changed.
 */

const INDEX = 'yggdrasil-plans-index.json';
const SECRET = '# Private title\nprivate text';
const LONG = 'x'.repeat(5000);

let parent: string;
let dir: string;
let pm: PersistenceManager;
/** The files outside the plans folder, with their contents. */
let outside: Record<string, string>;

const inside = (name: string) => path.join(dir, name);
const write = (name: string, content: string) => writeFile(inside(name), content);
const read = (name: string) => readFileSync(inside(name), 'utf8');
const readIndex = () => JSON.parse(read(INDEX)) as Record<string, PlanIndexEntry>;

async function writeOutside(name: string, content: string): Promise<string> {
  outside[name] = content;
  await writeFile(path.join(parent, name), content);
  return path.join(parent, name);
}

beforeEach(async () => {
  parent = await mkdtemp(path.join(tmpdir(), 'ygg-contain-'));
  dir = path.join(parent, 'plans');
  await mkdir(dir);
  outside = {};
  vi.stubEnv('YGGDRASIL_PLANS_DIR', dir);
  vi.stubEnv('DISABLE_THOUGHT_LOGGING', 'true');
  vi.spyOn(console, 'error').mockImplementation(vi.fn());
  pm = new PersistenceManager();
});

afterEach(async () => {
  const now = readdirSync(parent).filter((name) => lstatSync(path.join(parent, name)).isFile());
  const contents = now.map((name) => [name, readFileSync(path.join(parent, name), 'utf8')]);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(parent, { recursive: true, force: true });
  deepStrictEqual(Object.fromEntries(contents), outside, 'A file outside the plans folder changed');
});

function eventLine(sessionId: string, overrides: Partial<PlanningSession> = {}): string {
  const session = {
    sessionId,
    problem: `Problem ${sessionId}`,
    constraints: [],
    phase: 'evaluate',
    clarifications: [],
    approaches: [{ branchId: 'a', name: 'Alpha', description: '', pros: [], cons: [] }],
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

function entry(jsonl: string, markdown: string | null, phase = 'done'): PlanIndexEntry {
  const createdAt = '2026-02-06T10:00:00.000Z';
  return {
    problem: 'Problem',
    createdAt,
    finalizedAt: createdAt,
    selectedBranch: 'a',
    phase,
    filePaths: { jsonl, markdown },
  };
}

const writeIndex = (index: Record<string, unknown>) =>
  write(INDEX, `${JSON.stringify(index, null, 2)}\n`);

/** Make one deep_planning call. */
async function step(args: Record<string, unknown>, server = new DeepPlanningServer()) {
  const result = await server.processPlanningStep(args as never);
  const { text } = result.content[0]!;
  return { text, isError: result.isError ?? false, ...(JSON.parse(text) as { status: string }) };
}
const finalize = (sessionId: string, format = 'markdown') =>
  step({ phase: 'finalize', selectedBranch: 'a', sessionId, format });

const BAD_NAMES: Array<[string, string]> = [
  ['a parent folder', '../victim'],
  ['a detour through the folder', 'sub/../../victim'],
  ['a subfolder', 'sub/victim'],
  ['the current folder', './victim'],
  ['a backslash', String.raw`..\victim`],
  ['an absolute path', '/etc/victim'],
  ['a drive path', String.raw`C:\victim`],
  ['one dot', '.'],
  ['two dots', '..'],
  ['dots and spaces', '.. .'],
  ['a null character', 'victim\0'],
  ['a line break', 'victim\nx'],
  ['a very long name', LONG],
];

describe('a session name in a tool call', () => {
  it.each([['nothing', ''], ...BAD_NAMES])('get_plan refuses %s', async (_, name) => {
    await writeOutside('victim.jsonl', eventLine('victim'));
    const answer = await pm.getPlan(name, 'jsonl');
    expect(answer.found).toBe(false);
    expect(answer.content).toContain('not a plain name');
    expect(answer.content.length).toBeLessThan(300);
  });

  it.each(BAD_NAMES)('deep_planning refuses %s', async (_, name) => {
    await writeOutside('victim.jsonl', eventLine(name));
    const answer = await finalize(name);
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain('not a plain name');
    expect(answer.text.length).toBeLessThan(600);
    expect(readdirSync(dir)).toEqual([]);
  });

  it.each([['nothing', ''], ...BAD_NAMES])('archive_plans refuses %s', async (_, name) => {
    await write('dp-abcdefgh.jsonl', eventLine('dp-abcdefgh'));
    const sessionIds = [name, 'dp-abcdefgh'];
    const { archived, skipped } = await pm.archivePlans({ sessionIds, dryRun: false });
    expect(archived.map(({ sessionId }) => sessionId)).toEqual(['dp-abcdefgh']);
    expect(skipped).toEqual([expect.stringMatching(/^sessionIds\[0\]: .*not a plain name/)]);
    expect(skipped[0]!.length).toBeLessThan(300);
  });

  it('says the same whether or not the file outside exists', async () => {
    const without = await finalize('../victim');
    await writeOutside('victim.jsonl', eventLine('../victim'));
    expect((await finalize('../victim')).text).toBe(without.text);
  });
});

describe('a session name in a log', () => {
  it.each([
    ['another file outside', 'dp-20260101-/../../victim'],
    ['another session', 'dp-20260101-other'],
    ['no name', undefined],
  ])('is refused when it is %s', async (_, name) => {
    await writeOutside('victim.md', 'original');
    await writeOutside('victim.jsonl', 'original');
    const log = eventLine('dp-abcdefgh', { sessionId: name as string });
    await write('dp-abcdefgh.jsonl', log);
    for (const format of ['markdown', 'json']) {
      const answer = await finalize('dp-abcdefgh', format);
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain('not found');
    }
    expect(readdirSync(dir)).toEqual(['dp-abcdefgh.jsonl']);
    expect(read('dp-abcdefgh.jsonl')).toBe(log);
  });

  it('does not lead outside through the creation date', async () => {
    // The Markdown file of an unnamed session is <date>-<session ID>.md, with ten characters of date.
    await mkdir(path.join(parent, 'a'));
    await write('dp-abcdefgh.jsonl', eventLine('dp-abcdefgh', { createdAt: 'x/../../a/' }));
    expect((await finalize('dp-abcdefgh')).isError).toBe(true);
    expect(readdirSync(path.join(parent, 'a'))).toEqual([]);
    expect(existsSync(inside(INDEX))).toBe(false);
  });
});

describe('a file name in the index', () => {
  it.each(BAD_NAMES)('is not read when it is %s', async (_, name) => {
    await writeOutside('victim', SECRET);
    await writeIndex({ 'dp-abcdefgh': entry(name, name) });
    for (const format of ['jsonl', 'markdown'] as const) {
      const { found, content } = await pm.getPlan('dp-abcdefgh', format);
      expect(found).toBe(false);
      expect(content).toBe('No plan found with sessionId "dp-abcdefgh".');
    }
  });

  it.each([
    ['log', '../victim.jsonl', '20260206-dp-abcdefgh.md'],
    ['Markdown', 'dp-abcdefgh.jsonl', '../victim.md'],
  ])('is not used when only the %s name is bad', async (_, jsonl, markdown) => {
    await writeIndex({ 'dp-abcdefgh': entry(jsonl, markdown) });
    expect((await pm.listPlans()).plans).toEqual([]);
    expect((await pm.getPlan('dp-abcdefgh')).content).toContain('No plan found');
  });

  it('is not moved when it is outside, and the entry is kept in the copy of the index', async () => {
    await writeOutside('victim.jsonl', SECRET);
    await writeOutside('victim.md', SECRET);
    const hostile = { 'dp-abcdefgh': entry('../victim.jsonl', '../victim.md') };
    await writeIndex(hostile);
    const { archived } = await pm.archivePlans({ source: 'yggdrasil', dryRun: false });
    expect(archived).toEqual([]);
    expect(readIndex()).toEqual({});
    const copies = readdirSync(dir).filter((name) => name.includes('damaged'));
    expect(copies).toHaveLength(1);
    expect(JSON.parse(read(copies[0]!))).toEqual(hostile);
  });

  it('is replaced by the right one when the session has a log', async () => {
    await writeOutside('victim.md', SECRET);
    const log = eventLine('dp-abcdefgh', { phase: 'done' });
    const plan = planToMarkdown((JSON.parse(log) as { session: PlanningSession }).session);
    await write('dp-abcdefgh.jsonl', log);
    await write('20260206-dp-abcdefgh.md', plan);
    await writeIndex({
      'dp-abcdefgh': entry('dp-abcdefgh.jsonl', '../victim.md'),
      'dp-20260206-good': entry('dp-20260206-good.jsonl', null),
    });
    expect((await pm.getPlan('dp-abcdefgh')).content).toBe(plan);
    expect(Object.keys(readIndex()).toSorted()).toEqual(['dp-20260206-good', 'dp-abcdefgh']);
    expect(readIndex()['dp-abcdefgh']?.filePaths).toEqual({
      jsonl: 'dp-abcdefgh.jsonl',
      markdown: '20260206-dp-abcdefgh.md',
    });
  });

  it('is not used when the entry itself has a path as its name', async () => {
    await write('kept.md', '# Kept');
    await writeIndex({ '../victim': entry('', 'kept.md', 'promoted') });
    expect((await pm.listPlans()).plans).toEqual([]);
    expect(read('kept.md')).toBe('# Kept');
  });

  it('does not lead out of the archive folder through the year', async () => {
    await write('dp-abcdefgh.jsonl', eventLine('dp-abcdefgh'));
    const forged = { ...entry('dp-abcdefgh.jsonl', null), createdAt: '../.' };
    await writeIndex({ 'dp-abcdefgh': forged });
    const { archived, skipped } = await pm.archivePlans({ source: 'yggdrasil', dryRun: false });
    expect(archived).toEqual([]);
    expect(skipped).toEqual([expect.stringMatching(/^dp-abcdefgh: .*not a plain name/)]);
    expect(existsSync(inside('dp-abcdefgh.jsonl'))).toBe(true);
  });
});

describe('an index that repair must not spoil', () => {
  it.each(['', '.', '..', ' '])('has no entry for a log named %j', async (sessionId) => {
    await write(`${sessionId}.jsonl`, eventLine(sessionId));
    await write('dp-abcdefgh.jsonl', eventLine('dp-abcdefgh'));
    for (let i = 0; i < 2; i++) {
      expect((await pm.listPlans()).plans.map(({ id }) => id)).toEqual(['dp-abcdefgh']);
    }
    expect(readdirSync(dir).filter((name) => name.includes('damaged'))).toEqual([]);
  });

  it.each(['constructor', 'toString', '__proto__'])('has no plan called %s', async (name) => {
    for (const format of ['jsonl', 'markdown'] as const) {
      const content = `No plan found with sessionId "${name}".`;
      expect(await pm.getPlan(name, format)).toMatchObject({ found: false, content });
    }
  });
});

describe('the file name in promote_plan', () => {
  it.each([['nothing', ''], ...BAD_NAMES])('is refused when it is %s', async (_, name) => {
    await writeOutside('victim.md', SECRET);
    await mkdir(inside('sub'));
    for (const file of ['sub/victim.md', 'victim.md']) await write(file, '# Plan');
    const filename = /^[. ]*$/.test(name) ? name : `${name}.md`;
    const error = await pm.promotePlan(filename, 'new').catch((e: unknown) => e as Error);
    expect(String(error)).toContain('not a plain name');
    expect(String(error).length).toBeLessThan(300);
    expect(readdirSync(dir).toSorted()).toEqual(['sub', 'victim.md']);
    expect(readdirSync(inside('sub'))).toEqual(['victim.md']);
  });

  it('cannot get round the check for tracked plans', async () => {
    await write('20260206-done.md', '# Done');
    await writeIndex({ 'dp-20260206-done': entry('', '20260206-done.md') });
    await expect(pm.promotePlan('./20260206-done.md', 'new')).rejects.toThrow('not a plain name');
    expect(read('20260206-done.md')).toBe('# Done');
  });
});

// Creating a link needs extra rights on Windows.
describe.skipIf(process.platform === 'win32')('a link in the plans folder', () => {
  it('is not followed to resume a session or to write its log', async () => {
    const target = await writeOutside('victim.jsonl', eventLine('dp-abcdefgh'));
    await symlink(target, inside('dp-abcdefgh.jsonl'));
    expect((await finalize('dp-abcdefgh')).isError).toBe(true);
    await pm.appendEvent(JSON.parse(eventLine('dp-abcdefgh')).session as PlanningSession);
    expect((await pm.listPlans()).plans).toEqual([]);
  });

  it('that takes the place of the log stops the session before a step changes anything', async () => {
    const target = await writeOutside('victim.jsonl', SECRET);
    await write('dp-abcdefgh.jsonl', eventLine('dp-abcdefgh'));
    const server = new DeepPlanningServer();
    const first = {
      phase: 'evaluate',
      branchId: 'a',
      feasibility: 7,
      completeness: 7,
      coherence: 7,
      risk: 3,
      recommendation: 'pursue',
      sessionId: 'dp-abcdefgh',
    };
    expect((await step(first, server)).status).toBe('ok');
    await pm.listPlans(); // Writes the index.
    await rename(inside('dp-abcdefgh.jsonl'), inside('kept.txt'));
    await symlink(target, inside('dp-abcdefgh.jsonl'));
    const before = readIndex();

    const last = { phase: 'finalize', selectedBranch: 'a', format: 'json' };
    const answer = await step(last, server);
    expect(answer).toMatchObject({ status: 'error', isError: true });
    expect(answer.text).toMatch(/The step was not saved: .*is a link/);
    expect(readIndex()).toEqual(before);

    // With the log back in its place, the same step works.
    await rename(inside('kept.txt'), inside('dp-abcdefgh.jsonl'));
    expect((await step(last, server)).status).toBe('complete');
  });

  it('is not followed to write a Markdown plan', async () => {
    const target = await writeOutside('victim.md', SECRET);
    await symlink(target, inside('20260206-dp-abcdefgh.md'));
    await write('dp-abcdefgh.jsonl', eventLine('dp-abcdefgh'));
    const answer = await finalize('dp-abcdefgh');
    expect(answer.status).toBe('complete');
    expect(answer.text).toMatch(/No Markdown file was written: .*is a link/);
    expect(readlinkSync(inside('20260206-dp-abcdefgh.md'))).toBe(target);
    expect(readIndex()['dp-abcdefgh']).toMatchObject({
      phase: 'done',
      filePaths: { jsonl: 'dp-abcdefgh.jsonl', markdown: null },
    });
    // get_plan gives the log instead, which has the plan.
    const plan = await pm.getPlan('dp-abcdefgh');
    expect(plan).toMatchObject({ found: true, format: 'jsonl' });
    expect(plan.content).toContain('"phase":"done"');
  });

  it('creates no file outside when it points at nothing', async () => {
    await symlink(path.join(parent, 'new.md'), inside('20260206-dp-abcdefgh.md'));
    await symlink(path.join(parent, 'new.jsonl'), inside('dp-newnewne.jsonl'));
    await write('dp-abcdefgh.jsonl', eventLine('dp-abcdefgh'));
    await finalize('dp-abcdefgh');
    await pm.appendEvent(JSON.parse(eventLine('dp-newnewne')).session as PlanningSession);
    expect(readdirSync(parent)).toEqual(['plans']);
  });

  it('is not read, promoted or moved as a plan', async () => {
    const target = await writeOutside('victim.md', SECRET);
    await symlink(target, inside('linked.md'));
    await symlink(target, inside('20260301-kept.md'));
    await writeIndex({ 'promoted-20260301-kept': entry('', '20260301-kept.md', 'promoted') });

    // An indexed plan stays listed, by what the index says. A link that is not in the index does not.
    const { plans } = await pm.listPlans({ source: 'all' });
    expect(plans.map(({ id }) => id)).toEqual(['promoted-20260301-kept']);
    expect(JSON.stringify(plans)).not.toContain('Private');
    const answer = await pm.getPlan('promoted-20260301-kept');
    expect(answer).toMatchObject({ found: false, content: expect.stringContaining('is a link') });
    await expect(pm.promotePlan('linked.md', 'new')).rejects.toThrow('is a link');
    const promoted = await pm.archivePlans({ source: 'promoted', dryRun: false });
    expect(promoted.archived).toEqual([]);
    expect(promoted.skipped).toEqual([expect.stringMatching(/^promoted-20260301-kept: .*link/)]);
    expect((await pm.archivePlans({ source: 'cc', dryRun: false })).archived).toEqual([]);
    for (const name of ['linked.md', '20260301-kept.md']) {
      expect(readlinkSync(inside(name))).toBe(target);
    }
  });

  it('is taken as a name: nothing replaces it', async () => {
    const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    await symlink(path.join(parent, 'nothing.md'), inside(`${day}-taken.md`));
    await write('plan.md', '# Plan');
    await expect(pm.promotePlan('plan.md', 'taken')).rejects.toThrow('already exists');
    const answer = await step({ phase: 'init', problem: 'Problem', planName: 'taken' });
    expect(answer.text).toContain('already exists');
    expect(lstatSync(inside(`${day}-taken.md`)).isSymbolicLink()).toBe(true);
  });

  it.each([
    ['archive', 'archive'],
    ['a year in the archive', 'archive/2026'],
  ])('is not followed when it stands for %s', async (_, name) => {
    await mkdir(path.join(parent, 'elsewhere'));
    if (name !== 'archive') await mkdir(inside('archive'));
    await symlink(path.join(parent, 'elsewhere'), inside(name));
    await write('dp-abcdefgh.jsonl', eventLine('dp-abcdefgh'));
    await write('20260206-notes.md', '# Notes');
    for (const source of ['yggdrasil', 'cc'] as const) {
      const { archived, skipped } = await pm.archivePlans({ source, dryRun: false });
      expect(archived).toEqual([]);
      expect(skipped).toEqual([expect.stringContaining('is a link')]);
    }
    expect(readdirSync(path.join(parent, 'elsewhere'))).toEqual([]);
    expect(existsSync(inside('dp-abcdefgh.jsonl'))).toBe(true);
    expect(existsSync(inside('20260206-notes.md'))).toBe(true);
  });

  it('is not followed when it stands for the index', async () => {
    const index = `${JSON.stringify({ 'dp-private1': entry('dp-private1.jsonl', null) })}\n`;
    const target = await writeOutside('victim.json', index);
    await symlink(target, inside(INDEX));
    await expect(pm.listPlans()).rejects.toThrow('is a link');
    expect(pm.sessionExists('dp-private1')).toBe(false);
    await pm.updateIndex('dp-abcdefgh', entry('dp-abcdefgh.jsonl', null));
    expect(readdirSync(dir)).toEqual([INDEX]);
    expect(readlinkSync(inside(INDEX))).toBe(target);
  });

  it('is not followed when it stands for the next index, and then no file is moved', async () => {
    await write('dp-abcdefgh.jsonl', eventLine('dp-abcdefgh'));
    await write('plan.md', '# Plan');
    await pm.listPlans();
    const target = await writeOutside('victim.json', 'original');
    await symlink(target, inside(`${INDEX}.next`));
    const index = read(INDEX);
    const files = readdirSync(dir);

    await pm.updateIndex('dp-20260206-new', entry('dp-20260206-new.jsonl', null));
    await expect(pm.promotePlan('plan.md', 'new')).rejects.toThrow('is a link');
    for (const source of ['yggdrasil', 'cc'] as const) {
      await expect(pm.archivePlans({ source, dryRun: false })).rejects.toThrow('is a link');
    }
    expect(read(INDEX)).toBe(index);
    expect(readdirSync(dir)).toEqual(files);
  });

  it('may be the plans folder itself', async () => {
    await symlink(dir, path.join(parent, 'link'));
    vi.stubEnv('YGGDRASIL_PLANS_DIR', path.join(parent, 'link'));
    await write('dp-abcdefgh.jsonl', eventLine('dp-abcdefgh'));
    expect((await finalize('dp-abcdefgh')).status).toBe('complete');
    const linked = new PersistenceManager();
    expect((await linked.getPlan('dp-abcdefgh')).content).toContain('# Plan: Alpha');
    const { archived } = await linked.archivePlans({ source: 'yggdrasil', dryRun: false });
    expect(archived).toHaveLength(1);
    expect(existsSync(inside('archive/2026/dp-abcdefgh.jsonl'))).toBe(true);
  });
});

describe('an index that cannot be replaced', () => {
  it('stops promote_plan and archive_plans before they move a file', async () => {
    await write('dp-abcdefgh.jsonl', eventLine('dp-abcdefgh'));
    await write('plan.md', '# Plan');
    await pm.listPlans();
    await mkdir(inside(`${INDEX}.next`));
    const index = read(INDEX);
    const files = readdirSync(dir);

    await expect(pm.promotePlan('plan.md', 'new')).rejects.toThrow('EISDIR');
    const source = 'yggdrasil';
    await expect(pm.archivePlans({ source, dryRun: false })).rejects.toThrow('EISDIR');
    expect(read(INDEX)).toBe(index);
    expect(readdirSync(dir)).toEqual(files);
  });
});

describe('a name with a colon', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it.each([
    ['win32', false],
    ['linux', true],
  ])('on %s is plain: %s', async (platform, expected) => {
    vi.stubGlobal('process', { ...process, platform });
    vi.resetModules();
    const { isPlainName } = await import('../plan-paths.js');
    expect(isPlainName('C:plan.md')).toBe(expected);
  });
});

describe('the names that earlier versions made', () => {
  it.each([
    ['dp-kR3xT9vW', '20260206-dp-kR3xT9vW.md'],
    ['dp-20260315-auth-refactor', '20260315-auth-refactor.md'],
    ['dp-20260315-2', '20260315-2.md'],
    // A name is cut at 60 characters, which can leave a hyphen at the end.
    [`dp-20260315-${'a'.repeat(59)}-`, `20260315-${'a'.repeat(59)}-.md`],
  ])('%s can be resumed, read and archived', async (sessionId, markdown) => {
    await write(`${sessionId}.jsonl`, eventLine(sessionId));
    expect((await finalize(sessionId)).status).toBe('complete');
    const plan = await pm.getPlan(sessionId);
    expect(plan).toMatchObject({ found: true, format: 'markdown' });
    expect(read(markdown)).toBe(plan.content);
    const { archived } = await pm.archivePlans({ sessionIds: [sessionId], dryRun: false });
    expect(archived[0]?.files).toEqual([`${sessionId}.jsonl`, markdown]);
    expect(readdirSync(inside('archive/2026'))).toHaveLength(2);
  });

  it.each([
    'silly-walking-parrot.md',
    'Q3 Budget (final v1.2).md',
    '..notes.md',
    'a..b.md',
    'Überblick – 計画 📋.md',
    "it's 50% & more #1, [x] {y} = $z.md",
    // Windows allows no colon in a name.
    ...(process.platform === 'win32' ? [] : ['Plan: part 1.md']),
    `${'計'.repeat(80)}.md`,
  ])('the plan file %j can be listed, promoted and archived', async (filename) => {
    await write(filename, '# Title');
    const { plans } = await pm.listPlans({ source: 'cc' });
    expect(plans).toMatchObject([{ id: filename, title: 'Title' }]);
    const { newFilename } = await pm.promotePlan(filename, 'New name');
    expect(read(newFilename)).toBe('# Title');
    await write(filename, '# Title');
    const { archived } = await pm.archivePlans({ source: 'cc', dryRun: false });
    expect(archived[0]?.files).toEqual([filename]);
  });

  it('an index they wrote is used as it is', async () => {
    const index = {
      'dp-kR3xT9vW': entry('dp-kR3xT9vW.jsonl', null, 'init'),
      'dp-20260315-auth': { ...entry('dp-20260315-auth.jsonl', '20260315-auth.md'), name: 'auth' },
      'promoted-20260301-kept': entry('', '20260301-kept.md', 'promoted'),
    };
    await writeIndex(index);
    const before = read(INDEX);
    expect((await pm.listPlans()).total).toBe(3);
    const log = await pm.getPlan('promoted-20260301-kept', 'jsonl');
    expect(log).toMatchObject({ found: false, content: 'A promoted plan has no session log.' });
    expect(read(INDEX)).toBe(before);
    expect(readdirSync(dir)).toEqual([INDEX]);
  });
});
