/**
 * Tests for scripts/ci-checks.mjs, which decides whether a CI run may rely on the
 * checks of an earlier run of the same commit, and whether a commit may be published.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CHECKS_JOB_ID,
  CHECKS_JOB_NAME,
  decideReuse,
  evaluateGate,
  GATE_JOB_NAME,
  MAX_PASS_AGE_MS,
  REUSE_JOB_ID,
  readAll,
  reuseFromApi,
  runsToInspect,
  SECRET_SCAN_JOB_ID,
  WORKFLOW_PATH,
} from '../scripts/ci-checks.mjs';

const SCRIPT = resolve(process.cwd(), 'scripts/ci-checks.mjs');
const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const REPOSITORY = 'owner/project';
const NOW = Date.parse('2026-01-10T12:00:00Z');
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

type Fields = Record<string, unknown>;

const context = (fields: Fields = {}) => ({
  event: 'push',
  runId: 300,
  runAttempt: 1,
  sha: SHA,
  repository: REPOSITORY,
  now: NOW,
  ...fields,
});

const run = (id: number, startedMinutesAgo: number, fields: Fields = {}) => ({
  id,
  event: 'push',
  path: WORKFLOW_PATH,
  head_sha: SHA,
  status: 'completed',
  conclusion: 'success',
  run_attempt: 1,
  created_at: minutesAgo(startedMinutesAgo),
  updated_at: minutesAgo(startedMinutesAgo - 2),
  repository: { full_name: REPOSITORY },
  head_repository: { full_name: REPOSITORY },
  ...fields,
});

const currentRun = run(300, 1, {
  status: 'in_progress',
  conclusion: null,
  updated_at: minutesAgo(0),
});

const job = (runId: number, name: string, fields: Fields = {}) => ({
  name,
  run_id: runId,
  run_attempt: 1,
  head_sha: SHA,
  status: 'completed',
  conclusion: 'success',
  completed_at: minutesAgo(5),
  ...fields,
});

const jobsOf = (runId: number, checks: Fields = {}, gate: Fields = {}) => [
  job(runId, 'Secret scan (gitleaks)'),
  job(runId, CHECKS_JOB_NAME, checks),
  job(runId, GATE_JOB_NAME, gate),
];

/** Decides with one earlier run, 100, that did the full checks. */
const decideWith = ({
  ctx = {},
  proof = {},
  others = [],
  jobs = jobsOf(100),
}: {
  ctx?: Fields;
  proof?: Fields;
  others?: unknown[];
  jobs?: unknown;
} = {}) =>
  decideReuse(context(ctx), [currentRun, run(100, 10, proof), ...others], new Map([[100, jobs]]));

// Helpers of the tests further down.
const needs = (fields: Record<string, unknown> = {}) => ({
  [REUSE_JOB_ID]: { result: 'success', outputs: { reuse: 'false' } },
  [SECRET_SCAN_JOB_ID]: { result: 'success', outputs: {} },
  [CHECKS_JOB_ID]: { result: 'success', outputs: {} },
  ...fields,
});

const pages =
  (...bodies: unknown[]) =>
  async (page: number) =>
    bodies[page - 1];

const answer = (body: unknown, status = 200) => ({ status, json: async () => body });

const api = (runs: unknown[], jobs: unknown[]) =>
  vi.fn<(url: URL) => Promise<unknown>>(async (url) =>
    url.pathname.endsWith('/jobs')
      ? answer({ total_count: jobs.length, jobs })
      : answer({ total_count: runs.length, workflow_runs: runs })
  );

const start = (mode: string, env: Record<string, string>, script = SCRIPT) =>
  spawnSync(process.execPath, [script, mode], { encoding: 'utf8', env });

const results = (checks: string) =>
  JSON.stringify({
    [REUSE_JOB_ID]: { result: 'success', outputs: { reuse: 'false' } },
    [SECRET_SCAN_JOB_ID]: { result: 'success', outputs: {} },
    [CHECKS_JOB_ID]: { result: checks, outputs: {} },
  });

