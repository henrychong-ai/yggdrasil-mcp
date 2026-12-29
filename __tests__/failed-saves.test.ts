import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import fs, { type FileHandle } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PersistenceManager, type PlansIndex } from '../persistence.js';
import { APPEND } from '../plan-paths.js';
import {
  type DeepPlanningInput,
  type DeepPlanningOutput,
  DeepPlanningServer,
} from '../planning.js';

/**
 * What deep_planning answers when a file cannot be written. The failures are real ones, except where
 * the moment matters or the system cannot be made to fail: there, replace() stands in for the system.
 */

/** The functions themselves, not those that replace() puts in their place. */
const { chmod, mkdir, mkdtemp, rm, utimes, writeFile } = { ...fs };

const INDEX = 'yggdrasil-plans-index.json';
const WORKER = path.join(import.meta.dirname, 'fixtures', 'index-worker.mjs');
/** Windows has other permissions and no `ulimit`, and root may write everywhere. */
const NO_PERMISSIONS = process.platform === 'win32' || process.getuid?.() === 0;

let parent: string;
let dir: string;
let server: DeepPlanningServer;
const children: ChildProcess[] = [];

beforeEach(async () => {
  parent = await mkdtemp(path.join(tmpdir(), 'ygg-failed-'));
  dir = path.join(parent, 'plans');
  await mkdir(dir);
  vi.stubEnv('YGGDRASIL_PLANS_DIR', dir);
  vi.stubEnv('DISABLE_THOUGHT_LOGGING', 'true');
  vi.spyOn(console, 'error').mockImplementation(vi.fn());
  server = new DeepPlanningServer();
});

afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  restore();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(parent, { recursive: true, force: true });
});

const file = (name: string) => path.join(dir, name);
const read = (name: string) => readFileSync(file(name), 'utf8');
const indexOnDisk = () => JSON.parse(read(INDEX)) as PlansIndex;
const savedSession = (id: string) => new PersistenceManager().loadSession(id);

async function step(input: DeepPlanningInput, on = server) {
  const { content, isError = false } = await on.processPlanningStep(input);
  const answer = content[0]!.text;
  // Neither a path nor a stack belongs in an answer.
  expect(answer).not.toContain(parent);
  expect(answer).not.toContain('    at ');
  return { ...(JSON.parse(answer) as DeepPlanningOutput), isError };
}

const replaced = new Map<string, unknown>();
const functions = fs as unknown as Record<string, unknown>;

/** Replace a function of node:fs/promises for the server, until restore(). */
function replace<K extends 'link' | 'mkdir' | 'open' | 'rename' | 'rm'>(
  name: K,
  makeReplacement: (original: (...args: unknown[]) => Promise<never>) => unknown
): void {
  const original = fs[name].bind(fs) as never;
  if (!replaced.has(name)) replaced.set(name, fs[name]);
  functions[name] = makeReplacement(original);
  syncBuiltinESMExports();
}

function restore(): void {
  for (const [name, original] of replaced) functions[name] = original;
  replaced.clear();
  syncBuiltinESMExports();
}

const systemError = (code: string) =>
  Object.assign(new Error(`${code}: at ${dir}, write`), { code, syscall: 'write' });

/** Do something else than write the text, in files that are opened with `flags`. */
function onWrite(
  flags: string | number,
  write: (handle: FileHandle, content: string) => Promise<void>,
  name?: string
): void {
  replace('open', (open) => async (target: string, used: string | number, mode?: number) => {
    const handle = (await open(target, used, mode)) as FileHandle;
    if (used === flags && (name === undefined || target === file(name))) {
      const instead = (content: string | Buffer) => write(handle, content.toString());
      handle.writeFile = instead as FileHandle['writeFile'];
      handle.appendFile = instead as FileHandle['appendFile'];
    }
    return handle;
  });
}

const today = () => new Date().toISOString().slice(0, 10).replaceAll('-', '');

const INIT = { phase: 'init', problem: 'Problem', planName: 'plan' };
const CLARIFY = { phase: 'clarify', question: 'Why?' };
const EXPLORE = { phase: 'explore', branchId: 'a', name: 'Alpha' };
const EVALUATE = { phase: 'evaluate', branchId: 'a' };
const FINALIZE = { phase: 'finalize', selectedBranch: 'a' };
const STEPS = [INIT, CLARIFY, EXPLORE, EVALUATE, FINALIZE];

