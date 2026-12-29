/**
 * Persistence layer for deep_planning sessions.
 *
 * Implements hybrid JSONL event log + Markdown export with a lightweight JSON index.
 * Zero external dependencies — uses only Node.js built-ins (node:crypto, node:fs, node:path, node:os).
 *
 * The session logs (*.jsonl) are the record. The index is a cache of them, plus the promoted plans,
 * which have no log. Every index write happens under a cross-process lock (index-lock.ts), and any
 * session that has a log but no index entry is added back when the index is next used.
 *
 * Storage location resolves from Claude Code's plansDirectory setting:
 * 1. YGGDRASIL_PLANS_DIR env var (explicit override)
 * 2. Project .claude/settings.json → plansDirectory
 * 3. ~/.claude.json → plansDirectory
 * 4. ~/.claude/plans/ (CC default fallback)
 */

import { randomBytes } from 'node:crypto';
import {
  type BigIntStats,
  existsSync,
  readdirSync,
  readFileSync,
  type Stats,
  statSync,
} from 'node:fs';
import { link, lstat, mkdir, open, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import { withIndexLock } from './index-lock.js';
import { planToMarkdown } from './plan-markdown.js';
import {
  APPEND,
  isPlainName,
  isTaken,
  NOT_A_PLAIN_NAME,
  openRegular,
  planPath,
  READ,
  REPLACE,
  RefusedNameError,
  readTextSync,
  WRITE,
} from './plan-paths.js';
import type { PlanningSession } from './planning.js';

// ─── Base62 ID Generation ────────────────────────────────────────────────────

const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/**
 * Generate a cryptographically random Base62 string.
 * Uses node:crypto (zero deps). 8 chars = 47.6 bits of entropy (~218 trillion combinations).
 * Modulo bias is 0.8% — negligible for session IDs.
 */
export function generateId(size = 8): string {
  return Array.from(randomBytes(size), (b) => BASE62[b % 62]).join('');
}

// ─── Kebab-Case Sanitization ────────────────────────────────────────────────

/**
 * Sanitize a string to kebab-case for use in filenames.
 * Lowercase, strip non-alphanum except hyphens, collapse multiples, trim, max 60 chars.
 */
export function toKebabCase(input: string, maxLength = 60): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9-\s]/g, '')
    .replace(/[\s]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, maxLength);
}

/** Regex to detect descriptive session IDs: dp-YYYYMMDD-{name} */
export const DESCRIPTIVE_SESSION_RE = /^dp-\d{8}-/;

/**
 * Extract the human-readable name from a descriptive session ID.
 * Returns undefined for random session IDs.
 * dp-20260315-auth-refactor → 'auth-refactor'
 * dp-kR3xT9vW → undefined
 */
export function extractPlanName(sessionId: string): string | undefined {
  return sessionId.match(/^dp-\d{8}-(.+)$/)?.[1];
}

/**
 * Derive the Markdown export filename from a session ID.
 * Descriptive: dp-YYYYMMDD-name → YYYYMMDD-name.md (strip dp- prefix)
 * Random:      dp-kR3xT9vW     → YYYYMMDD-dp-kR3xT9vW.md (legacy behavior)
 */
export function deriveMarkdownFilename(sessionId: string, datePrefix: string): string {
  return DESCRIPTIVE_SESSION_RE.test(sessionId)
    ? `${sessionId.slice(3)}.md`
    : `${datePrefix}-${sessionId}.md`;
}

/** The Markdown export filename of a session, from its ID and creation time. */
function markdownFilename(sessionId: string, { createdAt }: { createdAt: string }): string {
  return deriveMarkdownFilename(sessionId, createdAt.slice(0, 10).replaceAll('-', ''));
}

/** Turn each run of spaces, hyphens and underscores into one space, and trim the ends. */
function separatorsToSpaces(value: string): string {
  return value.replace(/[\s_-]+/g, ' ').trim();
}

/**
 * Case-insensitive keyword match. Spaces, hyphens and underscores are interchangeable, so
 * "smoke test" finds the kebab-case plan name "smoke-test".
 */
function matchesKeyword(text: string, keyword: string): boolean {
  const lowerText = text.toLowerCase();
  const lowerKeyword = keyword.toLowerCase();
  if (lowerText.includes(lowerKeyword)) return true;

  const words = separatorsToSpaces(lowerKeyword);
  return words !== '' && separatorsToSpaces(lowerText).includes(words);
}

/**
 * Extract a title from a markdown file's first 1KB.
 * Returns the first # heading, or the first non-empty line, or the fallback.
 */
export function extractMarkdownTitle(filePath: string, fallback: string): string {
  try {
    const content = readTextSync(filePath).slice(0, 1024);
    const headingMatch = content.match(/^#\s+(.+)$/m);
    // `!`: capture group 1 is mandatory in the pattern, so it is set whenever the match succeeds.
    return headingMatch
      ? headingMatch[1]!.trim()
      : (content.split('\n').find((l) => l.trim()) ?? fallback);
  } catch {
    return fallback;
  }
}

// ─── Plans Index ─────────────────────────────────────────────────────────────

export interface PlanIndexEntry {
  problem: string;
  name?: string | undefined;
  createdAt: string;
  finalizedAt: string | null;
  selectedBranch: string | null;
  phase: string;
  filePaths: {
    jsonl: string;
    markdown: string | null;
  };
}

export type PlansIndex = Partial<Record<string, PlanIndexEntry>>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPlanIndexEntry(value: unknown): value is PlanIndexEntry {
  if (!isRecord(value) || !isRecord(value['filePaths'])) return false;
  const { jsonl, markdown } = value['filePaths'];
  return (
    typeof value['problem'] === 'string' &&
    typeof value['createdAt'] === 'string' &&
    typeof value['phase'] === 'string' &&
    (jsonl === '' || isPlainName(jsonl)) && // A promoted plan has no log.
    (!markdown || isPlainName(markdown))
  );
}

/** Pick the whole entries out of index text that no longer parses, such as a cut-off file. */
function salvageEntries(text: string): Array<[string, unknown]> {
  const entries: Array<[string, unknown]> = [];
  // An entry as writeIndex() prints it. JSON strings hold no raw line breaks, so a line that
  // starts with exactly two spaces and a brace can only be the end of the entry.
  for (const [entry] of text.matchAll(/^ {2}"(?:[^"\\\n]|\\.)*": \{\n[\s\S]*?^ {2}\}/gm)) {
    try {
      entries.push(...Object.entries(JSON.parse(`{${entry}}`) as Record<string, unknown>));
    } catch {
      // Two writes ran into each other here: this entry is not whole.
    }
  }
  return entries;
}