describe('decideReuse', () => {
  it('reuses the pass of an earlier push of the same commit', () => {
    expect(decideWith()).toEqual({
      reuse: true,
      runId: 100,
      reason: 'run 100 passed the full checks',
    });
  });

  it.each([
    ['a pull request', { event: 'pull_request' }],
    ['a manual run', { event: 'workflow_dispatch' }],
    ['a repeated attempt', { runAttempt: 2 }],
    ['an unknown attempt', { runAttempt: Number.NaN }],
    ['an unknown run id', { runId: Number.NaN }],
    ['an unknown commit', { sha: '' }],
    ['an unknown repository', { repository: '' }],
  ])('never reuses in %s', (_name, ctx) => {
    expect(decideWith({ ctx }).reuse).toBe(false);
  });

  it('does the full checks for the first run of a commit', () => {
    expect(decideReuse(context(), [currentRun], new Map())).toMatchObject({
      reuse: false,
      reason: 'this is the first run of this commit',
    });
  });

  it.each([
    ['a pull request run', { event: 'pull_request' }],
    ['a manual run', { event: 'workflow_dispatch' }],
    ['a repeated run', { run_attempt: 2 }],
    ['a failed run', { conclusion: 'failure' }],
    ['a cancelled run', { conclusion: 'cancelled' }],
    ['a run from a fork', { head_repository: { full_name: 'someone/project' } }],
    ['a run of a deleted fork', { head_repository: null }],
    ['a run in another repository', { repository: { full_name: 'someone/project' } }],
    ['a run of another workflow', { path: '.github/workflows/other.yml' }],
    ['a run of another commit', { head_sha: OTHER_SHA }],
  ])('does not accept %s as proof', (_name, proof) => {
    expect(decideWith({ proof }).reuse).toBe(false);
  });

  it.each([
    ['skipped', { conclusion: 'skipped' }],
    ['cancelled', { conclusion: 'cancelled' }],
    ['failed', { conclusion: 'failure' }],
    ['unfinished', { status: 'in_progress', conclusion: null }],
    ['repeated', { run_attempt: 2 }],
    ['of another run', { run_id: 101 }],
    ['of another commit', { head_sha: OTHER_SHA }],
    ['absent', { name: 'Other' }],
  ])('does not accept a run whose gate is %s', (_name, gate) => {
    expect(decideWith({ jobs: jobsOf(100, {}, gate) }).reuse).toBe(false);
  });

  it.each([
    ['skipped', { conclusion: 'skipped' }],
    ['failed', { conclusion: 'failure' }],
    ['unfinished', { status: 'in_progress', conclusion: null }],
    ['absent', { name: 'Other' }],
  ])('does not accept a run whose checks are %s', (_name, checks) => {
    expect(decideWith({ jobs: jobsOf(100, checks) }).reuse).toBe(false);
  });

  it.each([
    ['missing', undefined],
    ['not a list', {}],
    ['malformed', [null]],
    ['empty', []],
    ['double', [...jobsOf(100), ...jobsOf(100)]],
  ])('does the full checks when the jobs of a run are %s', (_name, jobs) => {
    expect(decideReuse(context(), [currentRun, run(100, 10)], new Map([[100, jobs]])).reuse).toBe(
      false
    );
  });

  it('goes back past a run that reused a pass to the run that did the checks', () => {
    const jobsByRun = new Map([
      [200, jobsOf(200, { conclusion: 'skipped' })],
      [100, jobsOf(100)],
    ]);
    expect(
      decideReuse(context(), [currentRun, run(200, 5), run(100, 10)], jobsByRun)
    ).toMatchObject({ reuse: true, runId: 100 });
  });

  it('takes the newest run that did the checks', () => {
    const jobsByRun = new Map([
      [100, jobsOf(100)],
      [200, jobsOf(200)],
    ]);
    expect(
      decideReuse(context(), [run(100, 10), currentRun, run(200, 5)], jobsByRun)
    ).toMatchObject({ reuse: true, runId: 200 });
  });

  it.each([
    ['failed push', { conclusion: 'failure' }],
    ['cancelled push', { conclusion: 'cancelled' }],
    ['timed out push', { conclusion: 'timed_out' }],
    ['failed manual run', { event: 'workflow_dispatch', conclusion: 'failure' }],
    ['failed pull request run', { event: 'pull_request', conclusion: 'failure' }],
    ['run that passed only when repeated', { run_attempt: 2 }],
  ])('lets a later %s defeat the proof', (_name, fields) => {
    expect(decideWith({ others: [run(200, 5, fields)] })).toMatchObject({
      reuse: false,
      reason: 'run 200 of this commit did not pass cleanly',
    });
  });

  it('lets a failure defeat the proof when it ended after the proof began', () => {
    const others = [run(90, 20, { conclusion: 'failure', updated_at: minutesAgo(10) })];
    expect(decideWith({ others }).reuse).toBe(false);
  });

  it('forgets a failure that was over before the proof began', () => {
    const others = [run(90, 20, { conclusion: 'failure' })];
    expect(decideWith({ others }).reuse).toBe(true);
  });

  it.each(['queued', 'in_progress', 'waiting'])(
    'does the full checks while another run is %s',
    (status) => {
      const others = [run(200, 5, { status, conclusion: null })];
      expect(decideWith({ others }).reuse).toBe(false);
    }
  );

  it.each([
    ['at the limit', MAX_PASS_AGE_MS, true],
    ['past the limit', MAX_PASS_AGE_MS + 1, false],
    ['in the future', -1, false],
  ])('checks the age of the pass: %s', (_name, age, reuse) => {
    const completed_at = new Date(NOW - age).toISOString();
    expect(decideWith({ jobs: jobsOf(100, { completed_at }) }).reuse).toBe(reuse);
  });

  it('does the full checks when the age of the pass is unknown', () => {
    expect(decideWith({ jobs: jobsOf(100, { completed_at: null }) }).reuse).toBe(false);
  });

  it.each([
    ['not a list', { workflow_runs: [] }],
    ['without this run', [run(100, 10)]],
    ['with a run named twice', [currentRun, run(100, 10), run(100, 10)]],
    ['with an entry that is no run', [currentRun, run(100, 10), null]],
    ['with a run without a date', [currentRun, run(100, 10), run(90, 20, { updated_at: '' })]],
    ['with a run without a status', [currentRun, run(100, 10), run(90, 20, { status: null })]],
  ])('does the full checks when the list of runs is %s', (_name, runs) => {
    expect(decideReuse(context(), runs, new Map([[100, jobsOf(100)]])).reuse).toBe(false);
  });
});

