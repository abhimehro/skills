#!/usr/bin/env node
// Fail-closed structural and invocation-contract checks for skills.
// A skill that would ship broken (bad frontmatter, missing plugin entry,
// docs gap, or user/model-invocation mismatch) exits 1 here before Release.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseDocument } from "yaml";

const PROMOTED_BUCKETS = ["engineering", "productivity"];
const NON_PROMOTED_BUCKETS = ["misc", "in-progress", "deprecated"];
const REQUIRED_DOC_HEADINGS = [
  "## What it does",
  "## When to reach for it",
  "## Where it fits",
];
// Historical CHANGELOG entries still contain em dashes; live surfaces must not.
const EM_DASH = "\u2014";
const EM_DASH_ROOTS = [
  "skills",
  "docs",
  "README.md",
  "AGENTS.md",
  "CLAUDE.md",
  "CONTRIBUTING.md",
  "REVIEW.md",
  "SCOPE.md",
  "GLOSSARY.md",
  ".agents",
  ".changeset",
];

function* walkFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      yield* walkFiles(path);
    } else {
      yield path;
    }
  }
}

function* skillDirs(root, bucket) {
  const bucketDir = join(root, "skills", bucket);
  if (!existsSync(bucketDir)) return;
  for (const entry of readdirSync(bucketDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skillDir = join(bucketDir, entry.name);
    if (existsSync(join(skillDir, "SKILL.md"))) {
      yield { name: entry.name, skillDir };
    }
  }
}

function readFrontmatter(root, file, fail) {
  const where = relative(root, file);
  const raw = readFileSync(file, "utf8");
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) {
    fail(`${where}: no frontmatter block`);
    return null;
  }
  const doc = parseDocument(match[1], { strict: true, uniqueKeys: true });
  if (doc.errors.length > 0) {
    fail(`${where}: ${doc.errors[0].message.split("\n")[0]}`);
    return null;
  }
  return { where, data: doc.toJS() ?? {} };
}

function checkFrontmatterBasics(root, file, fail) {
  const parsed = readFrontmatter(root, file, fail);
  if (!parsed) return null;
  for (const key of ["name", "description"]) {
    if (typeof parsed.data[key] !== "string" || parsed.data[key].trim() === "") {
      fail(`${parsed.where}: missing \`${key}\``);
    }
  }
  return parsed;
}