/** Parse the index text. `damaged` means that something in it could not be used. */
function parseIndex(text: string): { index: PlansIndex; damaged: boolean } {
  let entries: Array<[string, unknown]> | undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed)) entries = Object.entries(parsed);
  } catch {
    // Not JSON: salvaged below.
  }
  const usable = (entries ?? salvageEntries(text)).filter(
    (pair): pair is [string, PlanIndexEntry] => isPlainName(pair[0]) && isPlanIndexEntry(pair[1])
  );
  return {
    index: Object.fromEntries(usable),
    damaged: entries === undefined || usable.length < entries.length,
  };
}

/** The session in the last whole event of a JSONL log, or undefined if there is none. */
function lastSession(log: string): PlanningSession | undefined {
  for (const line of log.trimEnd().split('\n').toReversed()) {
    try {
      const event: unknown = JSON.parse(line);
      const session = isRecord(event) ? event['session'] : undefined;
      if (
        isRecord(session) &&
        ['sessionId', 'problem', 'phase', 'createdAt', 'updatedAt'].every(
          (key) => typeof session[key] === 'string'
        )
      ) {
        return session as unknown as PlanningSession;
      }
    } catch {
      // A line that was cut off mid-write: use the one before it.
    }
  }
  return undefined;
}

/** `session.jsonl` → `session-2.jsonl` */
function numberedName(filename: string, n: number): string {
  const { name, ext } = path.parse(filename);
  return `${name}-${String(n)}${ext}`;
}

/** The names under which to archive `files`: their own, or numbered so that none is taken. */
function freeArchiveNames(archiveDir: string, files: string[]): string[] {
  let names = files;
  for (let n = 2; names.some((name) => isTaken(archiveDir, name)); n++) {
    names = files.map((file) => numberedName(file, n));
    if (!names.every(isPlainName)) {
      throw new Error('The name is taken in the archive, and too long to get a number.');
    }
  }
  return names;
}

