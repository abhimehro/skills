#!/usr/bin/env node
// Behavioral fixtures for check-skills: prove bad skills fail closed.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSkills } from "./check-skills.mjs";

function write(root, rel, contents) {
  const path = join(root, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, contents);
}

function scaffoldValidRoot() {
  const root = mkdtempSync(join(tmpdir(), "skills-check-"));
  write(
    root,
    "package.json",
    JSON.stringify({ name: "fixture", version: "1.0.0" }, null, 2) + "\n",
  );
  write(
    root,
    ".claude-plugin/plugin.json",
    JSON.stringify(
      {
        name: "fixture",
        version: "1.0.0",
        skills: ["./skills/engineering/good-skill"],
      },
      null,
      2,
    ) + "\n",
  );
  write(
    root,
    ".claude-plugin/marketplace.json",
    JSON.stringify({ name: "fixture", plugins: [{ name: "fixture", source: "./" }] }, null, 2) +
      "\n",
  );
  write(
    root,
    "README.md",
    "- **[good-skill](./skills/engineering/good-skill/SKILL.md)**: ok\n",
  );
  write(
    root,
    "skills/engineering/README.md",
    "- **[good-skill](./good-skill/SKILL.md)**: ok\n",
  );
  write(
    root,
    "skills/engineering/good-skill/SKILL.md",
    `---
name: good-skill
description: A fixture skill for validation tests.
disable-model-invocation: true
---

# Good skill
`,
  );
  write(
    root,
    "skills/engineering/good-skill/agents/openai.yaml",
    `interface:
  display_name: "Good Skill"
  short_description: "Fixture"
policy:
  allow_implicit_invocation: false
`,
  );
  write(
    root,
    "docs/engineering/good-skill.md",
    `## What it does

Fixture.

## When to reach for it

Tests.

## Where it fits

Router.
`,
  );
  return root;
}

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

test("valid fixture passes", () => {
  const root = scaffoldValidRoot();
  try {
    assert.deepEqual(checkSkills(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("invocation mismatch fails closed", () => {
  const root = scaffoldValidRoot();
  try {
    write(
      root,
      "skills/engineering/good-skill/agents/openai.yaml",
      `interface:
  display_name: "Good Skill"
  short_description: "Fixture"
`,
    );
    const failures = checkSkills(root);
    assert.ok(failures.some((f) => f.includes("invocation mismatch")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("missing docs heading fails closed", () => {
  const root = scaffoldValidRoot();
  try {
    write(
      root,
      "docs/engineering/good-skill.md",
      `## What it does

Fixture.
`,
    );
    const failures = checkSkills(root);
    assert.ok(failures.some((f) => f.includes("When to reach for it")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("promoted skill absent from plugin fails closed", () => {
  const root = scaffoldValidRoot();
  try {
    write(
      root,
      ".claude-plugin/plugin.json",
      JSON.stringify({ name: "fixture", version: "1.0.0", skills: [] }, null, 2) + "\n",
    );
    const failures = checkSkills(root);
    assert.ok(failures.some((f) => f.includes("missing from .claude-plugin/plugin.json")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("em dash in SKILL.md fails closed", () => {
  const root = scaffoldValidRoot();
  try {
    write(
      root,
      "skills/engineering/good-skill/SKILL.md",
      `---
name: good-skill
description: A fixture skill for validation tests.
disable-model-invocation: true
---

# Good \u2014 skill
`,
    );
    const failures = checkSkills(root);
    assert.ok(failures.some((f) => f.includes("em dash")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

if (!process.exitCode) {
  console.log("All check-skills fixture tests passed.");
}