function loadPluginSkills(root, fail) {
  const plugin = JSON.parse(readFileSync(join(root, ".claude-plugin", "plugin.json"), "utf8"));
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  if (plugin.version !== pkg.version) {
    fail(
      `.claude-plugin/plugin.json version is ${plugin.version}, package.json is ${pkg.version}`,
    );
  }
  if (!Array.isArray(plugin.skills)) {
    fail(".claude-plugin/plugin.json: missing `skills` array");
    return new Set();
  }
  const skills = new Set();
  for (const entry of plugin.skills) {
    if (typeof entry !== "string") {
      fail(`.claude-plugin/plugin.json: non-string skills entry ${JSON.stringify(entry)}`);
      continue;
    }
    const normalized = entry.replace(/^\.\//, "").replace(/\\/g, "/");
    if (!existsSync(join(root, normalized, "SKILL.md"))) {
      fail(`.claude-plugin/plugin.json: missing skill path ${entry}`);
    }
    skills.add(normalized);
  }
  return skills;
}

function checkInvocationContract(root, skillDir, frontmatter, fail) {
  const where = relative(root, join(skillDir, "SKILL.md"));
  const yamlPath = join(skillDir, "agents", "openai.yaml");
  if (!existsSync(yamlPath)) {
    fail(`${where}: missing agents/openai.yaml`);
    return;
  }
  const yamlDoc = parseDocument(readFileSync(yamlPath, "utf8"), {
    strict: true,
    uniqueKeys: true,
  });
  if (yamlDoc.errors.length > 0) {
    fail(`${relative(root, yamlPath)}: ${yamlDoc.errors[0].message.split("\n")[0]}`);
    return;
  }
  const yaml = yamlDoc.toJS() ?? {};
  if (typeof yaml?.interface?.display_name !== "string" || yaml.interface.display_name.trim() === "") {
    fail(`${relative(root, yamlPath)}: missing interface.display_name`);
  }
  if (
    typeof yaml?.interface?.short_description !== "string" ||
    yaml.interface.short_description.trim() === ""
  ) {
    fail(`${relative(root, yamlPath)}: missing interface.short_description`);
  }

  const userInvokedFrontmatter = frontmatter.data["disable-model-invocation"] === true;
  const allowImplicit = yaml?.policy?.allow_implicit_invocation;
  const userInvokedYaml = allowImplicit === false;
  if (userInvokedFrontmatter !== userInvokedYaml) {
    fail(
      `${where}: invocation mismatch (frontmatter disable-model-invocation=${userInvokedFrontmatter}, openai.yaml allow_implicit_invocation=${allowImplicit === undefined ? "omitted" : allowImplicit})`,
    );
  }
}

function checkPromotedDocs(root, bucket, name, fail) {
  const docsPath = join(root, "docs", bucket, `${name}.md`);
  const where = relative(root, docsPath);
  if (!existsSync(docsPath)) {
    fail(`${where}: missing docs page for promoted skill`);
    return;
  }
  const body = readFileSync(docsPath, "utf8");
  for (const heading of REQUIRED_DOC_HEADINGS) {
    if (!body.includes(heading)) {
      fail(`${where}: missing required heading \`${heading}\``);
    }
  }
}

function checkEmDashes(root, fail) {
  for (const rootName of EM_DASH_ROOTS) {
    const start = join(root, rootName);
    if (!existsSync(start)) continue;
    const st = statSync(start);
    const files = [];
    if (st.isFile()) files.push(start);
    else if (st.isDirectory()) {
      for (const file of walkFiles(start)) {
        if (/\.(md|yml|yaml|mjs|js|sh)$/.test(file)) files.push(file);
      }
    }
    for (const file of files) {
      if (readFileSync(file, "utf8").includes(EM_DASH)) {
        fail(
          `${relative(root, file)}: contains an em dash; rewrite with comma, colon, period, parentheses, or a conjunction`,
        );
      }
    }
  }
}

/**
 * @param {string} root Absolute path to the skills repo root.
 * @returns {string[]} Failure messages (empty when valid).
 */
export function checkSkills(root) {
  const failures = [];
  const fail = (message) => failures.push(message);

  const pluginSkills = loadPluginSkills(root, fail);

  const marketPath = join(root, ".claude-plugin", "marketplace.json");
  if (!existsSync(marketPath)) {
    fail(".claude-plugin/marketplace.json: missing");
  } else {
    try {
      const market = JSON.parse(readFileSync(marketPath, "utf8"));
      if (!Array.isArray(market.plugins) || market.plugins.length === 0) {
        fail(".claude-plugin/marketplace.json: missing plugins list");
      }
    } catch (error) {
      fail(`.claude-plugin/marketplace.json: ${error.message}`);
    }
  }

  const topReadme = existsSync(join(root, "README.md"))
    ? readFileSync(join(root, "README.md"), "utf8")
    : "";
  if (!topReadme) fail("README.md: missing");

  const promotedPaths = new Set();
  for (const bucket of PROMOTED_BUCKETS) {
    const skillsInBucket = [...skillDirs(root, bucket)];
    const bucketReadmePath = join(root, "skills", bucket, "README.md");
    const bucketReadme = existsSync(bucketReadmePath)
      ? readFileSync(bucketReadmePath, "utf8")
      : "";
    if (skillsInBucket.length > 0 && !bucketReadme) {
      fail(`skills/${bucket}/README.md: missing`);
    }

    for (const { name, skillDir } of skillsInBucket) {
      const skillPath = `skills/${bucket}/${name}`;
      promotedPaths.add(skillPath);
      const parsed = checkFrontmatterBasics(root, join(skillDir, "SKILL.md"), fail);
      if (!parsed) continue;
      if (parsed.data.name !== name) {
        fail(
          `${parsed.where}: frontmatter name \`${parsed.data.name}\` must match directory \`${name}\``,
        );
      }
      if (!pluginSkills.has(skillPath)) {
        fail(`${skillPath}: promoted skill missing from .claude-plugin/plugin.json`);
      }
      if (!topReadme.includes(`./${skillPath}/SKILL.md`)) {
        fail(`${skillPath}: missing top-level README.md link to ./${skillPath}/SKILL.md`);
      }
      if (!bucketReadme.includes(`./${name}/SKILL.md`)) {
        fail(`${skillPath}: missing skills/${bucket}/README.md link`);
      }
      checkInvocationContract(root, skillDir, parsed, fail);
      checkPromotedDocs(root, bucket, name, fail);
    }
  }

  for (const bucket of NON_PROMOTED_BUCKETS) {
    for (const { name, skillDir } of skillDirs(root, bucket)) {
      const skillPath = `skills/${bucket}/${name}`;
      if (pluginSkills.has(skillPath)) {
        fail(`${skillPath}: non-promoted skill must not appear in .claude-plugin/plugin.json`);
      }
      const parsed = checkFrontmatterBasics(root, join(skillDir, "SKILL.md"), fail);
      if (!existsSync(join(skillDir, "agents", "openai.yaml"))) {
        fail(`${skillPath}/SKILL.md: missing agents/openai.yaml`);
      } else if (parsed) {
        checkInvocationContract(root, skillDir, parsed, fail);
      }
    }
  }

  for (const entry of pluginSkills) {
    const parts = entry.split("/");
    if (parts[0] !== "skills" || !PROMOTED_BUCKETS.includes(parts[1])) {
      fail(`.claude-plugin/plugin.json: ${entry} is outside promoted buckets`);
    }
    if (!promotedPaths.has(entry)) {
      fail(`.claude-plugin/plugin.json: ${entry} does not match a promoted SKILL.md`);
    }
  }

  checkEmDashes(root, fail);
  return failures;
}

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const failures = checkSkills(root);
  if (failures.length > 0) {
    console.error(failures.join("\n"));
    console.error(`\n${failures.length} skill validation error(s).`);
    process.exit(1);
  }
  console.log("All skill structural and invocation checks passed.");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
