#!/usr/bin/env node
// Behavioral fixtures for check-skills: prove bad skills fail closed.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSkills } from "./check-skills.mjs";
import { writeText } from "./repo-fs.mjs";

const PLUGIN = {
  name: "fixture",
  version: "1.0.0",
  skills: ["./skills/engineering/good-skill"],
};
const MARKET = { name: "fixture", plugins: [{ name: "fixture", source: "./" }] };
const SKILL_MD = `---
name: good-skill
description: A fixture skill for validation tests.
disable-model-invocation: true
---

# Good skill
`;
const OPENAI_YAML = `interface:
  display_name: "Good Skill"
  short_description: "Fixture"
policy:
  allow_implicit_invocation: false
`;
const DOCS_MD = `## What it does

Fixture.

## When to reach for it

Tests.

## Where it fits

Router.
`;

function json(value) {
  return JSON.stringify(value, null, 2) + "\n";
}

function scaffoldValidRoot() {
  const root = mkdtempSync(join(tmpdir(), "skills-check-"));
  writeText(root, "package.json", json({ name: "fixture", version: "1.0.0" }));
  writeText(root, ".claude-plugin/plugin.json", json(PLUGIN));
  writeText(root, ".claude-plugin/marketplace.json", json(MARKET));
  writeText(root, "README.md", "- **[good-skill](./skills/engineering/good-skill/SKILL.md)**: ok\n");
  writeText(root, "skills/engineering/README.md", "- **[good-skill](./good-skill/SKILL.md)**: ok\n");
  writeText(root, "skills/engineering/good-skill/SKILL.md", SKILL_MD);
  writeText(root, "skills/engineering/good-skill/agents/openai.yaml", OPENAI_YAML);
  writeText(root, "docs/engineering/good-skill.md", DOCS_MD);
  return root;
}

function withFixture(mutate) {
  const root = scaffoldValidRoot();
  try {
    if (mutate) mutate(root);
    return checkSkills(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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
  assert.deepEqual(withFixture(), []);
});

test("invocation mismatch fails closed", () => {
  const failures = withFixture((root) => {
    writeText(
      root,
      "skills/engineering/good-skill/agents/openai.yaml",
      `interface:
  display_name: "Good Skill"
  short_description: "Fixture"
`,
    );
  });
  assert.ok(failures.some((f) => f.includes("invocation mismatch")));
});

test("missing docs heading fails closed", () => {
  const failures = withFixture((root) => {
    writeText(
      root,
      "docs/engineering/good-skill.md",
      `## What it does

Fixture.
`,
    );
  });
  assert.ok(failures.some((f) => f.includes("When to reach for it")));
});

test("promoted skill absent from plugin fails closed", () => {
  const failures = withFixture((root) => {
    writeText(root, ".claude-plugin/plugin.json", json({ name: "fixture", version: "1.0.0", skills: [] }));
  });
  assert.ok(failures.some((f) => f.includes("missing from .claude-plugin/plugin.json")));
});

test("em dash in SKILL.md fails closed", () => {
  const failures = withFixture((root) => {
    writeText(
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
  });
  assert.ok(failures.some((f) => f.includes("em dash")));
});

function writeNonPromotedSkill(root) {
  writeText(
    root,
    "skills/in-progress/draft-skill/SKILL.md",
    `---
name: draft-skill
description: Non-promoted fixture skill.
disable-model-invocation: true
---

# Draft
`,
  );
  writeText(
    root,
    "skills/in-progress/draft-skill/agents/openai.yaml",
    OPENAI_YAML.replace("Good Skill", "Draft Skill"),
  );
}

test("non-promoted docs page fails closed", () => {
  const failures = withFixture((root) => {
    writeNonPromotedSkill(root);
    writeText(root, "docs/in-progress/draft-skill.md", "## stub\n");
  });
  assert.ok(failures.some((f) => f.includes("must not have a docs page")));
});

test("non-promoted README link fails closed", () => {
  const failures = withFixture((root) => {
    writeNonPromotedSkill(root);
    writeText(
      root,
      "README.md",
      "- **[good-skill](./skills/engineering/good-skill/SKILL.md)**: ok\n- **[draft](./skills/in-progress/draft-skill/SKILL.md)**: bad\n",
    );
  });
  assert.ok(failures.some((f) => f.includes("must not appear in README.md")));
});

if (!process.exitCode) {
  console.log("All check-skills fixture tests passed.");
}
