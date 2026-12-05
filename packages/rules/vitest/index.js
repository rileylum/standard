// @ts-check
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

/**
 * The vitest module's public entry: what a project's vitest.config.ts takes from @standard/rules. Plain JavaScript,
 * like oxlint/, because Node won't strip types from files under node_modules. It reads git's own records with
 * node:fs and starts no process, so it holds the package's platform boundary.
 */

/** Characters picomatch reads as glob syntax, each escaped with a backslash: `*` → `\*`. */
const GLOB_SYNTAX = /[\\*?[\]{}()!+@]/gu;

/** A file's text, or undefined when it can't be read. */
const readText = (/** @type {string} */ file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};

/** A path's real path, or undefined when it is gone. */
const real = (/** @type {string} */ path) => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};

/**
 * The repository's common git dir for a checkout at root: root/.git when it is a folder; for a .git file
 * ("gitdir: <dir>", a linked worktree's), the commondir that dir names, or the dir itself. Undefined with no .git.
 */
const commonDir = (/** @type {string} */ root) => {
  const dotGit = resolve(root, ".git");
  let stat;
  try {
    stat = statSync(dotGit);
  } catch {
    return undefined;
  }
  if (stat.isDirectory()) {
    return dotGit;
  }
  const pointer = readText(dotGit)?.match(/^gitdir: (.+)$/mu)?.[1]?.trim();
  if (pointer === undefined) {
    return undefined;
  }
  const gitDir = resolve(root, pointer);
  const common = readText(resolve(gitDir, "commondir"))?.trim();
  return common === undefined || common === "" ? gitDir : resolve(gitDir, common);
};

/**
 * The folder of each linked worktree git records in its common dir (worktrees/<name>/gitdir names the worktree's
 * .git file), as a real path; a record that can't be read, or whose folder is gone, is left out.
 */
const worktreeFolders = (/** @type {string} */ common) => {
  const records = resolve(common, "worktrees");
  let names;
  try {
    names = readdirSync(records);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const admin = resolve(records, name);
    const pointer = readText(resolve(admin, "gitdir"))?.trim();
    if (pointer === undefined || pointer === "") {
      return [];
    }
    const folder = real(dirname(isAbsolute(pointer) ? pointer : resolve(admin, pointer)));
    return folder === undefined ? [] : [folder];
  });
};

/**
 * Exclude globs for vitest, one `<folder>/**` per linked git worktree strictly under root (the project's git
 * toplevel), relative to root and sorted: the folders Git.worktrees names. Each worktree is another checkout of the
 * project, so its tests aren't the project's. None when root has no .git.
 *
 * @param {string} root the project's root, as a vitest.config.ts gets it from import.meta.dirname
 * @returns {string[]}
 */
export const worktreeExcludes = (root) => {
  const top = real(root);
  const common = top === undefined ? undefined : commonDir(top);
  if (top === undefined || common === undefined) {
    return [];
  }
  return worktreeFolders(common)
    .filter((folder) => folder.startsWith(top.endsWith(sep) ? top : `${top}${sep}`))
    .map((folder) => relative(top, folder).split(sep).join("/"))
    .sort()
    .map((folder) => `${folder.replaceAll(GLOB_SYNTAX, (char) => `\\${char}`)}/**`);
};
