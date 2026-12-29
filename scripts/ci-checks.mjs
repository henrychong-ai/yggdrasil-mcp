#!/usr/bin/env node
/**
 * Check each commit once. Two decisions of .github/workflows/ci-cd.yml:
 *
 *   node scripts/ci-checks.mjs reuse   May this run rely on an earlier run of the
 *                                      same commit? Writes reuse=true|false.
 *   node scripts/ci-checks.mjs gate    Did this commit pass its checks, in this run
 *                                      or, proven, in an earlier one? Exit code 0 or 1.
 *
 * A release pushes one commit up to three times: to a branch, to main and as a tag.
 * The full checks run on the first push. The later runs may rely on them, but only
 * when GitHub's own record of the runs proves the pass. Any doubt selects the full
 * checks, and the gate fails on anything it does not expect.
 *
 * The decisions are pure functions. The rest of the file only gathers their input.
 * It needs nothing but Node: it runs before any package is installed.
 */
import { appendFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const WORKFLOW_PATH = '.github/workflows/ci-cd.yml';

/** Job names as the API reports them. They must equal `name:` in the workflow. */
export const GATE_JOB_NAME = 'Checks passed';
export const CHECKS_JOB_NAME = 'Lint-Format-Typecheck-Test-Build';

/** Job ids as the workflow's `needs` context reports them. */
export const REUSE_JOB_ID = 'reuse';
export const CHECKS_JOB_ID = 'build';
/** Never reused: it scans the commits of its own push, so two runs scan different ranges. */
export const SECRET_SCAN_JOB_ID = 'secret-scan';

/**
 * How old a pass may be. The commit fixes the code and the lockfile, but not the
 * runner image or the Node 24 patch version, so an old commit is checked again.
 */
export const MAX_PASS_AGE_MS = 24 * 60 * 60 * 1000;

const PAGE_SIZE = 100;
/** GitHub returns at most 1,000 results for a filtered list of runs. */
const MAX_PAGES = 10;
const REQUEST_TIMEOUT_MS = 10_000;

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isTime = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value));

/** Finished, successful, and never repeated: a repeat may hide a failure. */
const isCleanPass = (run) =>
  run.status === 'completed' && run.conclusion === 'success' && run.run_attempt === 1;

const isExpectedRun = (run, sha) =>
  isRecord(run) &&
  Number.isSafeInteger(run.id) &&
  Number.isSafeInteger(run.run_attempt) &&
  typeof run.event === 'string' &&
  typeof run.status === 'string' &&
  isTime(run.created_at) &&
  isTime(run.updated_at) &&
  run.path === WORKFLOW_PATH &&
  run.head_sha === sha;

const isExpectedJob = (job, run) =>
  isRecord(job) &&
  typeof job.name === 'string' &&
  job.run_id === run.id &&
  job.run_attempt === 1 &&
  job.head_sha === run.head_sha;

const fullChecks = (reason) => ({ reuse: false, reason });

/** Why this run must do the full checks whatever earlier runs say, or null. */
export function reasonAgainstReuse(context) {
  if (context.event !== 'push') return 'only a push may reuse a pass';
  if (context.runAttempt !== 1) return 'this run is a repeat';
  if (!Number.isSafeInteger(context.runId)) return 'the id of this run is unknown';
  if (!/^[0-9a-f]{40}$/.test(context.sha)) return 'the commit of this run is unknown';
  if (!/^[\w.-]+\/[\w.-]+$/.test(context.repository)) return 'the repository is unknown';
  return null;
}