// ─── Directory Resolution ────────────────────────────────────────────────────

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  try {
    const content = readFileSync(filePath, 'utf8');
    return JSON.parse(content) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Resolve the plans directory following Claude Code's plansDirectory convention.
 *
 * Resolution order:
 * 1. YGGDRASIL_PLANS_DIR env var (explicit override, highest priority)
 * 2. Project .claude/settings.json → plansDirectory (repo-local CC setting)
 * 3. ~/.claude.json → plansDirectory (global CC setting)
 * 4. ~/.claude/plans/ (CC default fallback)
 */
export function resolvePlansDirectory(projectRoot?: string): string {
  // 1. Env var override
  const envDir = process.env['YGGDRASIL_PLANS_DIR'];
  if (envDir) return envDir;

  // 2. Project-level CC setting
  if (projectRoot) {
    const projectSettings = readJsonSafe(path.join(projectRoot, '.claude', 'settings.json'));
    const plansDir = projectSettings?.['plansDirectory'];
    if (typeof plansDir === 'string') {
      return path.resolve(projectRoot, plansDir);
    }
  }

  // 3. Global CC setting
  const globalConfig = readJsonSafe(path.join(homedir(), '.claude.json'));
  const globalPlansDir = globalConfig?.['plansDirectory'];
  if (typeof globalPlansDir === 'string') return globalPlansDir;

  // 4. CC default
  return path.join(homedir(), '.claude', 'plans');
}

// ─── Failed Writes ───────────────────────────────────────────────────────────

/** The reason that appendEvent() and writeMarkdownPlan() give when the file name is in use. */
export const NAME_TAKEN = 'A file with this name already exists.';

/** The reason that appendEvent() gives when only the log can tell whether the entry was saved. */
export const SAVE_UNCLEAR = 'The write failed, and the file cannot be read to see what is in it.';

const NO_FOLDER = 'The path of the plans folder does not lead to a folder.';

/** What an answer says about a failed write. The error texts of Node contain full paths. */
const WRITE_FAILURES: Partial<Record<string, string>> = {
  EACCES: 'The server lacks permission in the plans folder.',
  EDQUOT: 'The disk quota is used up.',
  EEXIST: NAME_TAKEN,
  EFBIG: 'The file has reached the size limit.',
  EISDIR: 'A folder has the name of the file.',
  ELOCKED: 'Another server is holding the lock of the plans index.',
  ELOOP: 'A link has the name of the file. Links in the plans folder are not followed.',
  ENOSPC: 'The disk is full.',
  ENOTDIR: NO_FOLDER,
  ENXIO: 'The file is not a regular file.',
  EPERM: 'The server lacks permission in the plans folder.',
  EROFS: 'The disk is read-only.',
};

class UnclearError extends Error {}

/** A write under the final name of a file failed. See publish(). */
class PartialFileError extends Error {}

function whyNotWritten(error: unknown): string {
  if (error instanceof RefusedNameError) return error.message;
  if (error instanceof UnclearError) return SAVE_UNCLEAR;
  if (error instanceof PartialFileError) {
    return `${whyNotWritten(error.cause)} This disk has no hard links, so a part of the file can be left and keep the name in use.`;
  }
  const { code = '', syscall } = error as NodeJS.ErrnoException;
  if (code === 'EEXIST' && syscall === 'mkdir') return NO_FOLDER;
  return WRITE_FAILURES[code] ?? 'The error output of the server has the details.';
}

// ─── Persistence Manager ─────────────────────────────────────────────────────

const INDEX_FILENAME = 'yggdrasil-plans-index.json';

/** The next index while it is written. Versions before 2.0.0 write `.tmp` without a lock. */
const NEXT_INDEX_FILENAME = `${INDEX_FILENAME}.next`;

/** A new file while it is written. No plan, log or index has such a name. */
const TEMPORARY_FILE_RE = /^yggdrasil-new-[\da-f]{16}\.tmp$/;

/** A temporary file is in use for milliseconds. One of this age was left by a server that was killed. */
const TEMPORARY_FILE_MS = 86_400_000;

/** What link() fails with on a disk without hard links, depending on the system. */
const NO_HARD_LINKS = new Set([
  'EPERM',
  'EACCES',
  'ENOTSUP',
  'EOPNOTSUPP',
  'ENOSYS',
  'EISDIR',
  'UNKNOWN',
]);

/** How long to wait for another process that holds the index lock. A save takes milliseconds. */
const LOCK_TIMEOUT_MS = 10_000;

/**
 * True if the file is still the other one, by inode, or still what it was when `other` was read, by
 * size and time as well.
 */
async function isSameFile(filePath: string, other: string | BigIntStats): Promise<boolean> {
  const now = await lstat(filePath, { bigint: true });
  const then = typeof other === 'string' ? await lstat(other, { bigint: true }) : other;
  return (
    now.dev === then.dev &&
    now.ino === then.ino &&
    now.size === then.size &&
    now.mtimeNs === then.mtimeNs
  );
}

/** Remove a second name of a file. Returns false if it is not one, or cannot be removed. */
async function removeIfSame(filePath: string, other: string): Promise<boolean> {
  try {
    if (!(await isSameFile(filePath, other))) return false;
    await rm(filePath);
    return true;
  } catch {
    return false;
  }
}

const UNREADABLE_DATE = 'its date cannot be read';

/** The highest `olderThan`. No date is further back than this. */
const MAX_AGE_DAYS = 100_000_000;

/** The error for a `sessionIds` filter that names nothing. */
export const NO_SESSION_IDS =
  'sessionIds must be a JSON array with at least one session ID. Leave it out to select by the other filters.';

interface ArchivedPlan {
  sessionId: string;
  files: string[];
  /** The names in the archive, given only when they differ from `files`. */
  archivedAs?: string[];
  year: string;
}

export class PersistenceManager {
  private plansDir: string;
  /** Index changes of this process, run one after the other in the order they were made. */
  private indexQueue: Promise<unknown> = Promise.resolve();
  /** Logs with no usable session, by file name, with the version that was read. */
  private unusableLogs = new Map<string, string>();
  private lockTimeoutMs: number;

  constructor(projectRoot?: string, lockTimeoutMs = LOCK_TIMEOUT_MS) {
    this.plansDir = resolvePlansDirectory(projectRoot);
    this.lockTimeoutMs = lockTimeoutMs;
  }

  /** Ensure the plans directory exists. Called before every write: it can be removed at any time. */
  private async ensureDir(): Promise<void> {
    await mkdir(this.plansDir, { recursive: true });
  }

  /** Get the resolved plans directory path. */
  public getPlansDir(): string {
    return this.plansDir;
  }

  /** The path of a file in the plans folder. Throws if the name is not plain or is that of a link. */
  private pathOf(name: string): string {
    return planPath(this.plansDir, name);
  }

  /**
   * Run a write. If it fails, report the error on stderr and return the reason in words that an
   * answer can repeat. Returns undefined once everything is written.
   */
  private async attempt(what: string, write: () => Promise<void>): Promise<string | undefined> {
    try {
      await write();
      return undefined;
    } catch (error) {
      console.error(
        `[yggdrasil] Failed to write ${what}: ${error instanceof Error ? error.message : String(error)}`
      );
      return whyNotWritten(error);
    }
  }

  /**
   * Write a new file. It gets its name only when it is whole, and never replaces another file.
   * A failed write, or a killed server, leaves at most a temporary file.
   */
  private async createFile(name: string, content: string): Promise<void> {
    await this.ensureDir();
    const temporary = `yggdrasil-new-${randomBytes(8).toString('hex')}.tmp`;
    const temporaryPath = this.pathOf(temporary);
    const file = await open(temporaryPath, 'wx');
    // From here on the file is ours. If it cannot be removed, removeOldTemporaryFiles() does it.
    try {
      try {
        await file.writeFile(content);
      } finally {
        await file.close();
      }
      await this.publish(temporary, name);
    } finally {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
    }
  }

  /** Copy a file with its permissions. Fails with EEXIST if the new name is taken. */
  private async copyExclusively(content: Buffer, mode: number, name: string): Promise<void> {
    const file = await open(this.pathOf(name), 'wx', mode);
    try {
      await file.chmod(mode).catch(() => undefined); // open() leaves out what the umask forbids.
      await file.writeFile(content);
    } finally {
      await file.close();
    }
  }

  /**
   * Give a whole file a second name in one step. Fails with EEXIST if the name is taken.
   * A disk without hard links gets a copy instead. If that fails half way, the part stays: by then
   * the name can belong to a file of another server, so it must not be removed.
   * Returns true if the new name is that of a copy.
   */
  private async publish(source: string, name: string): Promise<boolean> {
    const target = this.pathOf(name);
    try {
      await link(this.pathOf(source), target);
      return false;
    } catch (error) {
      if (!NO_HARD_LINKS.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }

    const { mode } = await stat(this.pathOf(source));
    const content = await this.readBytes(source);
    try {
      await this.copyExclusively(content, mode & 0o777, name);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).syscall === 'open') throw error;
      if (await this.isWritten(name, content, 0, error)) return true;
      throw new PartialFileError(error instanceof Error ? error.message : String(error), {
        cause: error,
      });
    }
  }

  /**
   * After a failed write: is all of `content` in the file, from byte `start` on? In a log the line
   * end may be missing, because the next entry adds it. Throws an UnclearError if the file cannot be read.
   */
  private async isWritten(
    name: string,
    content: Buffer,
    start: number,
    failure: unknown
  ): Promise<boolean> {
    try {
      const written = (await this.readBytes(name)).subarray(start);
      return name.endsWith('.jsonl')
        ? written.includes(content.subarray(0, -1))
        : written.equals(content);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      const reasons = [failure, error].map((e) => (e instanceof Error ? e.message : String(e)));
      throw new UnclearError(reasons.join('; then '), { cause: error });
    }
  }

  /** Remove the temporary files that killed servers left. Nothing depends on it, so it never fails. */
  private async removeOldTemporaryFiles(): Promise<void> {
    const names = await readdir(this.plansDir).catch(() => []);
    for (const name of names.filter((n) => TEMPORARY_FILE_RE.test(n))) {
      try {
        const filePath = this.pathOf(name);
        const { mtimeMs } = await stat(filePath);
        if (Date.now() - mtimeMs > TEMPORARY_FILE_MS) await rm(filePath);
      } catch {
        // Gone already, or not removable: the next change of the index tries again.
      }
    }
  }

  /**
   * Check if a session ID already exists (in index, on disk as JSONL, or would
   * collide with an existing markdown filename from a promoted plan).
   * Another server can still take the name after this: appendEvent() has the last word.
   */
  public sessionExists(sessionId: string): boolean {
    try {
      const content = readTextSync(this.pathOf(INDEX_FILENAME));
      const index = JSON.parse(content) as PlansIndex;
      if (index[sessionId]) return true;
    } catch {
      /* index missing/corrupt — fall through to file checks */
    }
    if (isTaken(this.plansDir, `${sessionId}.jsonl`)) return true;

    // Check if the derived markdown filename would collide with any existing file
    // (e.g., a promoted plan with the same YYYYMMDD-name.md)
    if (DESCRIPTIVE_SESSION_RE.test(sessionId)) {
      const datePrefix = sessionId.slice(3, 11); // extract YYYYMMDD from dp-YYYYMMDD-name
      const mdFilename = deriveMarkdownFilename(sessionId, datePrefix);
      if (isTaken(this.plansDir, mdFilename)) return true;
    }
    return false;
  }

  // ─── JSONL Event Writer ──────────────────────────────────────────────────

  /**
   * Append the current session state to its log. The first entry of a new session creates the log,
   * so that of two servers that begin the same name only one succeeds.
   * Returns undefined once the entry is in the log, or why it is not: NAME_TAKEN if there is a log
   * already, SAVE_UNCLEAR if that is not known.
   */
  public async appendEvent(session: PlanningSession, isNew = false): Promise<string | undefined> {
    const event = { timestamp: new Date().toISOString(), phase: session.phase, session };
    const line = JSON.stringify(event) + '\n';
    const name = `${session.sessionId}.jsonl`;
    return this.attempt('JSONL event', () =>
      isNew ? this.createFile(name, line) : this.appendLine(name, line)
    );
  }

  private async appendLine(name: string, line: string): Promise<void> {
    await this.ensureDir();
    const log = await openRegular(this.pathOf(name), APPEND);
    let size: number | undefined;
    try {
      try {
        ({ size } = await log.stat());
        // A write that failed half way leaves a line without an end. Start a new one after it.
        const isCutOff =
          size > 0 && (await log.read(Buffer.alloc(1), 0, 1, size - 1)).buffer.toString() !== '\n';
        await log.appendFile(isCutOff ? `\n${line}` : line);
      } finally {
        await log.close();
      }
    } catch (error) {
      if (!(await this.isWritten(name, Buffer.from(line), size ?? 0, error))) throw error;
      console.error(
        `[yggdrasil] The entry in ${name} is whole in spite of an error: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  // ─── Markdown Export ──────────────────────────────────────────────────────

  /**
   * Write the rendered Markdown plan to a new file.
   * Descriptive sessions: YYYYMMDD-{name}.md (clean, no dp- prefix).
   * Random sessions: YYYYMMDD-dp-{random}.md (legacy behavior).
   * Returns why there is no new file, or undefined once it is written.
   */
  public async writeMarkdownPlan(
    session: PlanningSession,
    markdownContent: string
  ): Promise<string | undefined> {
    return this.attempt('Markdown plan', () =>
      this.createFile(markdownFilename(session.sessionId, session), markdownContent)
    );
  }

  // ─── Plans Index ──────────────────────────────────────────────────────────

  private async readBytes(name: string): Promise<Buffer> {
    const file = await openRegular(this.pathOf(name), READ);
    try {
      return await file.readFile();
    } finally {
      await file.close();
    }
  }

  private async readText(name: string): Promise<string> {
    return (await this.readBytes(name)).toString('utf8');
  }

  /**
   * Read the index file as it is, with its content if something in it could not be used.
   * Throws if it exists but cannot be read.
   */
  private async readIndexFile(): Promise<{ index: PlansIndex; damaged?: Buffer }> {
    try {
      const content = await this.readBytes(INDEX_FILENAME);
      const { index, damaged } = parseIndex(content.toString('utf8'));
      return damaged ? { index, damaged: content } : { index };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { index: {} };
      throw error;
    }
  }

  /**
   * Read the plans index, first adding any session that is on disk but not in it.
   * If the repaired index cannot be saved, the repair still applies to this result.
   */
  public async readIndex(): Promise<PlansIndex> {
    const { index, damaged } = await this.readIndexFile();
    const missing = await this.findMissingEntries(index);
    if (!damaged && Object.keys(missing).length === 0) return index;

    try {
      return await this.changeIndex((current) => current);
    } catch (error) {
      console.error(
        `[yggdrasil] Failed to save the repaired plans index: ${error instanceof Error ? error.message : String(error)}`
      );
      return { ...index, ...missing };
    }
  }

  /**
   * Build index entries for the sessions whose log the index does not reflect: those with no entry,
   * and those whose finalize update was lost (the Markdown plan is there, the entry says otherwise).
   * File names alone decide which logs to read, so a complete index costs one directory listing.
   * A session is left out while it is not known whether the Markdown file is its own.
   */
  private async findMissingEntries(index: PlansIndex): Promise<PlansIndex> {
    let files: Set<string>;
    try {
      const entries = await readdir(this.plansDir, { withFileTypes: true });
      files = new Set(entries.filter((e) => e.isFile() && isPlainName(e.name)).map((e) => e.name));
    } catch {
      return {}; // No plans directory yet
    }

    const missing: PlansIndex = {};
    for (const file of files) {
      if (!file.endsWith('.jsonl')) continue;
      const sessionId = file.slice(0, -'.jsonl'.length);
      if (!isPlainName(sessionId)) continue;
      const entry = Object.hasOwn(index, sessionId) ? index[sessionId] : undefined;
      if (entry && (entry.phase === 'done' || !files.has(markdownFilename(sessionId, entry)))) {
        continue;
      }

      const session = await this.readLoggedSession(file, sessionId);
      if (!session || (entry && session.phase !== 'done')) continue;
      const markdown = markdownFilename(sessionId, session);
      const isTracked = Object.entries(index).some(
        ([id, other]) => id !== sessionId && other?.filePaths.markdown === markdown
      );
      const hasMarkdown =
        files.has(markdown) && !isTracked && (await this.isPlanOf(session, markdown));
      if (hasMarkdown === undefined) continue; // The next repair decides.
      missing[sessionId] = {
        problem: session.problem,
        name: extractPlanName(sessionId),
        createdAt: session.createdAt,
        finalizedAt: session.phase === 'done' ? session.updatedAt : null,
        selectedBranch: session.selectedApproach ?? null,
        phase: session.phase,
        filePaths: { jsonl: file, markdown: hasMarkdown ? markdown : null },
      };
    }
    return missing;
  }

  /**
   * True if the Markdown file holds exactly the plan of this session. The name alone proves nothing:
   * a promoted plan can have it, and so can a file that somebody put there. Returns undefined if the
   * file cannot be read now.
   */
  private async isPlanOf(session: PlanningSession, markdown: string): Promise<boolean | undefined> {
    if (session.phase !== 'done') return false;
    let plan: Buffer;
    try {
      plan = Buffer.from(planToMarkdown(session));
    } catch {
      return false; // Parts of the session are missing in the log.
    }
    try {
      return (await this.readBytes(markdown)).equals(plan);
    } catch (error) {
      const isGone = (error as NodeJS.ErrnoException).code === 'ENOENT';
      if (isGone || error instanceof RefusedNameError) return false;
      console.error(
        `[yggdrasil] Failed to read ${markdown}: ${error instanceof Error ? error.message : String(error)}`
      );
      return undefined;
    }
  }

  /** Read the current state of a session from its log. An unusable log is read once per version. */
  private async readLoggedSession(
    file: string,
    sessionId: string
  ): Promise<PlanningSession | undefined> {
    try {
      const { size, mtimeMs } = await stat(this.pathOf(file));
      const version = `${String(size)}:${String(mtimeMs)}`;
      if (this.unusableLogs.get(file) === version) return undefined;

      const session = lastSession(await this.readText(file));
      if (session?.sessionId === sessionId) return session;
      this.unusableLogs.set(file, version);
      console.error(`[yggdrasil] Skipping a log with no usable session: ${file}`);
    } catch (error) {
      console.error(
        `[yggdrasil] Failed to read ${file}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    return undefined;
  }

  /**
   * Change the index: read it, add the sessions it lacks, apply `change` and write it back, all
   * under the lock. If `change` throws, nothing is written.
   */
  private changeIndex<T>(change: (index: PlansIndex) => T | Promise<T>): Promise<T> {
    const update = async (): Promise<T> => {
      await this.ensureDir();
      return withIndexLock(this.plansDir, this.lockTimeoutMs, async () => {
        const { index, damaged } = await this.readIndexFile();
        Object.assign(index, await this.findMissingEntries(index));
        await this.checkIndexCanBeReplaced();
        await this.removeOldTemporaryFiles();
        const result = await change(index);
        if (damaged) await this.keepDamagedIndex(damaged);
        await this.writeIndex(index);
        return result;
      });
    };
    const result = this.indexQueue.then(update);
    this.indexQueue = result.catch(() => undefined); // The caller handles the failure.
    return result;
  }

  /** Throw if writeIndex() would be refused, before a change moves files that it could not record. */
  private async checkIndexCanBeReplaced(): Promise<void> {
    this.pathOf(INDEX_FILENAME);
    try {
      const next = await openRegular(this.pathOf(NEXT_INDEX_FILENAME), WRITE);
      await next.close();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  /** Keep the content of a damaged index in a new file before the index is replaced. */
  private async keepDamagedIndex(content: Buffer): Promise<void> {
    const copy = `yggdrasil-plans-index.damaged-${String(Date.now())}-${generateId(4)}.json`;
    await writeFile(this.pathOf(copy), content, { flag: 'wx' }); // Never opens what is there.
    console.error(`[yggdrasil] The plans index was damaged. Repaired it and kept a copy: ${copy}`);
  }

  /**
   * Replace the index file in one step, flushed to disk first. Call only while holding the lock.
   */
  private async writeIndex(index: PlansIndex): Promise<void> {
    const nextPath = this.pathOf(NEXT_INDEX_FILENAME);
    const next = await openRegular(nextPath, REPLACE);
    try {
      await next.writeFile(JSON.stringify(index, null, 2) + '\n');
      await next.sync();
    } finally {
      await next.close();
    }
    await rename(nextPath, this.pathOf(INDEX_FILENAME));
  }

  /**
   * Add or update an entry in the plans index.
   * Called on init (create entry) and finalize (mark complete).
   * Returns why the entry was not saved, or undefined once it is. The session's own log is written
   * separately, so a session without an entry gets one when the index is next used.
   * Calls take effect in the order in which they are made. An entry keeps its Markdown file if the
   * new one has none: two servers can finalize one session, and only the first writes the file.
   */
  public async updateIndex(sessionId: string, entry: PlanIndexEntry): Promise<string | undefined> {
    return this.attempt('plans index', () =>
      this.changeIndex((index) => {
        const known = Object.hasOwn(index, sessionId) ? index[sessionId] : undefined;
        const markdown = entry.filePaths.markdown ?? known?.filePaths.markdown ?? null;
        index[sessionId] = { ...entry, filePaths: { ...entry.filePaths, markdown } };
      })
    );
  }

  // ─── Session Loading ────────────────────────────────────────────────────

  /**
   * Load a planning session from its JSONL event log.
   * Returns the full session object in the last whole event, so a cut-off line does not matter.
   * Returns null if the session file doesn't exist, is corrupted or holds another session.
   */
  public async loadSession(sessionId: string): Promise<PlanningSession | null> {
    try {
      const session = lastSession(await this.readText(`${sessionId}.jsonl`));
      // Later writes take their file names from the session, so these must be right too.
      const isUsable =
        session?.sessionId === sessionId && isPlainName(markdownFilename(sessionId, session));
      return isUsable ? session : null;
    } catch {
      return null;
    }
  }

  // ─── Query Tools ──────────────────────────────────────────────────────────

  /**
   * True if a session log in the folder has the name that goes with this Markdown file. Such a file
   * is no Claude Code plan: the session can be about to finish, with its index entry still to come.
   */
  private belongsToSession(markdown: string): boolean {
    const [, stem = '', id = ''] = /^(\d{8}-(.+))\.md$/.exec(markdown) ?? [];
    return [`dp-${stem}.jsonl`, `${id}.jsonl`].some(
      (log) => stem !== '' && isPlainName(log) && isTaken(this.plansDir, log)
    );
  }

  /**
   * Scan for .md files in the plans directory that belong to no index entry and no session log.
   * Reads first 1KB of each file to extract a title from the first heading.
   */
  private scanCCOrphans(index: PlansIndex): Array<{
    filename: string;
    title: string;
    date: string;
    source: 'cc';
    /** Undefined if it cannot be read. */
    stats: Stats | undefined;
  }> {
    try {
      const files = readdirSync(this.plansDir, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name);

      // Build set of all tracked markdown filenames
      const trackedMd = new Set<string>();
      for (const entry of Object.values(index)) {
        if (entry?.filePaths.markdown) {
          trackedMd.add(entry.filePaths.markdown);
        }
      }

      const orphans: ReturnType<typeof this.scanCCOrphans> = [];

      for (const file of files) {
        if (!file.endsWith('.md') || trackedMd.has(file) || this.belongsToSession(file)) continue;

        try {
          const filePath = this.pathOf(file);
          const title = extractMarkdownTitle(filePath, file);
          let stats: Stats | undefined;
          try {
            stats = statSync(filePath);
          } catch {
            // Listed all the same, but not archived by age.
          }

          // Extract date from YYYYMMDD- filename prefix or file mtime
          const dateMatch = file.match(/^(\d{8})-/);
          let date: string;
          if (dateMatch) {
            // `!`: capture group 1 is mandatory in the pattern, so it is set whenever the match succeeds.
            date = `${dateMatch[1]!.slice(0, 4)}-${dateMatch[1]!.slice(4, 6)}-${dateMatch[1]!.slice(6, 8)}`;
          } else {
            date = (stats?.mtime ?? new Date()).toISOString().slice(0, 10);
          }

          orphans.push({ filename: file, title, date, source: 'cc', stats });
        } catch {
          // Skip unreadable files, and links
        }
      }

      return orphans.toSorted((a, b) => b.date.localeCompare(a.date));
    } catch {
      return [];
    }
  }

  /**
   * List saved plans with unified view of Yggdrasil plans and CC orphans.
   * Supports filters: status, keyword, source, and pagination via limit/offset.
   */
  public async listPlans(filters?: {
    status?: 'complete' | 'in-progress' | undefined;
    keyword?: string | undefined;
    source?: 'yggdrasil' | 'cc' | 'all' | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
  }): Promise<{
    total: number;
    offset: number;
    limit: number;
    plans: Array<{
      id: string;
      source: 'yggdrasil' | 'cc' | 'promoted';
      title: string;
      date: string;
      phase?: string;
      name?: string | undefined;
      filePaths?: { jsonl: string; markdown: string | null };
    }>;
  }> {
    const source = filters?.source ?? 'yggdrasil';
    const limit = Math.min(Math.max(filters?.limit ?? 20, 1), 50);
    const offset = Math.max(filters?.offset ?? 0, 0);
    const index = await this.readIndex();

    type PlanEntry = {
      id: string;
      source: 'yggdrasil' | 'cc' | 'promoted';
      title: string;
      date: string;
      phase?: string;
      name?: string | undefined;
      filePaths?: { jsonl: string; markdown: string | null };
      /** Full ISO timestamp for stable sorting. Not included in output. */
      _sortKey: string;
      /** Texts the keyword filter searches. Not included in output. */
      _searchTexts: string[];
    };

    let allPlans: PlanEntry[] = [];

    // Yggdrasil plans from index
    if (source === 'yggdrasil' || source === 'all') {
      const yggEntries = Object.entries(index)
        .filter((pair): pair is [string, PlanIndexEntry] => pair[1] !== undefined)
        .map(([sessionId, entry]) => ({
          id: sessionId,
          source: (entry.phase === 'promoted' ? 'promoted' : 'yggdrasil') as
            | 'yggdrasil'
            | 'promoted',
          title: entry.name ?? entry.problem,
          date: entry.createdAt.slice(0, 10),
          phase: entry.phase,
          name: entry.name,
          filePaths: entry.filePaths,
          _sortKey: entry.createdAt,
          _searchTexts: entry.name === undefined ? [entry.problem] : [entry.name, entry.problem],
        }));

      // Apply status filter (Yggdrasil only). A promoted plan is a finished document.
      if (filters?.status) {
        const wantComplete = filters.status === 'complete';
        allPlans.push(
          ...yggEntries.filter(
            (e) => (e.phase === 'done' || e.phase === 'promoted') === wantComplete
          )
        );
      } else {
        allPlans.push(...yggEntries);
      }
    }

    // CC orphans
    if (source === 'cc' || source === 'all') {
      const orphans = this.scanCCOrphans(index);
      allPlans.push(
        ...orphans.map((o) => ({
          id: o.filename,
          source: 'cc' as const,
          title: o.title,
          date: o.date,
          _sortKey: `${o.date}T00:00:00.000Z`,
          _searchTexts: [o.title],
        }))
      );
    }

    // Keyword filter
    if (filters?.keyword) {
      const { keyword } = filters;
      allPlans = allPlans.filter((e) =>
        e._searchTexts.some((text) => matchesKeyword(text, keyword))
      );
    }

    // Sort by full timestamp descending (newest first)
    allPlans.sort((a, b) => b._sortKey.localeCompare(a._sortKey));

    const total = allPlans.length;
    const paginated = allPlans.slice(offset, offset + limit);

    // Strip the internal fields from the output
    return {
      total,
      offset,
      limit,
      plans: paginated.map((plan) => {
        const { _sortKey, _searchTexts, ...rest } = plan;
        return rest;
      }),
    };
  }

  /**
   * Get a specific saved plan by sessionId.
   * Returns JSONL events or Markdown content based on format parameter.
   */
  public async getPlan(
    sessionId: string,
    format: 'jsonl' | 'markdown' = 'markdown'
  ): Promise<{ found: boolean; content: string; format: string }> {
    if (!isPlainName(sessionId)) return { found: false, content: NOT_A_PLAIN_NAME, format };
    const index = await this.readIndex();
    const entry = Object.hasOwn(index, sessionId) ? index[sessionId] : undefined;

    if (!entry) {
      return { found: false, content: `No plan found with sessionId "${sessionId}".`, format };
    }
    if (format === 'jsonl' && !entry.filePaths.jsonl) {
      return { found: false, content: 'A promoted plan has no session log.', format };
    }

    try {
      if (format === 'jsonl') {
        const content = await this.readText(entry.filePaths.jsonl);
        return { found: true, content, format: 'jsonl' };
      }

      if (entry.filePaths.markdown) {
        const content = await this.readText(entry.filePaths.markdown);
        return { found: true, content, format: 'markdown' };
      }

      // Markdown not available (session not finalized), fall back to JSONL
      const content = await this.readText(entry.filePaths.jsonl);
      return { found: true, content, format: 'jsonl' };
    } catch (error) {
      return {
        found: false,
        content: `Failed to read plan file: ${error instanceof Error ? error.message : String(error)}`,
        format,
      };
    }
  }

  // ─── Plan Promotion ──────────────────────────────────────────────────────

  /**
   * Promote a CC-generated .md plan file: rename to YYYYMMDD-{name}.md and add to index.
   * Never replaces a file. `note` says if the plan has its new name but the old file is still there.
   * Throws on validation errors (file not found, already tracked, collision, not a plain name, a link).
   */
  public async promotePlan(
    filename: string,
    name: string
  ): Promise<{ oldFilename: string; newFilename: string; indexed: boolean; note?: string }> {
    if (!existsSync(this.pathOf(filename))) {
      throw new Error(`File "${filename}" not found in plans directory.`);
    }

    if (!filename.endsWith('.md')) {
      throw new Error(`File "${filename}" is not a Markdown file.`);
    }

    const kebabName = toKebabCase(name);
    if (!kebabName) {
      throw new Error('Name results in empty string after sanitization.');
    }

    return this.changeIndex(async (index) => {
      // Check not already in index
      for (const entry of Object.values(index)) {
        if (entry?.filePaths.markdown === filename) {
          throw new Error(`File "${filename}" is already tracked in the Yggdrasil index.`);
        }
      }
      if (this.belongsToSession(filename)) {
        throw new Error(`File "${filename}" has the name of the plan of a session in the folder.`);
      }

      // Get date from file mtime
      const filePath = this.pathOf(filename);
      const stats = await lstat(filePath, { bigint: true });
      if (!stats.isFile()) throw new Error(`"${filename}" is not a regular file.`);
      const { mtime } = stats;
      const datePrefix = mtime.toISOString().slice(0, 10).replaceAll('-', '');

      const newFilename = `${datePrefix}-${kebabName}.md`;

      const taken = `Target filename "${newFilename}" already exists. Choose a different name.`;
      if (newFilename !== filename && isTaken(this.plansDir, newFilename)) throw new Error(taken);

      if (this.belongsToSession(newFilename)) {
        throw new Error(
          `"${newFilename}" is the name for the plan of a session in the folder. Choose a different name.`
        );
      }

      const problem = extractMarkdownTitle(filePath, kebabName);

      let note: string | undefined;
      if (newFilename !== filename) {
        let isCopy: boolean;
        try {
          isCopy = await this.publish(filename, newFilename);
        } catch (error) {
          if (error instanceof PartialFileError || error instanceof UnclearError) {
            throw new Error(whyNotWritten(error), { cause: error });
          }
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          throw new Error(taken, { cause: error }); // Taken after the check above.
        }
        try {
          if (await isSameFile(filePath, isCopy ? stats : this.pathOf(newFilename))) {
            await rm(filePath);
          } else {
            note = `"${filename}" was changed or replaced in the meantime, so it is still there.`;
          }
        } catch (error) {
          console.error(
            `[yggdrasil] Failed to remove ${filename}: ${error instanceof Error ? error.message : String(error)}`
          );
          if (isTaken(this.plansDir, filename)) {
            if (!isCopy && (await removeIfSame(this.pathOf(newFilename), filePath))) {
              throw new Error(`"${filename}" could not be removed, so it was not promoted.`, {
                cause: error,
              });
            }
            note = `"${filename}" could not be removed, so it is still there.`;
          }
        }
      }

      index[`promoted-${datePrefix}-${kebabName}`] = {
        problem,
        name: kebabName,
        createdAt: mtime.toISOString(),
        finalizedAt: mtime.toISOString(),
        selectedBranch: null,
        phase: 'promoted',
        filePaths: {
          jsonl: '',
          markdown: newFilename,
        },
      };

      return {
        oldFilename: filename,
        newFilename,
        indexed: true,
        ...(note !== undefined && { note }),
      };
    });
  }

  // ─── Plan Archiving ──────────────────────────────────────────────────────

  /**
   * Archive old plan files by moving them to archive/YYYY/ subdirectory.
   * Removes archived entries from the index. Default mode is dry run (preview only).
   * Moving files needs a filter: without one, every plan would go, active sessions included.
   */
  public async archivePlans(options: {
    olderThan?: number | undefined;
    sessionIds?: string[] | undefined;
    source?: 'yggdrasil' | 'cc' | 'promoted' | 'all' | undefined;
    dryRun?: boolean | undefined;
  }): Promise<{
    dryRun: boolean;
    archived: ArchivedPlan[];
    skipped: string[];
    totalFiles: number;
  }> {
    const dryRun = options.dryRun ?? true;
    if (options.sessionIds?.length === 0) throw new Error(NO_SESSION_IDS);
    if (options.olderThan !== undefined && !(options.olderThan <= MAX_AGE_DAYS)) {
      throw new Error(`olderThan can be at most ${String(MAX_AGE_DAYS)} days.`);
    }
    const hasFilter =
      options.olderThan !== undefined ||
      options.sessionIds !== undefined ||
      (options.source !== undefined && options.source !== 'all');
    if (!dryRun && !hasFilter) {
      throw new Error(
        'archive_plans with dryRun: false needs a filter: olderThan, sessionIds, or a source of ' +
          '"yggdrasil", "cc" or "promoted". Source "all" selects every plan, so combine it with olderThan.'
      );
    }

    const archived: ArchivedPlan[] = [];
    const skipped: string[] = [];

    if (dryRun) {
      await this.archiveMatching(await this.readIndex(), options, true, archived, skipped);
    } else {
      await this.changeIndex((index) =>
        this.archiveMatching(index, options, false, archived, skipped)
      );
    }

    const totalFiles = archived.reduce((sum, { files }) => sum + files.length, 0);
    return { dryRun, archived, skipped, totalFiles };
  }

  /**
   * Archive the plans that meet all of `options`, adding each to `archived` or `skipped`. A plan that
   * is named in `sessionIds` but does not meet the rest is skipped with the reason.
   */
  private async archiveMatching(
    index: PlansIndex,
    options: {
      olderThan?: number | undefined;
      sessionIds?: string[] | undefined;
      source?: 'yggdrasil' | 'cc' | 'promoted' | 'all' | undefined;
    },
    dryRun: boolean,
    archived: ArchivedPlan[],
    skipped: string[]
  ): Promise<void> {
    const cutoffDate =
      options.olderThan === undefined
        ? null
        : new Date(Date.now() - options.olderThan * 86_400_000);

    /** Why the age filter leaves out a plan of this date, if it does. */
    const tooYoung = (date: Date | undefined): string | undefined => {
      if (!cutoffDate) return undefined;
      if (!date || Number.isNaN(date.getTime())) return UNREADABLE_DATE;
      return date < cutoffDate
        ? undefined
        : `it is not older than ${String(options.olderThan)} days`;
    };

    /** Why the other filters leave this plan out, if they do. */
    const exclusion = (entry: PlanIndexEntry): string | undefined => {
      if (options.source && options.source !== 'all') {
        const entrySource = entry.phase === 'promoted' ? 'promoted' : 'yggdrasil';
        if (options.source !== entrySource) {
          return `its source is "${entrySource}", not "${options.source}"`;
        }
      }
      return tooYoung(new Date(entry.createdAt));
    };

    // Determine which entries to archive
    const candidates: Array<{ sessionId: string; entry: PlanIndexEntry }> = [];

    if (options.sessionIds) {
      for (const [i, sid] of options.sessionIds.entries()) {
        if (options.sessionIds.indexOf(sid) < i) continue; // Given twice.
        if (!isPlainName(sid)) {
          skipped.push(`sessionIds[${String(i)}]: ${NOT_A_PLAIN_NAME}`);
          continue;
        }
        const entry = Object.hasOwn(index, sid) ? index[sid] : undefined;
        const reason = entry ? exclusion(entry) : 'not found in index';
        if (entry && reason === undefined) {
          candidates.push({ sessionId: sid, entry });
        } else {
          skipped.push(`${sid}: ${reason}`);
        }
      }
    } else {
      for (const [sessionId, entry] of Object.entries(index)) {
        const reason = entry && exclusion(entry);
        if (entry && reason === undefined) candidates.push({ sessionId, entry });
        if (reason === UNREADABLE_DATE) skipped.push(`${sessionId}: ${reason}`);
      }
    }
    // Before any log moves: without its log, a Markdown file no longer belongs to a session.
    const hasOrphans = !options.sessionIds && (options.source === 'cc' || options.source === 'all');
    const orphans = hasOrphans ? this.scanCCOrphans(index) : [];

    /** Archive one plan. If that is not possible, say why in `skipped` and go on with the next. */
    const archive = async (
      id: string,
      names: string[],
      createdAt: string,
      check?: () => void
    ): Promise<boolean> => {
      try {
        const files = names.filter((file) => existsSync(this.pathOf(file)));
        const other = files.find((file) => !statSync(this.pathOf(file)).isFile());
        if (other !== undefined) throw new Error(`"${other}" is not a regular file.`);
        if (files.length === 0) throw new Error('no files found on disk');
        archived.push(await this.archiveFiles(id, files, createdAt.slice(0, 4), dryRun, check));
        return true;
      } catch (error) {
        skipped.push(`${id}: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      }
    };

    const filesOf = ({ filePaths: { jsonl, markdown } }: PlanIndexEntry): string[] =>
      [jsonl, markdown].filter((file): file is string => !!file);
    // An index of an earlier version can have one Markdown file in two entries.
    const selected = new Set(candidates.map(({ entry }) => entry));
    const kept = Object.values(index).filter((entry) => entry && !selected.has(entry));
    const keptFiles = new Set(kept.flatMap((entry) => (entry ? filesOf(entry) : [])));

    for (const { sessionId, entry } of candidates) {
      const names = filesOf(entry);
      const shared = names.find((name) => keptFiles.has(name));
      if (shared !== undefined) {
        skipped.push(`${sessionId}: "${shared}" also belongs to a plan that is not selected`);
        continue;
      }
      const done = await archive(sessionId, names, entry.createdAt);
      if (done && !dryRun) delete index[sessionId];
    }

    // Archive CC orphans when source is 'cc' or 'all' (not tracked in index)
    for (const { filename, date, stats } of orphans) {
      const reason = tooYoung(stats?.mtime);
      const check = (): void => {
        if (!cutoffDate) return;
        const now = statSync(this.pathOf(filename));
        const change = now.ino === stats?.ino ? tooYoung(now.mtime) : 'it was replaced just now';
        if (change !== undefined) throw new Error(change);
      };
      if (reason === undefined) await archive(`cc:${filename}`, [filename], date, check);
      if (reason === UNREADABLE_DATE) skipped.push(`cc:${filename}: ${reason}`);
    }
  }

  /** The path of archive/YYYY. Throws if the year is no plain name, or if either folder is a link. */
  private archiveDir(year: string): string {
    return planPath(this.pathOf('archive'), year);
  }

  /**
   * Move the files of one plan to archive/YYYY/, or say where they would go. A name that is taken
   * there gets a number, the same one for every file of the plan. Real moves run under the index
   * lock, so no other server can take a name between the check and the move. `check` runs directly
   * before the first move, and throws if the plan must stay after all.
   */
  private async archiveFiles(
    sessionId: string,
    files: string[],
    year: string,
    dryRun: boolean,
    check?: () => void
  ): Promise<ArchivedPlan> {
    const archiveDir = this.archiveDir(year);
    const names = freeArchiveNames(archiveDir, files);

    if (!dryRun) {
      await mkdir(archiveDir, { recursive: true });
      check?.();
      for (const [i, file] of files.entries()) {
        try {
          // `!`: names has one element per file.
          await rename(this.pathOf(file), planPath(archiveDir, names[i]!));
        } catch (error) {
          if (i === 0) throw error;
          const moved = names.slice(0, i).join(', ');
          throw new Error(
            `${error instanceof Error ? error.message : String(error)}. Already in archive/${year}: ${moved}`,
            { cause: error }
          );
        }
      }
    }

    return { sessionId, files, ...(names === files ? {} : { archivedAs: names }), year };
  }
}
