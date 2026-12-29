import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { extractMarkdownTitle, PersistenceManager } from '../persistence.js';
import * as planPaths from '../plan-paths.js';
import type { PlanningSession } from '../planning.js';

// plan-containment.test.ts covers the rest through the tools.

vi.mock('../plan-paths.js', async (importOriginal) => {
  const real = await importOriginal<typeof planPaths>();
  return { ...real, planPath: vi.fn<typeof real.planPath>(real.planPath) };
});

describe.skipIf(process.platform === 'win32')('a link that appears after the check', () => {
  let dir: string;
  let link: string;
  let stderr: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'ygg-paths-'));
    writeFileSync(path.join(dir, 'target'), '# Private');
    link = path.join(dir, 'link');
    symlinkSync(path.join(dir, 'target'), link);
    stderr = vi.spyOn(console, 'error').mockImplementation(vi.fn());
  });
  afterEach(() => {
    vi.mocked(planPaths.planPath).mockReset();
    vi.unstubAllEnvs();
    stderr.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is not followed to read a title', () => {
    expect(extractMarkdownTitle(link, 'fallback')).toBe('fallback');
  });

  /** A plans folder where a link takes the place of `name` once its path has been checked `after` times. */
  function plansWithLateLink(name: string, after = 0): PersistenceManager {
    const plans = path.join(dir, 'plans');
    mkdirSync(plans);
    vi.stubEnv('YGGDRASIL_PLANS_DIR', plans);
    let checks = 0;
    const real = vi.mocked(planPaths.planPath).getMockImplementation()!;
    vi.mocked(planPaths.planPath).mockImplementation((folder, wanted) => {
      const filePath = real(folder, wanted);
      if (wanted === name && checks++ === after) {
        rmSync(filePath, { force: true });
        symlinkSync(path.join(dir, 'target'), filePath);
      }
      return filePath;
    });
    return new PersistenceManager();
  }
  const session = {
    sessionId: 'dp-abcdefgh',
    problem: 'Problem',
    phase: 'done',
    createdAt: '2026-02-06T10:00:00.000Z',
    updatedAt: '2026-02-06T10:00:00.000Z',
  } as PlanningSession;
  const entry = {
    problem: 'Problem',
    createdAt: session.createdAt,
    finalizedAt: null,
    selectedBranch: null,
    phase: 'done',
    filePaths: { jsonl: 'dp-abcdefgh.jsonl', markdown: null },
  };
  const target = () => readFileSync(path.join(dir, 'target'), 'utf8');

  it('is not followed to read a log', async () => {
    const pm = plansWithLateLink('dp-abcdefgh.jsonl');
    await pm.updateIndex('dp-abcdefgh', entry);
    const { found, content } = await pm.getPlan('dp-abcdefgh');
    expect(found).toBe(false);
    expect(content).toContain('ELOOP');
  });

  it.each([
    ['a log', 'dp-abcdefgh.jsonl', 0, 'ELOOP'],
    ['a Markdown plan', '20260206-dp-abcdefgh.md', 0, 'EEXIST'],
    // Checked before the change and again for the write.
    ['the index', 'yggdrasil-plans-index.json.next', 1, 'ELOOP'],
  ])('is not followed to write %s', async (_, name, after, code) => {
    const pm = plansWithLateLink(name, after);
    await pm.appendEvent(session);
    await pm.writeMarkdownPlan(session, '# Plan');
    await pm.updateIndex('dp-abcdefgh', entry);
    expect(stderr).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(code));
    expect(target()).toBe('# Private');
  });

  it('is not followed to keep a damaged index', async () => {
    const index = 'yggdrasil-plans-index.json';
    // Read by the repair, then checked before the change.
    const pm = plansWithLateLink(index, 2);
    const plans = path.join(dir, 'plans');
    writeFileSync(path.join(plans, index), 'damaged');
    await pm.listPlans();
    const copies = readdirSync(plans).filter((name) => name.includes('index.damaged-'));
    expect(copies).toHaveLength(1);
    expect(readFileSync(path.join(plans, copies[0]!), 'utf8')).toBe('damaged');
    expect(target()).toBe('# Private');
  });
});
