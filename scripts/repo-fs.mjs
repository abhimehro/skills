// SECURITY: Path-bounded filesystem helpers for local validators.
// Callers pass a trusted repository root; every IO target is resolved and
// rejected if it escapes that root (path-traversal fail-closed).
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * Resolve target under root, or throw if it would escape.
 * @param {string} root
 * @param {string} target Absolute path or path relative to root
 */
export function resolveUnder(root, target) {
  const rootAbs = resolve(root);
  const targetAbs = resolve(isAbsolute(target) ? target : join(rootAbs, target));
  const boundary = rootAbs.endsWith(sep) ? rootAbs : `${rootAbs}${sep}`;
  if (targetAbs !== rootAbs && !targetAbs.startsWith(boundary)) {
    throw new Error(`path escapes repository root: ${target}`);
  }
  return targetAbs;
}

function ioPath(root, target) {
  return resolveUnder(root, target);
}

/* eslint-disable security/detect-non-literal-fs-filename -- targets are resolveUnder-bounded */
export function pathExists(root, target) {
  return existsSync(ioPath(root, target));
}

export function readText(root, target) {
  return readFileSync(ioPath(root, target), "utf8");
}

export function readJson(root, target) {
  return JSON.parse(readText(root, target));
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

export function* walkFiles(root, startRel) {
  const start = ioPath(root, startRel);
  for (const entry of readdirSync(start, { withFileTypes: true })) {
    const abs = join(start, entry.name);
    resolveUnder(root, abs);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      yield* walkFiles(root, relative(root, abs));
    } else {
      yield abs;
    }
  }
}
/* eslint-enable security/detect-non-literal-fs-filename */
