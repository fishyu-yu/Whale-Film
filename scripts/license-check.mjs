#!/usr/bin/env node
// License gate for runtime dependencies.
// Source of truth: package-lock.json. Every package that is not flagged
// dev / devOptional / peer is a runtime dependency (installed by
// `npm ci --omit=dev` and bundled or shipped by `next build`). npm records
// each package's declared licence in the lockfile.
// Each licence must be allow-listed or a reviewed exception documented in
// docs/LICENSE_COMPLIANCE.md. Use --list to print every package.
import { readFileSync } from "node:fs";

const ALLOWED = new Set([
  "MIT",
  "ISC",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "0BSD",
  "BlueOak-1.0.0",
  "Unlicense",
  "CC0-1.0",
  "Python-2.0",
]);

// Reviewed exceptions: package name (prefix match for platform variants) -> reason.
const REVIEWED = [
  [
    "@img/sharp-libvips-",
    "LGPL-3.0-or-later libvips binary, unmodified, loaded by sharp (optional Next.js image dependency)",
  ],
  ["@img/sharp-win32-", "Apache-2.0 sharp + bundled LGPL-3.0-or-later libvips, see above"],
  ["@img/sharp-wasm32", "Apache-2.0 sharp + bundled LGPL-3.0-or-later libvips, see above"],
  ["caniuse-lite", "CC-BY-4.0 browser support data used by Next.js; attributed in THIRD_PARTY_NOTICES"],
];

const reviewedReason = (name) => REVIEWED.find(([prefix]) => name === prefix || name.startsWith(prefix))?.[1];

// SPDX expression check: OR needs one allowed side, AND needs all sides.
function allowed(expr) {
  const clean = expr.replace(/[()]/g, "").trim();
  if (/ OR /i.test(clean)) return clean.split(/ OR /i).some((p) => allowed(p));
  if (/ AND /i.test(clean)) return clean.split(/ AND /i).every((p) => allowed(p));
  return ALLOWED.has(clean);
}

const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const rows = [];
for (const [path, entry] of Object.entries(lock.packages ?? {})) {
  if (!path || entry.link || entry.dev || entry.devOptional || entry.peer) continue;
  const name = entry.name ?? path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
  rows.push({ name, version: entry.version, license: entry.license ?? "UNKNOWN", optional: !!entry.optional });
}

const problems = rows.filter((r) => !allowed(r.license) && !reviewedReason(r.name));
const reviewed = rows.filter((r) => !allowed(r.license) && reviewedReason(r.name));
const summary = rows.reduce((acc, r) => ((acc[r.license] = (acc[r.license] ?? 0) + 1), acc), {});

console.log(`Checked ${rows.length} runtime packages (package-lock.json, excluding dev/peer).`);
for (const [l, n] of Object.entries(summary).sort((a, b) => b[1] - a[1])) console.log(`  ${l}: ${n}`);
if (process.argv.includes("--list")) for (const r of rows) console.log(`${r.name}@${r.version}\t${r.license}`);
if (reviewed.length) {
  console.log("Reviewed exceptions:");
  for (const r of reviewed)
    console.log(`  ${r.name}@${r.version} (${r.license}${r.optional ? ", optional" : ""}) - ${reviewedReason(r.name)}`);
}
if (problems.length) {
  console.error("\nLicences that need review:");
  for (const r of problems) console.error(`  ${r.name}@${r.version}: ${r.license}`);
  process.exit(1);
}
console.log("License check passed.");