/** The runs that can hold the proof: clean passes of a push to this repository, newest first. */
export function runsToInspect(context, runs) {
  return runs
    .filter(
      (run) =>
        run.id !== context.runId &&
        run.event === 'push' &&
        isCleanPass(run) &&
        run.repository?.full_name === context.repository &&
        run.head_repository?.full_name === context.repository
    )
    .toSorted((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id);
}

/**
 * May this run rely on the checks of an earlier run?
 *
 * @param context   { event, runId, runAttempt, sha, repository, now }
 * @param runs      every run of this workflow for this commit, this one included
 * @param jobsByRun Map of run id to all jobs of that run, for each of runsToInspect()
 * @returns         { reuse, reason, runId? }
 */
export function decideReuse(context, runs, jobsByRun) {
  const against = reasonAgainstReuse(context);
  if (against) return fullChecks(against);

  if (!Array.isArray(runs) || !runs.every((run) => isExpectedRun(run, context.sha))) {
    return fullChecks('the list of runs is not as expected');
  }
  if (new Set(runs.map((run) => run.id)).size !== runs.length) {
    return fullChecks('the list of runs names a run twice');
  }
  if (!runs.some((run) => run.id === context.runId)) {
    return fullChecks('the list of runs is out of date: this run is missing');
  }

  const others = runs.filter((run) => run.id !== context.runId);
  if (others.length === 0) return fullChecks('this is the first run of this commit');
  const unfinished = others.find((run) => run.status !== 'completed');
  if (unfinished) return fullChecks(`run ${unfinished.id} of this commit has not finished`);

  // The newest run that did the checks itself. A run that reused a pass proves nothing
  // new, so the age below is always that of real checks.
  let proof = null;
  let checksEndedAt = '';
  for (const run of runsToInspect(context, runs)) {
    const jobs = jobsByRun.get(run.id);
    if (!Array.isArray(jobs) || !jobs.every((job) => isExpectedJob(job, run))) {
      return fullChecks(`the jobs of run ${run.id} are not as expected`);
    }
    const gates = jobs.filter((job) => job.name === GATE_JOB_NAME);
    const checks = jobs.filter((job) => job.name === CHECKS_JOB_NAME);
    if (gates.length !== 1 || checks.length !== 1) {
      return fullChecks(`run ${run.id} does not have exactly one gate and one checks job`);
    }
    if (gates[0].status !== 'completed' || gates[0].conclusion !== 'success') {
      return fullChecks(`the gate of run ${run.id} did not pass`);
    }
    if (checks[0].status === 'completed' && checks[0].conclusion === 'skipped') continue;
    if (checks[0].status !== 'completed' || checks[0].conclusion !== 'success') {
      return fullChecks(`the checks of run ${run.id} did not pass`);
    }
    proof = run;
    checksEndedAt = checks[0].completed_at;
    break;
  }
  if (!proof) return fullChecks('no earlier push of this commit passed the checks');

  const age = isTime(checksEndedAt) ? context.now - Date.parse(checksEndedAt) : Number.NaN;
  if (!(age >= 0 && age <= MAX_PASS_AGE_MS)) {
    return fullChecks(`the pass of run ${proof.id} is too old, or its age is unknown`);
  }

  // Whatever started it: a run that did not pass cleanly counts against the proof,
  // unless it was over before the proof began.
  const contrary = others.find(
    (run) => !isCleanPass(run) && Date.parse(run.updated_at) >= Date.parse(proof.created_at)
  );
  if (contrary) return fullChecks(`run ${contrary.id} of this commit did not pass cleanly`);

  return { reuse: true, runId: proof.id, reason: `run ${proof.id} passed the full checks` };
}

/**
 * Did this commit pass? Every job the gate needs must have succeeded. The one exception
 * is a skipped checks job in a first attempt whose decision job proved an earlier pass.
 *
 * @param context { event, runAttempt }
 * @param needs   the workflow's `needs` context of the gate job
 * @returns       { passed, reason }
 */
export function evaluateGate(context, needs) {
  const expected = [REUSE_JOB_ID, SECRET_SCAN_JOB_ID, CHECKS_JOB_ID];
  if (!isRecord(needs) || !expected.every((id) => isRecord(needs[id]))) {
    return { passed: false, reason: 'the results of the jobs are not as expected' };
  }
  const { [REUSE_JOB_ID]: decision, ...checks } = needs;
  const proven =
    context.event === 'push' &&
    context.runAttempt === 1 &&
    decision.result === 'success' &&
    decision.outputs?.reuse === 'true';

  const missing = Object.entries(checks)
    .filter(
      ([id, job]) =>
        job?.result !== 'success' && !(id === CHECKS_JOB_ID && job?.result === 'skipped' && proven)
    )
    .map(([id, job]) => `${id} (${job?.result ?? 'no result'})`);
  if (missing.length > 0) {
    return { passed: false, reason: `not passed: ${missing.join(', ')}` };
  }
  return {
    passed: true,
    reason:
      checks[CHECKS_JOB_ID].result === 'success'
        ? 'the full checks passed in this run'
        : 'the full checks passed in an earlier run of this commit',
  };
}

/** Reads a paged list to its end. Throws when it is not complete. */
export async function readAll(readPage, key) {
  const items = [];
  let total = null;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const body = await readPage(page);
    if (!isRecord(body) || !Number.isSafeInteger(body.total_count) || !Array.isArray(body[key])) {
      throw new Error(`the list of ${key} is malformed`);
    }
    total ??= body.total_count;
    if (body.total_count !== total) throw new Error(`the list of ${key} changed while it was read`);
    items.push(...body[key]);
    if (items.length === total) return items;
    if (items.length > total || body[key].length === 0) break;
  }
  throw new Error(`the list of ${key} is incomplete`);
}

