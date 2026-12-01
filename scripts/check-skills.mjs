#!/usr/bin/env node
// Fail-closed structural and invocation-contract checks for skills.
// A skill that would ship broken (bad frontmatter, missing plugin entry,
// docs gap, or user/model-invocation mismatch) exits 1 here before Release.

import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseDocument } from "yaml";
import {
  listDirents,
  pathExists,
  readJson,
  readText,
  statPath,
  walkFiles,
} from "./repo-fs.mjs";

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

function* skillDirs(root, bucket) {
  const bucketRel = join("skills", bucket);
  if (!pathExists(root, bucketRel)) return;
  for (const entry of listDirents(root, bucketRel)) {
    if (!entry.isDirectory()) continue;
    const skillRel = join(bucketRel, entry.name);
    if (pathExists(root, join(skillRel, "SKILL.md"))) {
      yield { name: entry.name, skillRel };
    }
  }
}

function readFrontmatter(root, fileRel, fail) {
  const where = fileRel;
  const raw = readText(root, fileRel);
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) {
    fail(`${where}: no frontmatter block`);
    return null;
  }
  const doc = parseDocument(match[1], { strict: true, uniqueKeys: true });
  if (doc.errors.length > 0) {
    fail(`${where}: YAML frontmatter parse error`);
    return null;
  }
  return { where, data: doc.toJS() ?? {} };
}

function requireTrimmedString(value) {
  return typeof value === "string" && value.trim() !== "";
}

function checkFrontmatterBasics(root, fileRel, fail) {
  const parsed = readFrontmatter(root, fileRel, fail);
  if (!parsed) return null;
  // Explicit property reads avoid object-injection sinks on dynamic keys.
  const name = parsed.data.name;
  const description = parsed.data.description;
  if (!requireTrimmedString(name)) fail(`${parsed.where}: missing \`name\``);
  if (!requireTrimmedString(description)) {
    fail(`${parsed.where}: missing \`description\``);
  }
  return parsed;
}

function loadPluginSkills(root, fail) {
  const plugin = readJson(root, join(".claude-plugin", "plugin.json"));
  const pkg = readJson(root, "package.json");
  if (plugin.version !== pkg.version) {
    // Do not interpolate file-derived version strings into diagnostics (S8689).
    fail(".claude-plugin/plugin.json version does not match package.json");
  }
  if (!Array.isArray(plugin.skills)) {
    fail(".claude-plugin/plugin.json: missing `skills` array");
    return new Set();
  }
  const skills = new Set();
  for (const entry of plugin.skills) {
    if (typeof entry !== "string") {
      fail(".claude-plugin/plugin.json: non-string skills entry");
      continue;
    }
    const withoutDotSlash = entry.startsWith("./") ? entry.slice(2) : entry;
    const normalized = withoutDotSlash.replaceAll("\\", "/");
    if (!pathExists(root, join(normalized, "SKILL.md"))) {
      fail(".claude-plugin/plugin.json: missing skill path entry");
    }
    skills.add(normalized);
  }
  return skills;
}

function checkMarketplace(root, fail) {
  const marketRel = join(".claude-plugin", "marketplace.json");
  if (!pathExists(root, marketRel)) {
    fail(".claude-plugin/marketplace.json: missing");
    return;
  }
  try {
    const market = readJson(root, marketRel);
    if (!Array.isArray(market.plugins) || market.plugins.length === 0) {
      fail(".claude-plugin/marketplace.json: missing plugins list");
    }
  } catch {
    fail(".claude-plugin/marketplace.json: invalid JSON");
  }
}

function checkInvocationContract(root, skillRel, frontmatter, fail) {
  const where = join(skillRel, "SKILL.md");
  const yamlRel = join(skillRel, "agents", "openai.yaml");
  if (!pathExists(root, yamlRel)) {
    fail(`${where}: missing agents/openai.yaml`);
    return;
  }
  const yamlDoc = parseDocument(readText(root, yamlRel), {
    strict: true,
    uniqueKeys: true,
  });
  if (yamlDoc.errors.length > 0) {
    fail(`${yamlRel}: YAML parse error`);
    return;
  }
  const yaml = yamlDoc.toJS() ?? {};
  const displayName = yaml?.interface?.display_name;
  const shortDescription = yaml?.interface?.short_description;
  if (!requireTrimmedString(displayName)) {
    fail(`${yamlRel}: missing interface.display_name`);
  }
  if (!requireTrimmedString(shortDescription)) {
    fail(`${yamlRel}: missing interface.short_description`);
  }

  const userInvokedFrontmatter = frontmatter.data["disable-model-invocation"] === true;
  const allowImplicit = yaml?.policy?.allow_implicit_invocation;
  const userInvokedYaml = allowImplicit === false;
  if (userInvokedFrontmatter !== userInvokedYaml) {
    fail(`${where}: invocation mismatch between frontmatter and openai.yaml`);
  }
}

function checkPromotedDocs(root, bucket, name, fail) {
  const docsRel = join("docs", bucket, `${name}.md`);
  if (!pathExists(root, docsRel)) {
    fail(`${docsRel}: missing docs page for promoted skill`);
    return;
  }
  const body = readText(root, docsRel);
  for (const heading of REQUIRED_DOC_HEADINGS) {
    if (!body.includes(heading)) {
      fail(`${docsRel}: missing required heading \`${heading}\``);
    }
  }
}