/** Take the steps before `phase`, and return the name of the log. */
async function planUpTo(phase: string): Promise<string> {
  let id = '';
  for (const input of STEPS.slice(
    0,
    STEPS.findIndex((s) => s.phase === phase)
  )) {
    const answer = await step(input);
    expect(answer.isError).toBe(false);
    id = answer.sessionId;
  }
  return id;
}

/**
 * Another server. With `maxKiB`, a write that takes a file over that size stops half way. For `meet`
 * and `die`, see the worker.
 */
async function startServer({
  maxKiB,
  ...options
}: {
  maxKiB?: number;
  meet?: string;
  die?: number;
} = {}) {
  const special = Object.entries(options).flat().map(String);
  const command = [process.execPath, '--no-warnings', WORKER, 'steps', ...special];
  const [program, ...args] =
    maxKiB === undefined
      ? command
      : ['bash', '-c', `ulimit -f ${String(maxKiB)} && exec "$@"`, 'bash', ...command];
  const child = spawn(program!, args, { env: process.env, stdio: ['pipe', 'pipe', 'ignore'] });
  children.push(child);
  await once(child.stdout!, 'readable');
  return async (steps: DeepPlanningInput[]) => {
    child.stdin!.end(JSON.stringify(steps));
    const output = await text(child.stdout!);
    return JSON.parse(output.split('\n')[1]!) as DeepPlanningOutput[];
  };
}

describe('a step whose log entry cannot be written', () => {
  it.skipIf(NO_PERMISSIONS)('init says so in a read-only folder, and works later', async () => {
    await chmod(dir, 0o555);
    const failed = await step(INIT);
    await chmod(dir, 0o755);
    expect(failed).toMatchObject({ isError: true, status: 'error', sessionId: '', phase: '' });
    expect(failed.message).toContain('not saved: The server lacks permission');
    expect(readdirSync(dir)).toEqual([]);

    expect((await step(INIT)).status).toBe('ok');
  });

  it.skipIf(NO_PERMISSIONS)('a failed init keeps the session that was open', async () => {
    const id = await planUpTo('evaluate');
    await chmod(dir, 0o555);
    const failed = await step({ ...INIT, planName: 'other' });
    await chmod(dir, 0o755);
    expect(failed).toMatchObject({ isError: true, sessionId: id, phase: 'explore' });
    expect((await step(EVALUATE)).sessionId).toBe(id);
  });

  it.skipIf(NO_PERMISSIONS).each([
    [CLARIFY, 'init', 'clarifications'],
    [EXPLORE, 'clarify', 'approaches'],
    [EVALUATE, 'explore', 'evaluations'],
  ] as const)('$phase changes nothing and can be sent again', async (input, before, list) => {
    const id = await planUpTo(input.phase);
    const log = read(`${id}.jsonl`);
    await chmod(file(`${id}.jsonl`), 0o444);
    const failed = await step(input);
    await chmod(file(`${id}.jsonl`), 0o644);
    expect(failed).toMatchObject({ isError: true, status: 'error', phase: before });
    expect(failed.message).toContain('not saved: The server lacks permission');
    expect(read(`${id}.jsonl`)).toBe(log);

    expect((await step(input)).status).toBe('ok');
    expect((await savedSession(id))?.[list]).toHaveLength(1);
  });

  it.skipIf(NO_PERMISSIONS)('finalize still hands over the plan', async () => {
    const id = await planUpTo('finalize');
    await chmod(file(`${id}.jsonl`), 0o444);
    const failed = await step(FINALIZE);
    await chmod(file(`${id}.jsonl`), 0o644);
    expect(failed).toMatchObject({ isError: true, status: 'error', phase: 'evaluate' });
    expect(failed.plan).toContain('# Plan: Alpha');
    expect(readdirSync(dir).filter((name) => name.endsWith('.md'))).toEqual([]);
    expect(indexOnDisk()[id]?.phase).toBe('init');

    const again = await step(FINALIZE);
    expect(again).toMatchObject({ isError: false, status: 'complete', plan: failed.plan });
    expect(read(`${id.slice(3)}.md`)).toBe(failed.plan);
    expect((await savedSession(id))?.phase).toBe('done');
  });

  it('init says so if a file is in the place of the folder', async () => {
    await rm(dir, { recursive: true });
    await writeFile(dir, 'a file');
    const failed = await step(INIT);
    expect(failed.isError).toBe(true);
    expect(failed.message).toContain('does not lead to a folder');

    await rm(dir);
    expect((await step(INIT)).status).toBe('ok');
  });

  it('is written to a new folder if the old one was removed', async () => {
    const id = await planUpTo('evaluate');
    await rm(dir, { recursive: true });
    expect((await step(EVALUATE)).status).toBe('ok');
    expect(await savedSession(id)).toMatchObject({ approaches: [{}], evaluations: [{}] });
  });
});