const toInteger = (value) => (/^\d+$/.test(value ?? '') ? Number(value) : Number.NaN);

const contextFrom = (env) => ({
  event: env.GITHUB_EVENT_NAME ?? '',
  runId: toInteger(env.GITHUB_RUN_ID),
  runAttempt: toInteger(env.GITHUB_RUN_ATTEMPT),
  sha: env.GITHUB_SHA ?? '',
  repository: env.GITHUB_REPOSITORY ?? '',
});

/** Gathers the input of decideReuse(). Every failure to do so selects the full checks. */
export async function reuseFromApi(env, request = fetch, now = Date.now) {
  const context = contextFrom(env);
  const against = reasonAgainstReuse(context);
  if (against) return fullChecks(against);

  const list = (path, key) =>
    readAll(async (page) => {
      const url = new URL(`${env.GITHUB_API_URL}/repos/${context.repository}/actions/${path}`);
      url.searchParams.set('per_page', String(PAGE_SIZE));
      url.searchParams.set('page', String(page));
      const response = await request(url, {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${env.GITHUB_TOKEN}`,
          'X-GitHub-Api-Version': '2022-11-28',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
      return response.json();
    }, key);

  try {
    const workflowFile = WORKFLOW_PATH.split('/').at(-1);
    const runs = await list(
      `workflows/${workflowFile}/runs?head_sha=${context.sha}`,
      'workflow_runs'
    );
    const jobsByRun = new Map();
    for (const run of runsToInspect(context, runs)) {
      jobsByRun.set(run.id, await list(`runs/${run.id}/jobs?filter=all`, 'jobs'));
    }
    return decideReuse({ ...context, now: now() }, runs, jobsByRun);
  } catch (error) {
    // One line, and only the kind of an error this script did not make itself: a parser
    // quotes what it read.
    const detail = error?.constructor === Error ? error.message : error?.name;
    return fullChecks(`the earlier runs could not be read (${detail})`);
  }
}

async function main(mode, env) {
  if (mode === 'reuse') {
    const { reuse, reason } = await reuseFromApi(env);
    console.log(`${reuse ? 'Checks not repeated' : 'Full checks'}: ${reason}.`);
    appendFileSync(env.GITHUB_OUTPUT, `reuse=${reuse}\n`);
    return 0;
  }
  if (mode === 'gate') {
    const { passed, reason } = evaluateGate(contextFrom(env), JSON.parse(env.NEEDS));
    console.log(`${passed ? 'Gate passed' : '::error::Gate failed'}: ${reason}.`);
    if (!passed && contextFrom(env).runAttempt !== 1) {
      console.log('A repeated run needs its own checks: use "Re-run all jobs".');
    }
    return passed ? 0 : 1;
  }
  console.error('Usage: ci-checks.mjs reuse|gate');
  return 2;
}

// Both sides resolved: a link in the path must not turn the gate into a script that does nothing.
const invokedDirectly =
  process.argv[1] !== undefined &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  process.exitCode = await main(process.argv[2], process.env);
}
