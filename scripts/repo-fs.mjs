// SECURITY: Path-bounded filesystem helpers for local validators.
// Callers pass a trusted repository root; every IO target is realpath-checked
// and rejected if it escapes that root (symlink-aware, fail-closed).
//
// Non-literal fs paths are intentional: every call goes through resolveUnder.
/* eslint-disable security/detect-non-literal-fs-filename -- resolveUnder-bounded */
/* eslint-disable security/detect-object-injection -- index walks local arrays only */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

function realpathRoot(root) {
  const rootAbs = resolve(root);
  try {
    return realpathSync(rootAbs);
  } catch (error) {
    throw new Error(`repository root not readable: ${rootAbs}`);
  }
}

/**
 * Realpath an existing path, or realpath the nearest existing ancestor and
 * re-join the missing trailing segments (for create paths).
 * @param {string} abs
 */
function realpathExistingOrJoin(abs) {
  const missing = [];
  let cursor = abs;
  for (;;) {
    try {
      let out = realpathSync(cursor);
      // Apply missing segments deepest-last without dynamic object indexing.
      const parts = missing.slice();
      while (parts.length > 0) {
        out = join(out, parts.pop());
      }
      return out;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const parent = dirname(cursor);
      if (parent === cursor) throw error;
      missing.push(basename(cursor));
      cursor = parent;
    }
  }
}

function assertRealUnderRoot(rootReal, candidateReal, label) {
  const boundary = rootReal.endsWith(sep) ? rootReal : `${rootReal}${sep}`;
  if (candidateReal !== rootReal && !candidateReal.startsWith(boundary)) {
    throw new Error(`path escapes repository root: ${label}`);
  }
}

/**
 * Resolve target under root using realpath (symlink-aware), or throw if it
 * would escape. Returns a path safe for subsequent IO under root.
 * @param {string} root
 * @param {string} target Absolute path or path relative to root
 */
export function resolveUnder(root, target) {
  const rootReal = realpathRoot(root);
  const targetAbs = resolve(isAbsolute(target) ? target : join(rootReal, target));
  const boundReal = realpathExistingOrJoin(targetAbs);
  assertRealUnderRoot(rootReal, boundReal, target);
  return boundReal;
}

function ioPath(root, target) {
  return resolveUnder(root, target);
}

export function pathExists(root, target) {
  try {
    return existsSync(ioPath(root, target));
  } catch {
    // Escape / unreadable targets are treated as absent for boolean probes.
    return false;
  }
}

export function readText(root, target) {
  return readFileSync(ioPath(root, target), "utf8");
}

export function readJson(root, target) {
  const text = readText(root, target);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`invalid JSON at ${target}`);
  }
}

export function writeText(root, rel, contents) {
  const target = ioPath(root, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, contents);
}

export function listDirents(root, target) {
  return readdirSync(ioPath(root, target), { withFileTypes: true });
}

export function statPath(root, target) {
  return statSync(ioPath(root, target));
}

/**
 * Walk regular files under startRel. Symlinks are skipped (not followed), so
 * a link that points outside the repo cannot pull external content into scans.
 */
export function* walkFiles(root, startRel) {
  const rootReal = realpathRoot(root);
  const start = ioPath(root, startRel);
  for (const entry of readdirSync(start, { withFileTypes: true })) {
    const abs = join(start, entry.name);
    // Fail closed on symlinks: never follow; never yield link paths for IO.
    if (entry.isSymbolicLink()) continue;
    try {
      if (lstatSync(abs).isSymbolicLink()) continue;
    } catch {
      continue;
    }
    resolveUnder(root, abs);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      yield* walkFiles(root, relative(rootReal, abs));
    } else if (entry.isFile()) {
      yield abs;
    }
  }
}