describe.skipIf(process.platform === 'win32')('a write that stops half way', () => {
  const LONG = 'long '.repeat(4000); // 20 kB

  it('leaves a log that can be resumed and continued', async () => {
    const run = await startServer({ maxKiB: 8 });
    const [begun, failed] = await run([INIT, { ...CLARIFY, question: LONG }]);
    const id = begun!.sessionId;
    expect(failed).toMatchObject({ status: 'error', phase: 'init' });
    expect(failed!.message).toContain('The file has reached the size limit.');
    expect(read(`${id}.jsonl`).endsWith('\n')).toBe(false);

    const answer = await step({ ...CLARIFY, sessionId: id, question: LONG });
    expect(answer.status).toBe('ok');
    expect((await savedSession(id))?.clarifications).toEqual([{ question: LONG }]);
    // The entry before the cut, what is left of the failed one, and the new one.
    expect(read(`${id}.jsonl`).trimEnd().split('\n')).toHaveLength(3);
  });

  it('does not use up the name of a new session', async () => {
    const run = await startServer({ maxKiB: 8 });
    const [failed, begun] = await run([{ ...INIT, problem: LONG }, INIT]);
    expect(failed).toMatchObject({ status: 'error', sessionId: '' });
    expect(failed!.message).toContain('The file has reached the size limit.');
    expect(begun!.status).toBe('ok');
    expect((await savedSession(begun!.sessionId))?.problem).toBe('Problem');
  });

  it('leaves no part of a Markdown file', async () => {
    // In the log a dependency takes 2 bytes, in the Markdown file 8.
    const steps = JSON.stringify([{ title: 'Step', dependencies: Array(4000).fill(1) }]);
    const run = await startServer({ maxKiB: 20 });
    const answers = await run([INIT, EXPLORE, EVALUATE, { ...FINALIZE, steps }]);
    const { sessionId: id, status, message, plan } = answers.at(-1)!;
    expect(status).toBe('complete');
    expect(message).toContain('No Markdown file was written: The file has reached the size limit.');
    expect(plan!.length).toBeGreaterThan(20 * 1024);
    expect(readdirSync(dir).toSorted()).toEqual([`${id}.jsonl`, INDEX]);
    expect(indexOnDisk()[id]).toMatchObject({ phase: 'done', filePaths: { markdown: null } });
    expect((await savedSession(id))?.phase).toBe('done');
  });
});

describe('a step that is saved while another file is missing', () => {
  it('init names the index', async () => {
    await mkdir(file(`${INDEX}.next`));
    const answer = await step(INIT);
    expect(answer).toMatchObject({ isError: false, status: 'ok' });
    expect(answer.message).toContain('The plans index was not updated: A folder has the name');
    expect(await savedSession(answer.sessionId)).not.toBeNull();
  });

  it.skipIf(NO_PERMISSIONS)('finalize names the Markdown file and the index', async () => {
    const id = await planUpTo('finalize');
    await chmod(dir, 0o555);
    const answer = await step(FINALIZE);
    await chmod(dir, 0o755);
    expect(answer).toMatchObject({ isError: false, status: 'complete' });
    expect(answer.message).toContain('No Markdown file was written: The server lacks permission');
    expect(answer.message).toContain('The plans index was not updated: The server lacks');
    expect(answer.message).toContain('list_plans can go on showing this plan as in progress.');
    const { found, content } = await new PersistenceManager().getPlan(id);
    expect(found).toBe(true);
    expect(content).toContain('"phase":"done"');
  });

  it('says nothing about files when all are there', async () => {
    await planUpTo('finalize');
    expect((await step(FINALIZE)).message).toBe('Plan finalized with approach "Alpha".');
  });
});