function collectEmDashTargets(root, rootName) {
  if (!pathExists(root, rootName)) return [];
  const st = statPath(root, rootName);
  if (st.isFile()) return [rootName];
  if (!st.isDirectory()) return [];
  const files = [];
  for (const file of walkFiles(root, rootName)) {
    if (/\.(md|yml|yaml|mjs|js|sh)$/.test(file)) {
      files.push(relative(root, file));
    }
  }
  return files;
}

function checkEmDashes(root, fail) {
  for (const rootName of EM_DASH_ROOTS) {
    for (const fileRel of collectEmDashTargets(root, rootName)) {
      if (readText(root, fileRel).includes(EM_DASH)) {
        fail(
          `${fileRel}: contains an em dash; rewrite with comma, colon, period, parentheses, or a conjunction`,
        );
      }
    }
  }
}

function checkPromotedBucket(root, bucket, pluginSkills, topReadme, promotedPaths, fail) {
  const skillsInBucket = [...skillDirs(root, bucket)];
  const bucketReadmeRel = join("skills", bucket, "README.md");
  const bucketReadme = pathExists(root, bucketReadmeRel)
    ? readText(root, bucketReadmeRel)
    : "";
  if (skillsInBucket.length > 0 && !bucketReadme) {
    fail(`skills/${bucket}/README.md: missing`);
  }

  for (const { name, skillRel } of skillsInBucket) {
    const skillPath = `skills/${bucket}/${name}`;
    promotedPaths.add(skillPath);
    const parsed = checkFrontmatterBasics(root, join(skillRel, "SKILL.md"), fail);
    if (!parsed) continue;
    if (parsed.data.name !== name) {
      fail(`${parsed.where}: frontmatter name must match directory name`);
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
    checkInvocationContract(root, skillRel, parsed, fail);
    checkPromotedDocs(root, bucket, name, fail);
  }
}

function checkNonPromotedBucket(root, bucket, pluginSkills, topReadme, fail) {
  for (const { name, skillRel } of skillDirs(root, bucket)) {
    const skillPath = `skills/${bucket}/${name}`;
    if (pluginSkills.has(skillPath)) {
      fail(`${skillPath}: non-promoted skill must not appear in .claude-plugin/plugin.json`);
    }
    if (topReadme.includes(`./${skillPath}/SKILL.md`)) {
      fail(`${skillPath}: non-promoted skill must not appear in README.md`);
    }
    const docsRel = join("docs", bucket, `${name}.md`);
    if (pathExists(root, docsRel)) {
      fail(`${docsRel}: non-promoted skill must not have a docs page`);
    }
    const parsed = checkFrontmatterBasics(root, join(skillRel, "SKILL.md"), fail);
    if (!pathExists(root, join(skillRel, "agents", "openai.yaml"))) {
      fail(`${skillPath}/SKILL.md: missing agents/openai.yaml`);
    } else if (parsed) {
      checkInvocationContract(root, skillRel, parsed, fail);
    }
  }
}

function checkPluginMembership(pluginSkills, promotedPaths, fail) {
  for (const entry of pluginSkills) {
    const parts = entry.split("/");
    if (parts[0] !== "skills" || !PROMOTED_BUCKETS.includes(parts[1])) {
      fail(".claude-plugin/plugin.json: skill entry is outside promoted buckets");
    }
    if (!promotedPaths.has(entry)) {
      fail(".claude-plugin/plugin.json: skill entry does not match a promoted SKILL.md");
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
  checkMarketplace(root, fail);

  const topReadme = pathExists(root, "README.md") ? readText(root, "README.md") : "";
  if (!topReadme) fail("README.md: missing");

  const promotedPaths = new Set();
  for (const bucket of PROMOTED_BUCKETS) {
    checkPromotedBucket(root, bucket, pluginSkills, topReadme, promotedPaths, fail);
  }
  for (const bucket of NON_PROMOTED_BUCKETS) {
    checkNonPromotedBucket(root, bucket, pluginSkills, topReadme, fail);
  }
  checkPluginMembership(pluginSkills, promotedPaths, fail);
  checkEmDashes(root, fail);
  return failures;
}

/**
 * Emit validator diagnostics without console.error sinks that Sonar taints from
 * filesystem reads (jssecurity:S8689). Rebuild as printable ASCII only.
 * @param {string[]} failures
 */
function writeFailureDiagnostics(failures) {
  const lines = [`Skill validation failed with ${failures.length} error(s).`];
  for (const failure of failures) {
    let ascii = "";
    const text = String(failure);
    let i = 0;
    while (i < text.length) {
      const code = text.codePointAt(i);
      ascii += code >= 32 && code <= 126 ? String.fromCodePoint(code) : "?";
      i += code > 0xffff ? 2 : 1;
    }
    lines.push(`- ${ascii}`);
  }
  process.stderr.write(`${lines.join("\n")}\n`);
}

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const failures = checkSkills(root);
  if (failures.length > 0) {
    writeFailureDiagnostics(failures);
    process.exit(1);
  }
  process.stdout.write("All skill structural and invocation checks passed.\n");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
