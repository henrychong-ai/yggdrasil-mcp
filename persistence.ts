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
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import {
  appendFile,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  stat,
  writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import { withIndexLock } from './index-lock.js';
import {
  APPEND,
  isPlainName,
  isTaken,
  NOT_A_PLAIN_NAME,
  planPath,
  READ,
  REPLACE,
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

// ─── Persistence Manager ─────────────────────────────────────────────────────

const INDEX_FILENAME = 'yggdrasil-plans-index.json';

/** The next index while it is written. Versions before 2.0.0 write `.tmp` without a lock. */
const NEXT_INDEX_FILENAME = `${INDEX_FILENAME}.next`;

/** How long to wait for another process that holds the index lock. A save takes milliseconds. */
const LOCK_TIMEOUT_MS = 10_000;

interface ArchivedPlan {
  sessionId: string;
  files: string[];
  /** The names in the archive, given only when they differ from `files`. */
  archivedAs?: string[];
  year: string;
}

export class PersistenceManager {
  private plansDir: string;
  private dirCreated = false;
  private pendingWrites: Promise<void>[] = [];
  /** Index changes of this process, run one after the other in the order they were made. */
  private indexQueue: Promise<unknown> = Promise.resolve();
  /** Logs with no usable session, by file name, with the version that was read. */
  private unusableLogs = new Map<string, string>();
  private lockTimeoutMs: number;

  constructor(projectRoot?: string, lockTimeoutMs = LOCK_TIMEOUT_MS) {
    this.plansDir = resolvePlansDirectory(projectRoot);
    this.lockTimeoutMs = lockTimeoutMs;
  }

  /** Ensure the plans directory exists. Called lazily on first write. */
  private async ensureDir(): Promise<void> {
    if (this.dirCreated) return;
    await mkdir(this.plansDir, { recursive: true });
    this.dirCreated = true;
  }

  /** Get the resolved plans directory path. */
  public getPlansDir(): string {
    return this.plansDir;
  }

  /** The path of a file in the plans folder. Throws if the name is not plain or is that of a link. */
  private pathOf(name: string): string {
    return planPath(this.plansDir, name);
  }

  /** Why nothing can be written under this name in the plans folder, if it is refused. */
  public refusal(name: string): string | undefined {
    try {
      this.pathOf(name);
      return undefined;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  /**
   * Check if a session ID already exists (in index, on disk as JSONL, or would
   * collide with an existing markdown filename from a promoted plan).
   * Synchronous to avoid converting handleInit to async.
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

  /**
   * Track a fire-and-forget write promise.
   * Tracked writes are awaited by flush() before session loads.
   */
  public track(p: Promise<void>): void {
    this.pendingWrites.push(p);
    const cleanup = (): undefined => {
      this.pendingWrites = this.pendingWrites.filter((w) => w !== p);
      return undefined;
    };
    void p.then(cleanup, cleanup);
  }

  /** Await all pending fire-and-forget writes. */
  public async flush(): Promise<void> {
    await Promise.allSettled(this.pendingWrites);
    this.pendingWrites = [];
  }

  // ─── JSONL Event Writer ──────────────────────────────────────────────────

  /**
   * Append a JSONL event line for the current session state.
   * Fire-and-forget: errors are logged to stderr, never thrown.
   */
  public async appendEvent(session: PlanningSession): Promise<void> {
    try {
      await this.ensureDir();
      const event = {
        timestamp: new Date().toISOString(),
        phase: session.phase,
        session,
      };
      const line = JSON.stringify(event) + '\n';
      await appendFile(this.pathOf(`${session.sessionId}.jsonl`), line, { flag: APPEND });
    } catch (error) {
      console.error(
        `[yggdrasil] Failed to write JSONL event: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  // ─── Markdown Export ──────────────────────────────────────────────────────

  /**
   * Write the rendered Markdown plan to disk.
   * Descriptive sessions: YYYYMMDD-{name}.md (clean, no dp- prefix).
   * Random sessions: YYYYMMDD-dp-{random}.md (legacy behavior).
   * Fire-and-forget: errors are logged to stderr, never thrown.
   */
  public async writeMarkdownPlan(session: PlanningSession, markdownContent: string): Promise<void> {
    try {
      await this.ensureDir();
      const datePrefix = session.createdAt.slice(0, 10).replaceAll('-', '');
      const filename = deriveMarkdownFilename(session.sessionId, datePrefix);
      await writeFile(this.pathOf(filename), markdownContent, { flag: REPLACE });
    } catch (error) {
      console.error(
        `[yggdrasil] Failed to write Markdown plan: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  // ─── Plans Index ──────────────────────────────────────────────────────────

  private async readText(name: string): Promise<string> {
    return readFile(this.pathOf(name), { encoding: 'utf8', flag: READ });
  }

  /**
   * Read the index file as it is, with its content if something in it could not be used.
   * Throws if it exists but cannot be read.
   */
  private async readIndexFile(): Promise<{ index: PlansIndex; damaged?: Buffer }> {
    try {
      const content = await readFile(this.pathOf(INDEX_FILENAME), { flag: READ });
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
   */
  private async findMissingEntries(index: PlansIndex): Promise<PlansIndex> {
    let files: Set<string>;
    try {
      const entries = await readdir(this.plansDir, { withFileTypes: true });
      files = new Set(
        entries.filter((e) => !e.isSymbolicLink() && isPlainName(e.name)).map((e) => e.name)
      );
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
      missing[sessionId] = {
        problem: session.problem,
        name: extractPlanName(sessionId),
        createdAt: session.createdAt,
        finalizedAt: session.phase === 'done' ? session.updatedAt : null,
        selectedBranch: session.selectedApproach ?? null,
        phase: session.phase,
        filePaths: { jsonl: file, markdown: files.has(markdown) ? markdown : null },
      };
    }
    return missing;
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
      const next = await open(this.pathOf(NEXT_INDEX_FILENAME), WRITE);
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
    await writeFile(nextPath, JSON.stringify(index, null, 2) + '\n', {
      flag: REPLACE,
      flush: true,
    });
    await rename(nextPath, this.pathOf(INDEX_FILENAME));
  }

  /**
   * Add or update an entry in the plans index.
   * Called on init (create entry) and finalize (mark complete).
   * Fire-and-forget: errors are logged to stderr, never thrown. The session's own log is written
   * separately, so an entry that could not be saved is added when the index is next used.
   */
  public async updateIndex(sessionId: string, entry: PlanIndexEntry): Promise<void> {
    try {
      await this.changeIndex((index) => {
        index[sessionId] = entry;
      });
    } catch (error) {
      console.error(
        `[yggdrasil] Failed to write plans index: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  // ─── Session Loading ────────────────────────────────────────────────────

  /**
   * Load a planning session from its JSONL event log.
   * Reads the last event line and returns the full session object.
   * Returns null if the session file doesn't exist, is corrupted or holds another session.
   */
  public async loadSession(sessionId: string): Promise<PlanningSession | null> {
    try {
      // Ensure any fire-and-forget writes are flushed before reading
      await this.flush();
      const content = await this.readText(`${sessionId}.jsonl`);
      const lines = content.trim().split('\n');
      const lastLine = lines.at(-1);
      if (!lastLine) return null;

      const { session } = JSON.parse(lastLine) as { session: PlanningSession };
      // Later writes take their file names from the session, so these must be right too.
      const isUsable =
        session.sessionId === sessionId && isPlainName(markdownFilename(sessionId, session));
      return isUsable ? session : null;
    } catch {
      return null;
    }
  }

  // ─── Query Tools ──────────────────────────────────────────────────────────

  /**
   * Scan for .md files in the plans directory not tracked in the Yggdrasil index (CC orphans).
   * Reads first 1KB of each file to extract a title from the first heading.
   */
  private scanCCOrphans(index: PlansIndex): Array<{
    filename: string;
    title: string;
    date: string;
    source: 'cc';
  }> {
    try {
      const files = readdirSync(this.plansDir);

      // Build set of all tracked markdown filenames
      const trackedMd = new Set<string>();
      for (const entry of Object.values(index)) {
        if (entry?.filePaths.markdown) {
          trackedMd.add(entry.filePaths.markdown);
        }
      }

      const orphans: Array<{ filename: string; title: string; date: string; source: 'cc' }> = [];

      for (const file of files) {
        if (!file.endsWith('.md') || trackedMd.has(file)) continue;

        try {
          const filePath = this.pathOf(file);
          const title = extractMarkdownTitle(filePath, file);

          // Extract date from YYYYMMDD- filename prefix or file mtime
          const dateMatch = file.match(/^(\d{8})-/);
          let date: string;
          if (dateMatch) {
            // `!`: capture group 1 is mandatory in the pattern, so it is set whenever the match succeeds.
            date = `${dateMatch[1]!.slice(0, 4)}-${dateMatch[1]!.slice(4, 6)}-${dateMatch[1]!.slice(6, 8)}`;
          } else {
            try {
              date = statSync(filePath).mtime.toISOString().slice(0, 10);
            } catch {
              date = new Date().toISOString().slice(0, 10);
            }
          }

          orphans.push({ filename: file, title, date, source: 'cc' });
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
   * Throws on validation errors (file not found, already tracked, collision, not a plain name, a link).
   */
  public async promotePlan(
    filename: string,
    name: string
  ): Promise<{ oldFilename: string; newFilename: string; indexed: boolean }> {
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

      // Get date from file mtime
      const filePath = this.pathOf(filename);
      const { mtime } = await stat(filePath);
      const datePrefix = mtime.toISOString().slice(0, 10).replaceAll('-', '');

      const newFilename = `${datePrefix}-${kebabName}.md`;

      // Collision check
      if (newFilename !== filename && isTaken(this.plansDir, newFilename)) {
        throw new Error(
          `Target filename "${newFilename}" already exists. Choose a different name.`
        );
      }

      const problem = extractMarkdownTitle(filePath, kebabName);

      // Rename file
      if (newFilename !== filename) {
        await rename(filePath, this.pathOf(newFilename));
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

      return { oldFilename: filename, newFilename, indexed: true };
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

  /** Archive the plans that `options` selects, adding each to `archived` or `skipped`. */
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

    // Determine which entries to archive
    const candidates: Array<{ sessionId: string; entry: PlanIndexEntry }> = [];

    if (options.sessionIds) {
      for (const [i, sid] of options.sessionIds.entries()) {
        if (!isPlainName(sid)) {
          skipped.push(`sessionIds[${String(i)}]: ${NOT_A_PLAIN_NAME}`);
          continue;
        }
        const entry = Object.hasOwn(index, sid) ? index[sid] : undefined;
        if (entry) {
          candidates.push({ sessionId: sid, entry });
        } else {
          skipped.push(`${sid}: not found in index`);
        }
      }
    } else {
      for (const [sessionId, entry] of Object.entries(index)) {
        if (!entry) continue;

        // Source filter
        if (options.source && options.source !== 'all') {
          const entrySource = entry.phase === 'promoted' ? 'promoted' : 'yggdrasil';
          if (options.source !== entrySource) continue;
        }

        // Age filter
        if (cutoffDate && new Date(entry.createdAt) >= cutoffDate) continue;

        candidates.push({ sessionId, entry });
      }
    }

    /** Archive one plan. If that is not possible, say why in `skipped` and go on with the next. */
    const archive = async (id: string, names: string[], createdAt: string): Promise<boolean> => {
      try {
        const files = names.filter((file) => existsSync(this.pathOf(file)));
        if (files.length === 0) throw new Error('no files found on disk');
        archived.push(await this.archiveFiles(id, files, createdAt.slice(0, 4), dryRun));
        return true;
      } catch (error) {
        skipped.push(`${id}: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      }
    };

    for (const { sessionId, entry } of candidates) {
      const { jsonl, markdown } = entry.filePaths;
      const names = [jsonl, markdown].filter((file): file is string => !!file);
      const done = await archive(sessionId, names, entry.createdAt);
      if (done && !dryRun) delete index[sessionId];
    }

    // Archive CC orphans when source is 'cc' or 'all' (not tracked in index)
    if (!options.sessionIds && (options.source === 'cc' || options.source === 'all')) {
      for (const { filename, date } of this.scanCCOrphans(index)) {
        // Age filter on orphan date
        if (cutoffDate && new Date(date) >= cutoffDate) continue;
        await archive(`cc:${filename}`, [filename], date);
      }
    }
  }

  /** The path of archive/YYYY. Throws if the year is no plain name, or if either folder is a link. */
  private archiveDir(year: string): string {
    return planPath(this.pathOf('archive'), year);
  }

  /**
   * Move the files of one plan to archive/YYYY/, or say where they would go. A name that is taken
   * there gets a number, the same one for every file of the plan. Real moves run under the index
   * lock, so no other server can take a name between the check and the move.
   */
  private async archiveFiles(
    sessionId: string,
    files: string[],
    year: string,
    dryRun: boolean
  ): Promise<ArchivedPlan> {
    const archiveDir = this.archiveDir(year);
    const names = freeArchiveNames(archiveDir, files);

    if (!dryRun) {
      await mkdir(archiveDir, { recursive: true });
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