describe('a Markdown name that was taken after the session began', () => {
  let id: string;
  let markdown: string;

  beforeEach(async () => {
    id = await planUpTo('finalize');
    markdown = `${id.slice(3)}.md`;
    // As versions before 2.0.3 promote a plan.
    await writeFile(file(markdown), '# Promoted');
    const createdAt = new Date().toISOString();
    const promoted = { problem: 'Promoted', createdAt, finalizedAt: createdAt, phase: 'promoted' };
    const entry = { ...promoted, selectedBranch: null, filePaths: { jsonl: '', markdown } };
    await writeFile(file(INDEX), JSON.stringify({ ...indexOnDisk(), 'promoted-plan': entry }));
  });

  it('is not taken by promote_plan', async () => {
    await writeFile(file('silly-parrot.md'), '# Plan');
    await rm(file(markdown));
    const promotion = new PersistenceManager().promotePlan('silly-parrot.md', 'plan');
    await expect(promotion).rejects.toThrow('is the name for the plan of a session');
    expect(existsSync(file('silly-parrot.md'))).toBe(true);
    expect((await step(FINALIZE)).message).not.toContain('No Markdown file');
  });

  it('is left alone, and the plan stays in the log', async () => {
    const answer = await step(FINALIZE);
    expect(answer).toMatchObject({ isError: false, status: 'complete' });
    expect(answer.message).toContain('No Markdown file was written: A file with this name already');
    expect(read(markdown)).toBe('# Promoted');
    expect(indexOnDisk()[id]?.filePaths.markdown).toBeNull();
    const plan = await new PersistenceManager().getPlan(id);
    expect(plan).toMatchObject({ found: true, format: 'jsonl' });
  });

  it('is not given to the session when its index entry is restored', async () => {
    await step(FINALIZE);
    const { [id]: _, ...others } = indexOnDisk();
    await writeFile(file(INDEX), JSON.stringify(others));
    const pm = new PersistenceManager();
    expect(await pm.getPlan(id)).toMatchObject({ found: true, format: 'jsonl' });
    expect((await pm.readIndex())[id]).toMatchObject({ phase: 'done' });
  });
});

describe('two steps at the same moment', () => {
  it('of two servers that begin the same name, one gets it', async () => {
    // Both have seen that the name is free before either of them writes.
    const meeting = path.join(parent, 'meeting');
    const servers = [await startServer({ meet: meeting }), await startServer({ meet: meeting })];
    const running = servers.map((run, i) => run([{ ...INIT, problem: `Server ${String(i)}` }]));
    const waiting = () => readdirSync(parent).filter((name) => name.startsWith('meeting.'));
    await expect.poll(waiting, { timeout: 5000 }).toHaveLength(2);
    expect(readdirSync(dir)).toEqual([]);
    await writeFile(meeting, '');

    const answers = (await Promise.all(running)).flat();
    expect(answers.map(({ status }) => status).toSorted()).toEqual(['error', 'ok']);
    const winner = answers.findIndex(({ status }) => status === 'ok');
    expect(answers[1 - winner]!.message).toContain('already exists for today');
    const id = answers[winner]!.sessionId;
    expect(read(`${id}.jsonl`).trimEnd().split('\n')).toHaveLength(1);
    expect((await savedSession(id))?.problem).toBe(`Server ${String(winner)}`);
  }, 30_000);

  it('one server keeps both', async () => {
    const id = await planUpTo('explore');
    const answers = await Promise.all([step(EXPLORE), step({ ...EXPLORE, branchId: 'b' })]);
    expect(answers.map(({ approachCount }) => approachCount)).toEqual([1, 2]);
    expect((await savedSession(id))?.approaches).toHaveLength(2);
  });
});

function failToRemove(...targets: string[]): void {
  replace(
    'rm',
    (original) => (target: string, options?: object) =>
      targets.includes(target) ? Promise.reject(systemError('EPERM')) : original(target, options)
  );
}

const temporaryFiles = () => readdirSync(dir).filter((name) => name.endsWith('.tmp'));

/** Fail, and leave a file that cannot be read. */
const unclear = async (target: FileHandle) => {
  await target.chmod(0o000);
  throw systemError('EIO');
};

