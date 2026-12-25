/**
 * Paths of the files in the plans folder.
 *
 * The path of every plan, log, index and archive file is built by planPath() or isTaken(), from a
 * plain name, so that no tool argument and no content of a file can lead out of the folder.
 * index-lock.ts is the exception: it makes up the names of its own files.
 */
import { closeSync, constants, lstatSync, openSync, readFileSync, type Stats } from 'node:fs';
import path from 'node:path';

/** Makes opening a link fail. Not defined on Windows, where the check in planPath() is the only one. */
const NO_FOLLOW = (constants.O_NOFOLLOW as number | undefined) ?? 0;

export const READ = constants.O_RDONLY | NO_FOLLOW;
export const APPEND = constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | NO_FOLLOW;
/** Opens only a file that exists. */
export const WRITE = constants.O_WRONLY | NO_FOLLOW;
export const REPLACE = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NO_FOLLOW;

/** On Windows a colon starts a drive path or names a hidden part of a file. */
const NOT_IN_A_NAME = process.platform === 'win32' ? /[/\\:\p{Cc}]/u : /[/\\\p{Cc}]/u;

/** File systems allow 255 characters or bytes. */
const MAX_NAME_LENGTH = 255;

/** Does not repeat the name, which can be long or misleading. */
export const NOT_A_PLAIN_NAME =
  'That is not a plain name. Give a session ID or a file name exactly as list_plans shows it, without a folder.';

/**
 * True for the name of something directly in a folder. Any name is good that has no slash,
 * backslash or control character (nor, on Windows, a colon) and that is more than dots and spaces.
 */
export function isPlainName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length <= MAX_NAME_LENGTH &&
    !NOT_IN_A_NAME.test(name) &&
    !/^[. ]*$/.test(name)
  );
}

/** What has this path itself, link or not, or undefined if nothing can be found there. */
function lookUp(filePath: string): Stats | undefined {
  try {
    return lstatSync(filePath);
  } catch {
    return undefined;
  }
}

function join(folder: string, name: string): string {
  if (!isPlainName(name)) throw new Error(NOT_A_PLAIN_NAME);
  return path.join(folder, name);
}

/** The path of `name` in `folder`. Throws if the name is not plain, or if it is that of a link. */
export function planPath(folder: string, name: string): string {
  const filePath = join(folder, name);
  if (lookUp(filePath)?.isSymbolicLink()) {
    throw new Error(`"${name}" is a link. Links in the plans folder are not followed.`);
  }
  return filePath;
}

/** True if anything in `folder` has this name, even a link that points at nothing. */
export function isTaken(folder: string, name: string): boolean {
  return lookUp(join(folder, name)) !== undefined;
}

/** Read a text file, but not through a link. */
export function readTextSync(filePath: string): string {
  const file = openSync(filePath, READ);
  try {
    return readFileSync(file, 'utf8');
  } finally {
    closeSync(file);
  }
}
