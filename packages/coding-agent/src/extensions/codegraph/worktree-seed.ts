import crypto from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

export const CODEGRAPH_DIR_NAME = ".codegraph";
export const CODEGRAPH_DB_FILE = "codegraph.db";
export const CODEGRAPH_DB_RELATIVE_PATH = path.join(CODEGRAPH_DIR_NAME, CODEGRAPH_DB_FILE);

const BUSY_TIMEOUT_MS = 5_000;

/**
 * If `cwd` is the root of a linked git worktree (its `.git` entry is a file
 * containing `gitdir: ...` whose `commondir` resolves to the main repository's
 * `.git` directory), returns the main checkout's root directory.
 *
 * Returns `null` for the main checkout itself, subdirectories, bare repos
 * without a `.git` sibling checkout, or non-git directories.
 */
export function resolveMainWorktreeRoot(cwd: string): string | null {
  const dotGitPath = path.join(cwd, ".git");
  let stat;
  try {
    stat = statSync(dotGitPath);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;

  let dotGitContent: string;
  try {
    dotGitContent = readFileSync(dotGitPath, "utf8");
  } catch {
    return null;
  }

  const match = dotGitContent.match(/^\s*gitdir:\s*(.+?)\s*$/m);
  if (!match) return null;

  const gitDir = path.resolve(cwd, match[1]);
  const commonDirFile = path.join(gitDir, "commondir");
  if (!existsSync(commonDirFile)) return null;

  let commonDirRaw: string;
  try {
    commonDirRaw = readFileSync(commonDirFile, "utf8").trim();
  } catch {
    return null;
  }
  if (!commonDirRaw) return null;

  const commonGitDir = path.resolve(gitDir, commonDirRaw);
  if (path.basename(commonGitDir) !== ".git") return null;

  const mainRoot = path.dirname(commonGitDir);
  if (path.resolve(mainRoot) === path.resolve(cwd)) return null;

  return mainRoot;
}

/**
 * Seeds a linked git worktree's `.codegraph/codegraph.db` from the main
 * checkout's index using a consistent SQLite snapshot (`VACUUM INTO`).
 *
 * Why `VACUUM INTO` instead of copying files:
 * - Captures uncheckpointed WAL commits safely while the main daemon is active.
 * - Never copies `daemon.pid`, `daemon.sock`, `writer.pid`, or lock files.
 * - Writes to a unique temp file and renames atomically into place.
 *
 * Returns `true` if the worktree now has a `codegraph.db` (already present or
 * newly seeded), `false` otherwise. Fails open on errors so sessions still
 * start cleanly without CodeGraph.
 */
export async function seedWorktreeCodegraphIndex(cwd: string): Promise<boolean> {
  const targetDbPath = path.join(cwd, CODEGRAPH_DB_RELATIVE_PATH);
  if (existsSync(targetDbPath)) return true;

  const mainRoot = resolveMainWorktreeRoot(cwd);
  if (!mainRoot) return false;

  const sourceDbPath = path.join(mainRoot, CODEGRAPH_DB_RELATIVE_PATH);
  if (!existsSync(sourceDbPath)) return false;

  const targetDir = path.join(cwd, CODEGRAPH_DIR_NAME);
  const tmpDbPath = path.join(
    targetDir,
    `${CODEGRAPH_DB_FILE}.seed-${process.pid}-${crypto.randomUUID()}.tmp`,
  );

  try {
    mkdirSync(targetDir, { recursive: true });

    // Keep `.codegraph/` invisible to `git status` if the repo doesn't already
    // track a `.codegraph/.gitignore` file.
    const targetGitignore = path.join(targetDir, ".gitignore");
    if (!existsSync(targetGitignore)) {
      writeFileSync(targetGitignore, "*\n", "utf8");
    }

    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(sourceDbPath, { readOnly: true });
    try {
      db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
      const escapedTmp = tmpDbPath.replaceAll("'", "''");
      db.exec(`VACUUM INTO '${escapedTmp}'`);
    } finally {
      db.close();
    }

    // If a concurrent subagent finished seeding this same worktree first, keep
    // its DB and discard our temp file.
    if (existsSync(targetDbPath)) {
      rmSync(tmpDbPath, { force: true });
      return true;
    }

    // Remove any stale WAL/SHM files before swapping in the clean snapshot.
    rmSync(`${targetDbPath}-wal`, { force: true });
    rmSync(`${targetDbPath}-shm`, { force: true });
    renameSync(tmpDbPath, targetDbPath);
    return true;
  } catch (err) {
    rmSync(tmpDbPath, { force: true });
    console.warn("[codegraph] failed to seed worktree index; disabling for session", err);
    return false;
  }
}