/** Every new file gets its name in one step, once it is whole. */
describe('a new file', () => {
  it('that fails does not take a file of another server with it', async () => {
    const id = await planUpTo('finalize');
    const markdown = `${id.slice(3)}.md`;
    onWrite('wx', async () => {
      // Whatever is there now, another server puts its own plan under the name.
      await rm(file(markdown), { force: true });
      await writeFile(file(markdown), '# Another plan');
      throw systemError('ENOSPC');
    });
    const answer = await step(FINALIZE);
    expect(answer.message).toContain('No Markdown file was written: The disk is full.');
    expect(read(markdown)).toBe('# Another plan');
    expect(temporaryFiles()).toEqual([]);
  });

  it.skipIf(process.platform === 'win32').each([
    ['log', 1, [INIT]],
    ['Markdown file', 2, STEPS],
  ] as const)('that is a %s is not there in part after a kill', async (_, count, steps) => {
    const run = await startServer({ die: count });
    await expect(run([...steps])).rejects.toThrow('JSON'); // There is no answer.
    const partial = temporaryFiles();
    expect(partial).toHaveLength(1);
    const publicFiles = readdirSync(dir).filter((name) => /\.(?:md|jsonl)$/.test(name));
    expect(publicFiles).toHaveLength(count - 1);

    // What is left is no plan, and goes away with the first change of the index after a day.
    const pm = new PersistenceManager();
    expect((await pm.listPlans({ source: 'all' })).total).toBe(count - 1);
    await step({ ...INIT, planName: 'other' });
    expect(temporaryFiles()).toEqual(partial);
    const longAgo = new Date(Date.now() - 25 * 3_600_000);
    await utimes(file(partial[0]!), longAgo, longAgo);
    await step({ ...INIT, planName: 'third' });
    expect(temporaryFiles()).toEqual([]);
  });

  it('leaves a file alone that has the name of its temporary one', async () => {
    replace('open', (open) => async (target: string, ...rest: unknown[]) => {
      if (target.endsWith('.tmp')) await writeFile(target, 'of another server');
      return open(target, ...rest);
    });
    expect((await step(INIT)).isError).toBe(true);
    expect(temporaryFiles().map(read)).toEqual(['of another server']);
  });

  describe.each(['ENOTSUP', 'EACCES'])('on a disk without hard links (%s)', (code) => {
    beforeEach(() => {
      replace('link', () => () => Promise.reject(systemError(code)));
    });

    it.skipIf(process.platform === 'win32')(
      'keeps the permissions of a promoted plan',
      async () => {
        const pm = new PersistenceManager();
        for (const mode of [0o600, 0o666]) {
          await writeFile(file('silly-parrot.md'), '# Plan');
          await chmod(file('silly-parrot.md'), mode);
          const { newFilename } = await pm.promotePlan('silly-parrot.md', `plan-${String(mode)}`);
          expect(statSync(file(newFilename)).mode & 0o777).toBe(mode);
        }
      }
    );

    it('promotes the same bytes or nothing', async () => {
      await writeFile(file('silly-parrot.md'), '# Plan\n');
      onWrite(
        'wx',
        async (target, content) => {
          await target.write(content.slice(0, -1));
          throw systemError('ENOSPC');
        },
        `${today()}-plan.md`
      );
      const promotion = new PersistenceManager().promotePlan('silly-parrot.md', 'plan');
      await expect(promotion).rejects.toThrow('The disk is full. This disk has no hard links');
      expect(read('silly-parrot.md')).toBe('# Plan\n');
    });

    it.skipIf(NO_PERMISSIONS)('says if it is not known what a new file holds', async () => {
      const id = await planUpTo('finalize');
      onWrite('wx', unclear, `${id.slice(3)}.md`);
      onWrite('wx', unclear, `dp-${today()}-other.jsonl`);

      const init = await step({ ...INIT, planName: 'other' });
      expect(init.message).toMatch(/^It is not known whether the step was saved\./);
      // Nothing of the session that was open before.
      expect(init).toMatchObject({
        sessionId: `dp-${today()}-other`,
        phase: '',
        approachCount: 0,
        evaluationCount: 0,
      });

      const { status, message } = await step(FINALIZE);
      expect(status).toBe('complete');
      expect(message).toContain('It is not known whether the Markdown file was written.');
      expect(message).not.toContain('No Markdown file');
    });

    it('is a copy that never replaces a file', async () => {
      const id = await planUpTo('finalize');
      expect((await step(INIT)).message).toContain('already exists for today');
      await writeFile(file('silly-parrot.md'), '# Promoted');
      const pm = new PersistenceManager();
      const { newFilename } = await pm.promotePlan('silly-parrot.md', 'promoted');
      expect(read(newFilename)).toBe('# Promoted');
      expect(existsSync(file('silly-parrot.md'))).toBe(false);
      const { message, plan } = await step(FINALIZE);
      expect(message).toBe('Plan finalized with approach "Alpha".');
      expect(read(`${id.slice(3)}.md`)).toBe(plan);
      expect(temporaryFiles()).toEqual([]);
    });

    it('can stay in part, and the answer says so', async () => {
      const id = await planUpTo('finalize');
      const markdown = `${id.slice(3)}.md`;
      onWrite(
        'wx',
        async (target) => {
          await target.write('# Pl');
          throw systemError('ENOSPC');
        },
        markdown
      );
      const { message } = await step(FINALIZE);
      expect(message).toContain('No Markdown file was written: The disk is full. This disk has no');
      expect(read(markdown)).toBe('# Pl');
      // The part is not taken for the plan, not even by the repair.
      await rm(file(INDEX));
      expect(await new PersistenceManager().getPlan(id)).toMatchObject({ format: 'jsonl' });
    });

    it('counts if all of it is there in spite of the error', async () => {
      onWrite(
        'wx',
        async (target, content) => {
          await target.write(content.slice(0, -1));
          throw systemError('ENOSPC');
        },
        `dp-${today()}-plan.jsonl`
      );
      expect((await step(INIT)).status).toBe('ok');
      expect((await step(CLARIFY)).status).toBe('ok');
    });
  });

  it('that promote_plan makes never replaces one', async () => {
    await writeFile(file('silly-parrot.md'), '# Promoted');
    const target = file(`${today()}-plan.md`);
    // The name is taken between the check and the move.
    for (const move of ['link', 'rename'] as const) {
      replace(move, (original) => async (from: string, to: string) => {
        if (to === target) await writeFile(target, '# Another plan');
        return original(from, to);
      });
    }
    const promotion = new PersistenceManager().promotePlan('silly-parrot.md', 'plan');
    await expect(promotion).rejects.toThrow('already exists');
    expect(readFileSync(target, 'utf8')).toBe('# Another plan');
    expect(read('silly-parrot.md')).toBe('# Promoted');
  });

  it.each([
    ['link', 'replaced'],
    ['copy', 'replaced'],
    ['copy', 'changed'],
  ])('that is a %s does not cost the old one if that was %s', async (kind, change) => {
    const source = file('silly-parrot.md');
    await writeFile(source, '# Promoted');
    const changeSource = async () => {
      if (change === 'replaced') await rm(source);
      await writeFile(source, '# Written since');
    };
    replace('link', (original) => async (from: string, to: string) => {
      if (kind === 'copy') throw systemError('ENOTSUP');
      await original(from, to);
      await changeSource();
    });
    if (kind === 'copy') {
      onWrite(
        'wx',
        async (target, content) => {
          await target.write(content);
          await changeSource();
        },
        `${today()}-plan.md`
      );
    }
    const { note, newFilename } = await new PersistenceManager().promotePlan(
      'silly-parrot.md',
      'plan'
    );
    expect(note).toContain('was changed or replaced in the meantime');
    expect(read(newFilename)).toBe('# Promoted');
    expect(read('silly-parrot.md')).toBe('# Written since');
  });

  it('is taken back if the old one cannot be removed', async () => {
    await writeFile(file('silly-parrot.md'), '# Promoted');
    failToRemove(file('silly-parrot.md'));
    const pm = new PersistenceManager();
    const promotion = pm.promotePlan('silly-parrot.md', 'plan');
    await expect(promotion).rejects.toThrow('could not be removed, so it was not promoted');
    expect(readdirSync(dir)).toEqual(['silly-parrot.md']);
    expect(read('silly-parrot.md')).toBe('# Promoted');
  });

  it('is not taken back if the old name has another file by then', async () => {
    const source = file('silly-parrot.md');
    await writeFile(source, '# Promoted');
    replace('rm', (original) => async (target: string, options?: object) => {
      await original(target, options);
      if (target !== source) return;
      await writeFile(source, '# Another plan');
      throw systemError('EPERM');
    });
    const pm = new PersistenceManager();
    const { note, newFilename } = await pm.promotePlan('silly-parrot.md', 'plan');
    expect(note).toContain('could not be removed');
    expect(read(newFilename)).toBe('# Promoted');
    expect(read('silly-parrot.md')).toBe('# Another plan');
  });

  it.each(['link', 'copy'])('stays if neither can be removed, as a %s', async (kind) => {
    await writeFile(file('silly-parrot.md'), '# Promoted');
    if (kind === 'copy') replace('link', () => () => Promise.reject(systemError('ENOTSUP')));
    // Of a copy, nothing shows that it is still ours.
    failToRemove(file('silly-parrot.md'), ...(kind === 'link' ? [file(`${today()}-plan.md`)] : []));
    const pm = new PersistenceManager();
    const { note, newFilename } = await pm.promotePlan('silly-parrot.md', 'plan');
    expect(note).toContain('could not be removed');
    expect((await pm.listPlans()).plans).toMatchObject([
      { source: 'promoted', filePaths: { markdown: newFilename } },
    ]);
  });
});

