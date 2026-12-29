/**
 * Cross-process lock for the plans index.
 *
 * Several servers (one per client window) share one plans directory, and every save rewrites the
 * whole index, so a save has to read, change and write it while no other process does the same.
 *
 * Each contender puts an empty ticket file with a unique name in the directory, then lists the
 * tickets. It holds the lock when its ticket is the only live one. Of two contenders, the one that
 * created its ticket later always sees the other's, so two can never hold the lock together.
 *
 * Unique names make cleaning up safe: removing the ticket of a dead process can never remove a
 * ticket that somebody else has just taken. Age is never a reason to remove one, because a
 * suspended process still holds its lock.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readlinkSync } from 'node:fs';
import { readdir, rm, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const TICKET_RE = /^yggdrasil-plans-index\.lock-[\da-f]{16}-([\da-f]{8})-(\d+)$/;

/** Tickets of this process, to tell them from those of a dead process that had the same ID. */
const ownTickets = new Set<string>();

/** Where process IDs can be compared: this machine and, on Linux, this container. */
function processSpaceId(): string {
  let namespace = '';
  try {
    namespace = readlinkSync('/proc/self/ns/pid');
  } catch {
    // Not Linux: process IDs are per machine.
  }
  return createHash('sha256').update(`${hostname()} ${namespace}`).digest('hex').slice(0, 8);
}

const PROCESS_SPACE = processSpaceId();

/** True only if the process that made the ticket is known to have gone. */
function isAbandoned(ticket: string, processSpace: string, pid: number): boolean {
  if (processSpace !== PROCESS_SPACE) return false;
  if (pid === process.pid) return !ownTickets.has(ticket);
  try {
    process.kill(pid, 0); // Signal 0 only checks that the process exists.
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/** List the live tickets, removing the abandoned ones. */
async function liveTickets(dir: string): Promise<string[]> {
  const live: string[] = [];
  for (const name of await readdir(dir)) {
    const match = TICKET_RE.exec(name);
    if (!match) continue;
    // `!`: both capture groups are mandatory in the pattern.
    if (isAbandoned(name, match[1]!, Number(match[2]!))) {
      await rm(path.join(dir, name), { force: true });
    } else {
      live.push(name);
    }
  }
  return live;
}

async function takeTicket(dir: string): Promise<string> {
  // The random part comes first, so that the order of two tickets does not favour a process.
  const ticket = `yggdrasil-plans-index.lock-${randomBytes(8).toString('hex')}-${PROCESS_SPACE}-${String(process.pid)}`;
  ownTickets.add(ticket);
  try {
    await writeFile(path.join(dir, ticket), '', { flag: 'wx' });
  } catch (error) {
    ownTickets.delete(ticket);
    throw error;
  }
  return ticket;
}

async function dropTicket(dir: string, ticket: string): Promise<void> {
  try {
    await rm(path.join(dir, ticket), { force: true, maxRetries: 3 });
  } finally {
    // If the file could not be removed, this process now treats it as abandoned and tries again.
    ownTickets.delete(ticket);
  }
}

/** Wait until this process holds the only live ticket. Throws after `timeoutMs`. */
async function acquire(dir: string, timeoutMs: number): Promise<string> {
  const deadline = performance.now() + timeoutMs;
  let ticket: string | undefined;
  try {
    for (;;) {
      let rivals = (await liveTickets(dir)).filter((name) => name !== ticket);
      if (rivals.length === 0) {
        if (ticket) return ticket;
        ticket = await takeTicket(dir);
        rivals = (await liveTickets(dir)).filter((name) => name !== ticket);
        if (rivals.length === 0) return ticket;
      }

      // The lowest ticket stays in the queue. The others step back, so that somebody gets through.
      if (ticket && rivals.some((name) => name < ticket!)) {
        await dropTicket(dir, ticket);
        ticket = undefined;
      }
      if (performance.now() >= deadline) {
        const error = new Error(
          `The plans index is locked by another process (${path.join(dir, rivals[0]!)}). ` +
            'If no Yggdrasil server is using this directory, delete that file.'
        );
        throw Object.assign(error, { code: 'ELOCKED' });
      }
      await sleep(2 + Math.random() * 10);
    }
  } catch (error) {
    if (ticket) await dropTicket(dir, ticket);
    throw error;
  }
}

/** Run `task` while holding the index lock of `dir`, which must exist. */
export async function withIndexLock<T>(
  dir: string,
  timeoutMs: number,
  task: () => Promise<T>
): Promise<T> {
  const ticket = await acquire(dir, timeoutMs);
  try {
    return await task();
  } finally {
    try {
      await dropTicket(dir, ticket);
    } catch (error) {
      // What the task did still counts. This process removes the ticket when it next uses the lock.
      // Other servers wait for it until then, or until this process ends.
      console.error(
        `[yggdrasil] Failed to release the index lock: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}