describe('runsToInspect', () => {
  it('leaves out this run and orders by age', () => {
    const runs = [run(100, 10), run(300, 1), run(200, 5)];
    expect(runsToInspect(context(), runs).map((entry: { id: number }) => entry.id)).toEqual([
      200, 100,
    ]);
  });
});

describe('evaluateGate', () => {
  const push = { event: 'push', runAttempt: 1 };
  const proven = {
    [REUSE_JOB_ID]: { result: 'success', outputs: { reuse: 'true' } },
    [CHECKS_JOB_ID]: { result: 'skipped', outputs: {} },
  };

  it('passes when every check passed', () => {
    expect(evaluateGate(push, needs()).passed).toBe(true);
  });

  it.each(['skipped', 'failure', 'cancelled'])(
    'passes on passed checks when the decision job is %s',
    (result) => {
      expect(evaluateGate(push, needs({ [REUSE_JOB_ID]: { result } })).passed).toBe(true);
    }
  );

  it('passes when the checks were skipped on a proven pass', () => {
    expect(evaluateGate(push, needs(proven)).passed).toBe(true);
  });

  it.each(['skipped', 'failure', 'cancelled', ''])(
    'fails without proof when the checks are "%s"',
    (result) => {
      expect(evaluateGate(push, needs({ [CHECKS_JOB_ID]: { result } })).passed).toBe(false);
    }
  );

  it.each(['failure', 'cancelled'])('fails when the checks are %s even with proof', (result) => {
    const verdict = evaluateGate(push, needs({ ...proven, [CHECKS_JOB_ID]: { result } }));
    expect(verdict.passed).toBe(false);
  });

  it.each(['failure', 'skipped', 'cancelled'])(
    'never replaces a secret scan that is %s',
    (result) => {
      const verdict = evaluateGate(push, needs({ ...proven, [SECRET_SCAN_JOB_ID]: { result } }));
      expect(verdict.passed).toBe(false);
    }
  );

  it('fails when any further check it needs is skipped', () => {
    expect(evaluateGate(push, needs({ ...proven, audit: { result: 'skipped' } })).passed).toBe(
      false
    );
  });

  it.each([
    [
      'a decision job that failed',
      { [REUSE_JOB_ID]: { result: 'failure', outputs: { reuse: 'true' } } },
    ],
    ['a decision without a value', { [REUSE_JOB_ID]: { result: 'success', outputs: {} } }],
    ['a decision without outputs', { [REUSE_JOB_ID]: { result: 'success' } }],
  ])('takes no proof from %s', (_name, decision) => {
    expect(evaluateGate(push, needs({ ...proven, ...decision })).passed).toBe(false);
  });

  it.each([
    ['a pull request', { event: 'pull_request', runAttempt: 1 }],
    ['a manual run', { event: 'workflow_dispatch', runAttempt: 1 }],
    ['a repeated attempt', { event: 'push', runAttempt: 2 }],
  ])('takes no proof in %s', (_name, ctx) => {
    expect(evaluateGate(ctx, needs(proven)).passed).toBe(false);
  });

  it.each([null, [], {}, { [CHECKS_JOB_ID]: { result: 'success' } }])(
    'fails on malformed results: %j',
    (value) => {
      expect(evaluateGate(push, value).passed).toBe(false);
    }
  );
});

