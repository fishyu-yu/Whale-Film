#!/usr/bin/env node
// Checks relative links and heading anchors in the repository's Markdown files.
// No dependencies. Exits 1 when a link target or anchor does not exist.
//   node scripts/check-docs.mjs
// External (http/https/mailto) links are not fetched. Links inside fenced code
// blocks and inline code are ignored. Generated/vendored files are skipped.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const ROOT = process.cwd();
const SKIP_DIRS = new Set(["node_modules", ".git", ".next", ".claude", "src", "test-results", "playwright-report"]);
const SKIP_FILES = new Set(["THIRD_PARTY_NOTICES.md", join("docs", "THIRD_PARTY_LICENSES.md")]);
// frontend/prototype is a vendored snapshot of the original static site.
// docs/test-reports are historical records that link to scratch files outside the repository.
const SKIP_PREFIXES = [join("frontend", "prototype") + sep, join("docs", "test-reports") + sep];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = relative(ROOT, full);
    if (statSync(full).isDirectory()) {
      if (SKIP_DIRS.has(name) || SKIP_PREFIXES.some((p) => (rel + sep).startsWith(p))) continue;
      walk(full, out);
    } else if (name.endsWith(".md") && !SKIP_FILES.has(rel)) {
      out.push(full);
    }
  }
  return out;
}

// GitHub-style heading slug: lower-case, drop punctuation, spaces to hyphens.
function slug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/`/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

function stripCode(text) {
  return text.replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, "").replace(/`[^`\n]*`/g, "");
}

const anchorCache = new Map();
function anchorsOf(file) {
  if (anchorCache.has(file)) return anchorCache.get(file);
  const set = new Set();
  const counts = new Map();
  for (const line of stripCode(readFileSync(file, "utf8")).split("\n")) {
    const m = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const base = slug(m[1].replace(/\[([^\]]*)\]\([^)]*\)/g, "$1"));
    const n = counts.get(base) ?? 0;
    counts.set(base, n + 1);
    set.add(n === 0 ? base : `${base}-${n}`);
  }
  anchorCache.set(file, set);
  return set;
}

const errors = [];
const files = walk(ROOT);
for (const file of files) {
  const text = stripCode(readFileSync(file, "utf8"));
  const re = /(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<([^>\s]+)>/g;
  for (const m of text.matchAll(re)) {
    const target = m[1] ?? "";
    if (!target || /^(https?:|mailto:|tel:|#?$)/.test(target)) {
      if (!target.startsWith("#")) continue;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    const [pathPart, rawAnchor] = target.split("#");
    const anchor = rawAnchor ? decodeURIComponent(rawAnchor) : "";
    const dest = pathPart ? resolve(dirname(file), decodeURIComponent(pathPart)) : file;
    const rel = relative(ROOT, file);
    if (!existsSync(dest)) {
      errors.push(`${rel}: missing target ${target}`);
      continue;
    }
    if (anchor && dest.endsWith(".md") && statSync(dest).isFile() && !anchorsOf(dest).has(anchor.toLowerCase())) {
      errors.push(`${rel}: missing anchor ${target}`);
    }
  }
}

if (errors.length) {
  console.error(errors.join("\n"));
  console.error(`\n${errors.length} broken link(s) in ${files.length} Markdown files.`);
  process.exit(1);
}
console.log(`OK: checked ${files.length} Markdown files.`);