describe('an error after the log entry was written', () => {
  it.each([
    ['only its line end is missing', -1, 'ENOSPC'],
    ['nothing is missing', undefined, 'EIO'],
  ])('is no failure if %s', async (_, end, code) => {
    const id = await planUpTo('explore');
    onWrite(APPEND, async (target, content) => {
      await target.write(content.slice(0, end));
      throw systemError(code);
    });
    expect(await step(EXPLORE)).toMatchObject({ isError: false, status: 'ok', phase: 'explore' });
    restore();
    expect((await step(EVALUATE)).status).toBe('ok');
    expect(await savedSession(id)).toMatchObject({ approaches: [{}], evaluations: [{}] });
    expect(read(`${id}.jsonl`).trimEnd().split('\n')).toHaveLength(4);
  });

  it('is no failure if the file cannot be closed', async () => {
    const id = await planUpTo('explore');
    replace('open', (open) => async (target: string, flags: string | number) => {
      const handle = await open(target, flags);
      if (flags === APPEND) {
        const close = handle.close.bind(handle);
        handle.close = () => close().then(() => Promise.reject(systemError('EIO')));
      }
      return handle;
    });
    expect((await step(EXPLORE)).status).toBe('ok');
    expect((await savedSession(id))?.approaches).toHaveLength(1);
  });

  it.skipIf(NO_PERMISSIONS).each([
    ['was saved', undefined, 'approaches', 'evaluate'],
    ['was not saved', 20, 'clarifications', 'explore'],
  ] as const)('leaves it open if the log is unreadable, and it %s', async (_, end, list, next) => {
    const id = await planUpTo('explore');
    const log = file(`${id}.jsonl`);
    onWrite(APPEND, async (target, content) => {
      await target.write(content.slice(0, end));
      await chmod(log, 0o000);
      throw systemError('EIO');
    });
    const answer = await step(EXPLORE);
    restore();
    expect(answer).toMatchObject({ isError: true, sessionId: id, validNextPhases: [] });
    expect(answer.message).toMatch(/^It is not known whether the step was saved\./);
    expect(answer.message).toContain('Do not send the step again yet');
    await chmod(log, 0o644);

    // Resuming reads what is in the log.
    const wanted = next === 'evaluate' ? EVALUATE : EXPLORE;
    expect((await step({ ...wanted, sessionId: id })).status).toBe('ok');
    expect((await savedSession(id))?.[list]).toHaveLength(1);
  });

  it('still hands over the plan if it is not known', async () => {
    await planUpTo('finalize');
    onWrite(APPEND, () => {
      replace('open', () => () => Promise.reject(systemError('EIO')));
      return Promise.reject(systemError('EIO'));
    });
    const answer = await step(FINALIZE);
    restore();
    expect(answer.message).toContain('It is not known whether the step was saved');
    expect(answer.plan).toContain('# Plan: Alpha');
  });
});

