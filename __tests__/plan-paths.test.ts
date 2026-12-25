import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { extractMarkdownTitle } from '../persistence.js';
import { APPEND, READ, REPLACE } from '../plan-paths.js';

// plan-containment.test.ts covers the rest through the tools.

describe.skipIf(process.platform === 'win32')('a link that appears after the check', () => {
  let dir: string;
  let link: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'ygg-paths-'));
    writeFileSync(path.join(dir, 'target'), '# Private');
    link = path.join(dir, 'link');
    symlinkSync(path.join(dir, 'target'), link);
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('is refused by the open itself', async () => {
    await expect(readFile(link, { flag: READ })).rejects.toThrow('ELOOP');
    await expect(appendFile(link, 'x', { flag: APPEND })).rejects.toThrow('ELOOP');
    await expect(writeFile(link, 'x', { flag: REPLACE })).rejects.toThrow('ELOOP');
    expect(extractMarkdownTitle(link, 'fallback')).toBe('fallback');
    expect(readFileSync(path.join(dir, 'target'), 'utf8')).toBe('# Private');
    expect(readdirSync(dir)).toHaveLength(2);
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