describe('readAll', () => {
  it('reads every page', async () => {
    const readPage = pages({ total_count: 3, jobs: [1, 2] }, { total_count: 3, jobs: [3] });
    await expect(readAll(readPage, 'jobs')).resolves.toEqual([1, 2, 3]);
  });

  it.each([
    [
      'a page is empty too early',
      [
        { total_count: 3, jobs: [1] },
        { total_count: 3, jobs: [] },
      ],
    ],
    [
      'the total changes',
      [
        { total_count: 3, jobs: [1] },
        { total_count: 2, jobs: [2] },
      ],
    ],
    ['there is more than the total', [{ total_count: 1, jobs: [1, 2] }]],
    ['the total is missing', [{ jobs: [1] }]],
    ['the list is missing', [{ total_count: 1 }]],
    ['the answer is not an object', ['']],
    [
      'there are too many pages',
      Array.from({ length: 20 }, () => ({ total_count: 20, jobs: [1] })),
    ],
  ])('throws when %s', async (_name, bodies) => {
    await expect(readAll(pages(...bodies), 'jobs')).rejects.toThrow('the list of jobs');
  });
});

describe('reuseFromApi', () => {
  const env = {
    GITHUB_API_URL: 'https://api.example.com',
    GITHUB_EVENT_NAME: 'push',
    GITHUB_REPOSITORY: REPOSITORY,
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_RUN_ID: '300',
    GITHUB_SHA: SHA,
    GITHUB_TOKEN: 'placeholder',
  };

  it('asks for the runs of this commit and the jobs of the candidates only', async () => {
    const request = api(
      [currentRun, run(100, 10), run(90, 20, { event: 'pull_request' })],
      jobsOf(100)
    );
    await expect(reuseFromApi(env, request, () => NOW)).resolves.toMatchObject({
      reuse: true,
      runId: 100,
    });
    expect(request.mock.calls.map(([url]) => url.href)).toEqual([
      `https://api.example.com/repos/${REPOSITORY}/actions/workflows/ci-cd.yml/runs?head_sha=${SHA}&per_page=100&page=1`,
      `https://api.example.com/repos/${REPOSITORY}/actions/runs/100/jobs?filter=all&per_page=100&page=1`,
    ]);
  });

  it.each([
    ['HTTP 403', async () => answer({}, 403)],
    ['HTTP 500', async () => answer({}, 500)],
    ['the list of workflow_runs is malformed', async () => answer({ message: 'no' })],
    [
      'SyntaxError',
      async () => ({ status: 200, json: async () => JSON.parse('<html>') as unknown }),
    ],
    [
      'TypeError',
      async () => {
        throw new TypeError('fetch failed');
      },
    ],
    ['TypeError', async () => answer({ total_count: 1, workflow_runs: [null] })],
  ])('does the full checks on an API error: %s', async (detail, request) => {
    await expect(reuseFromApi(env, request, () => NOW)).resolves.toEqual({
      reuse: false,
      reason: `the earlier runs could not be read (${detail})`,
    });
  });

  it.each([
    ['a pull request', { GITHUB_EVENT_NAME: 'pull_request' }],
    ['a repeated attempt', { GITHUB_RUN_ATTEMPT: '2' }],
    ['an unreadable attempt', { GITHUB_RUN_ATTEMPT: '' }],
  ])('does not ask the API in %s', async (_name, fields) => {
    const request = api([], []);
    await expect(reuseFromApi({ ...env, ...fields }, request)).resolves.toMatchObject({
      reuse: false,
    });
    expect(request).not.toHaveBeenCalled();
  });
});