const entry = (phase: string) => ({
  problem: 'Problem',
  createdAt: '2026-02-06T10:00:00.000Z',
  finalizedAt: null,
  selectedBranch: null,
  phase,
  filePaths: { jsonl: 'dp-order.jsonl', markdown: null },
});

describe('a session that is just being finished', () => {
  it('keeps its Markdown file: it is no Claude Code plan', async () => {
    const id = await planUpTo('finalize');
    const markdown = `${id.slice(3)}.md`;
    const other = new PersistenceManager();
    const seen: unknown[] = [];
    // Another server is asked after the Markdown file is there, and before the index knows it.
    replace('link', (original) => async (from: string, to: string) => {
      await original(from, to);
      seen.push((await other.listPlans({ source: 'cc' })).total);
      seen.push((await other.archivePlans({ source: 'cc', dryRun: false })).archived);
      seen.push(await other.promotePlan(markdown, 'mine').catch(String));
    });
    const { plan } = await step(FINALIZE);
    expect(seen).toEqual([0, [], expect.stringContaining('already tracked')]);
    expect(await other.getPlan(id)).toMatchObject({ format: 'markdown', content: plan });
  });
});

describe('the index', () => {
  it('keeps the Markdown file when a second server finalizes the same session', async () => {
    const id = await planUpTo('finalize');
    const other = new DeepPlanningServer();
    await step({ ...EVALUATE, sessionId: id }, other); // Refused, but the session is now open there.
    const { plan } = await step(FINALIZE);
    const second = await step({ ...FINALIZE, assumptions: '["another"]' }, other);
    expect(second.message).toContain('No Markdown file was written: A file with this name already');
    expect(indexOnDisk()[id]?.filePaths.markdown).toBe(`${id.slice(3)}.md`);
    expect((await new PersistenceManager().getPlan(id)).content).toBe(plan);
  });

  it('takes changes in the order in which they were made', async () => {
    const pm = new PersistenceManager();
    let isFirst = true;
    replace('mkdir', (original) => async (target: string, options?: object) => {
      const wait = isFirst ? 50 : 0;
      isFirst = false;
      await sleep(wait);
      return original(target, options);
    });
    await Promise.all([
      pm.updateIndex('dp-order', entry('init')),
      pm.updateIndex('dp-order', entry('done')),
    ]);
    expect(indexOnDisk()['dp-order']?.phase).toBe('done');
  });

  it.skipIf(NO_PERMISSIONS)('counts as saved if only the lock cannot be removed', async () => {
    replace('rename', (original) => async (from: string, to: string) => {
      await original(from, to);
      await chmod(dir, 0o555);
    });
    const answer = await step(INIT);
    await chmod(dir, 0o755);
    expect(answer.message).not.toContain('index was not updated');
    expect(indexOnDisk()[answer.sessionId]?.phase).toBe('init');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('release the index lock'));
    restore();
    // The next change removes it.
    await step({ ...INIT, planName: 'other' });
    expect(readdirSync(dir).filter((name) => name.includes('.lock-'))).toEqual([]);
  });
});

