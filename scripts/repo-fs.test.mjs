#!/usr/bin/env node
// Security fixtures for path-bounded repo-fs helpers.
/* eslint-disable security/detect-non-literal-fs-filename -- temp fixture roots only */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  pathExists,
  readJson,
  readText,
  resolveUnder,
  walkFiles,
  writeText,
} from "./repo-fs.mjs";

function test(name, fn) {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    console.error(`not ok - ${name}`);
    console.error(error);
    process.exitCode = 1;
  }
}

test("lexical escape is rejected", () => {
  const root = mkdtempSync(join(tmpdir(), "repo-fs-"));
  try {
    assert.throws(() => resolveUnder(root, "../escape"), /escapes repository root/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("symlink pointing outside root is rejected on resolve/read", () => {
  const root = mkdtempSync(join(tmpdir(), "repo-fs-"));
  const outside = mkdtempSync(join(tmpdir(), "repo-fs-out-"));
  try {
    const secret = join(outside, "secret.txt");
    writeFileSync(secret, "leak");
    symlinkSync(secret, join(root, "link.txt"));
    assert.throws(() => resolveUnder(root, "link.txt"), /escapes repository root/);
    assert.throws(() => readText(root, "link.txt"), /escapes repository root/);
    assert.equal(pathExists(root, "link.txt"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("walkFiles skips symlinks instead of following them", () => {
  const root = mkdtempSync(join(tmpdir(), "repo-fs-"));
  const outside = mkdtempSync(join(tmpdir(), "repo-fs-out-"));
  try {
    writeText(root, "docs/ok.md", "safe");
    const evil = join(outside, "evil.md");
    writeFileSync(evil, "\u2014");
    symlinkSync(evil, join(root, "docs", "evil.md"));
    const files = [...walkFiles(root, "docs")].map((p) => p.split("/").pop());
    assert.deepEqual(files, ["ok.md"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("readJson names the bad file", () => {
  const root = mkdtempSync(join(tmpdir(), "repo-fs-"));
  try {
    writeText(root, "bad.json", "{not-json");
    assert.throws(() => readJson(root, "bad.json"), /invalid JSON at bad\.json/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

if (!process.exitCode) {
  console.log("All repo-fs security fixtures passed.");
}