describe('command line', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'ci-checks-'));
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  const gateEnv = { GITHUB_EVENT_NAME: 'push', GITHUB_RUN_ATTEMPT: '1' };

  it('writes the decision to the job output and one line to the log', () => {
    const output = join(directory, 'output');
    writeFileSync(output, '');
    const { status, stdout } = start('reuse', {
      GITHUB_EVENT_NAME: 'workflow_dispatch',
      GITHUB_OUTPUT: output,
    });
    expect(status).toBe(0);
    expect(stdout).toBe('Full checks: only a push may reuse a pass.\n');
    expect(readFileSync(output, 'utf8')).toBe('reuse=false\n');
  });

  it('exits with 0 only when the gate passes', () => {
    expect(start('gate', { ...gateEnv, NEEDS: results('success') }).status).toBe(0);
    expect(start('gate', { ...gateEnv, NEEDS: results('skipped') }).status).toBe(1);
    expect(start('gate', { ...gateEnv, NEEDS: 'not json' }).status).not.toBe(0);
    expect(start('gate', gateEnv).status).not.toBe(0);
    expect(start('gates', gateEnv).status).not.toBe(0);
  });

  it('judges also when it is started through a link', () => {
    const link = join(directory, 'link.mjs');
    symlinkSync(SCRIPT, link);
    expect(start('gate', { ...gateEnv, NEEDS: results('failure') }, link).status).toBe(1);
  });
});

// The workflow cannot run here. These tests hold the parts together that the script
// cannot see, and that would fail without a word.
describe('ci-cd.yml', () => {
  const workflow = readFileSync(resolve(process.cwd(), WORKFLOW_PATH), 'utf8');
  const parts = workflow.slice(workflow.indexOf('\njobs:\n')).split(/^ {2}([\w-]+):\n/m);
  const jobs = new Map<string, string>();
  for (let index = 1; index < parts.length; index += 2) {
    jobs.set(parts[index] ?? '', parts[index + 1] ?? '');
  }
  const GATE_JOB_ID = 'checks-passed';
  const condition = (id: string) =>
    /^ {4}if: (?:>-\n)?([\s\S]*?)\n {4}(?=\S)/m
      .exec(jobs.get(id) ?? '')?.[1]
      ?.replace(/\s+/g, ' ')
      .trim();
  const releasing = [...jobs.keys()].filter((id) => {
    const text = jobs.get(id) ?? '';
    return /id-token: write|contents: write|npm publish --access/.test(text);
  });

  it('uses the job names the script looks for', () => {
    expect(jobs.get(CHECKS_JOB_ID)).toContain(`    name: ${CHECKS_JOB_NAME}\n`);
    expect(jobs.get(GATE_JOB_ID)).toContain(`    name: ${GATE_JOB_NAME}\n`);
  });

  it('puts every job behind the gate, or the gate in front of it', () => {
    const outside = [GATE_JOB_ID, ...releasing];
    const checks = [...jobs.keys()].filter((id) => !outside.includes(id));
    expect(checks).toEqual([REUSE_JOB_ID, SECRET_SCAN_JOB_ID, CHECKS_JOB_ID]);
    expect(jobs.get(GATE_JOB_ID)).toContain(
      `    needs: [${checks.join(', ')}]\n    if: always()\n`
    );
  });

  it('skips the checks only for a push with a proven pass', () => {
    expect(condition(CHECKS_JOB_ID)).toBe(
      "${{ !cancelled() && (github.event_name != 'push' || needs.reuse.outputs.reuse != 'true') }}"
    );
    expect(condition(SECRET_SCAN_JOB_ID)).toBeUndefined();
  });

  it('publishes only for a pushed version tag that passed the gate', () => {
    expect(releasing).toEqual(['publish', 'release-mcpb']);
    for (const id of releasing) {
      expect(jobs.get(id)).toMatch(/^ {4}needs: \[?checks-passed\b/m);
      expect(condition(id)).toBe(
        "${{ !cancelled() && github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v') && " +
          "needs.checks-passed.result == 'success' }}"
      );
    }
  });
});