const makePipe = (name: string) => execFileSync('mkfifo', [file(name)]);

describe.skipIf(process.platform === 'win32')('a pipe in the place of a file', () => {
  it('is refused as a log', async () => {
    const id = await planUpTo('explore');
    await rm(file(`${id}.jsonl`));
    makePipe(`${id}.jsonl`);
    const refused = await step(EXPLORE);
    expect(refused).toMatchObject({ isError: true, phase: 'clarify' });
    expect(refused.message).toContain('is not a regular file');
    const resumed = await step({ ...EXPLORE, sessionId: id }, new DeepPlanningServer());
    expect(resumed.message).toContain('or its log cannot be read');
    expect((await new PersistenceManager().listPlans()).total).toBe(1);
  });

  it.each([INDEX, `${INDEX}.next`])('is refused as %s', async (name) => {
    makePipe(name);
    const answer = await step(INIT);
    expect(answer.status).toBe('ok');
    expect(answer.message).toMatch(/The plans index was not updated: .* is not a regular file\./);
    await writeFile(file('silly-parrot.md'), '# Plan');
    const pm = new PersistenceManager();
    await expect(pm.promotePlan('silly-parrot.md', 'other')).rejects.toThrow(/regular|ENXIO/);
    expect(existsSync(file('silly-parrot.md'))).toBe(true);
  });

  it('is refused as a plan', async () => {
    makePipe('silly-parrot.md');
    const pm = new PersistenceManager();
    expect((await pm.listPlans({ source: 'cc' })).total).toBe(0);
    await expect(pm.promotePlan('silly-parrot.md', 'plan')).rejects.toThrow('not a regular file');
    expect((await pm.archivePlans({ source: 'cc', dryRun: false })).archived).toEqual([]);
    expect(existsSync(file('silly-parrot.md'))).toBe(true);
  });
});
