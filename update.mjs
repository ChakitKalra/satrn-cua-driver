#!/usr/bin/env node
// Mirrors one release of Cua Driver's Rust crates from trycua/cua.
//
//   node update.mjs v0.85.1             update, check, commit and tag (no push)
//   node update.mjs v0.85.1 --dry-run   everything except changing this repo
//   … --skip-build                      leave out the build check (build it some
//                                       other way before using the new version)
//
// The new copy is assembled and checked in a temp folder. This repo is only
// touched once every check has passed. Needs git, Node 22+ and Rust.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const UPSTREAM = "https://github.com/trycua/cua";
const SRC = "libs/cua-driver/rust";
const TAG_PREFIX = "cua-driver-rs-";

// The only crates that may be copied. Adding one is a licensing decision:
// other parts of trycua/cua are FSL or AGPL (cua-perception, cua-som, Spaces).
const CRATES = [
  "cua-cursor-motion",
  "cua-driver-contract",
  "cua-driver-core",
  "cua-driver-sdk",
  "cursor-overlay",
  "platform-linux", // never built by SATRN, but Cargo must be able to read it
  "platform-macos",
  "platform-windows",
];
// What the crates embed or inherit from the workspace around them.
const EXTRAS = ["Skills", "include", "Cargo.toml", "Cargo.lock", "THIRD_PARTY_NOTICES.md"];
// The crates SATRN depends on directly.
const BUILT = ["cua-driver-sdk", "cua-driver-contract", "cursor-overlay"];
// Files allowed to carry another licence, each reviewed by hand.
const LICENCE_EXCEPTIONS = {
  // Skills docs: prose about the optional perception add-on, which isn't copied.
  "Skills/cua-driver/VISUAL.md": "AGPL",
  // Linux-only Wayland protocol description, covered in THIRD_PARTY_NOTICES.md.
  "crates/platform-linux/protocol/keystate.xml": "LGPL-2.1-or-later",
};
// Everything this script owns in the repo; replaced on each update.
const MANAGED = ["crates", ...EXTRAS, "LICENSE", "UPSTREAM"];

const repo = path.dirname(fileURLToPath(import.meta.url));

class Stop extends Error {}
const stop = (message) => { throw new Stop(message); };

function run(cmd, args, { cwd = repo, show = false, env } = {}) {
  const r = spawnSync(cmd, args, {
    cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, ...env }, stdio: show ? "inherit" : "pipe",
  });
  if (r.error) stop(`Couldn't run ${cmd}: ${r.error.message}`);
  if (r.status !== 0) stop(`${cmd} ${args.join(" ")} failed${r.stderr ? `:\n${r.stderr.trim()}` : ""}`);
  return show ? "" : r.stdout.trim();
}
const git = (args, cwd) => run("git", args, { cwd });

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) stop(`Upstream has a symbolic link, which this script doesn't copy: ${p}`);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}

/** Upstream's files at `tag`, without history or the rest of the repo. */
function download(tag, dir) {
  git(["init", "-q", dir]);
  // Exact bytes, whatever this computer's line-ending settings are.
  git(["config", "core.autocrlf", "false"], dir);
  git(["config", "core.eol", "lf"], dir);
  git(["config", "core.longpaths", "true"], dir);
  git(["remote", "add", "origin", UPSTREAM], dir);
  git(["fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", `refs/tags/${tag}`], dir);
  const commit = git(["rev-parse", "FETCH_HEAD^{commit}"], dir);
  const wanted = ["/LICENSE", "/LICENSE.md", ...CRATES.map((c) => `/${SRC}/crates/${c}/`),
    ...EXTRAS.map((e) => `/${SRC}/${e}`)];
  git(["sparse-checkout", "set", "--no-cone", ...wanted], dir);
  git(["checkout", "-q", commit], dir);
  return commit;
}

function assemble(up, out) {
  const src = path.join(up, SRC);
  const need = (p) => fs.existsSync(p) ? p : stop(`Upstream no longer has ${path.relative(up, p)}. Update the lists in update.mjs.`);
  for (const c of CRATES) fs.cpSync(need(path.join(src, "crates", c)), path.join(out, "crates", c), { recursive: true });
  for (const e of EXTRAS) fs.cpSync(need(path.join(src, e)), path.join(out, e), { recursive: true });
  const licence = ["LICENSE", "LICENSE.md"].map((f) => path.join(up, f)).find((f) => fs.existsSync(f));
  if (!licence) stop("Upstream has no LICENSE file at its root.");
  fs.copyFileSync(licence, path.join(out, "LICENSE"));

  // The one edit: the workspace lists only the crates copied here.
  const manifest = path.join(out, "Cargo.toml");
  const text = fs.readFileSync(manifest, "utf8");
  const members = /^members = \[[^\]]*\]/m;
  if (!members.test(text)) stop("Couldn't find the workspace members in upstream's Cargo.toml.");
  fs.writeFileSync(manifest, text.replace(members, `members = [\n${CRATES.map((c) => `    "crates/${c}",\n`).join("")}]`));
}

/** A value from [workspace.package], which the crates inherit. */
function workspaceValue(out, key) {
  const section = fs.readFileSync(path.join(out, "Cargo.toml"), "utf8").split(/^(?=\[)/m).find((s) => s.startsWith("[workspace.package]")) ?? "";
  return new RegExp(`^${key}\\s*=\\s*"([^"]+)"`, "m").exec(section)?.[1];
}

function checkVersion(out, version) {
  const found = workspaceValue(out, "version");
  if (found !== version) stop(`The tag says ${version} but upstream's Cargo.toml says ${found}.`);
}

function checkDependencies(out) {
  for (const c of CRATES) {
    const text = fs.readFileSync(path.join(out, "crates", c, "Cargo.toml"), "utf8");
    for (const [, target] of text.matchAll(/^[^#\n]*\{[^}]*?\bpath\s*=\s*"([^"]+)"/gm)) {
      const rel = path.relative(path.join(out, "crates"), path.resolve(out, "crates", c, target)).replaceAll("\\", "/");
      if (!CRATES.includes(rel)) stop(`${c} now depends on ${target}, which isn't on the approved list. Check its licence, then add it to CRATES.`);
    }
  }
}

function checkLicences(out) {
  const problems = [];
  const isMit = (text) => /^\s*(The )?MIT License/i.test(text) && text.includes("Permission is hereby granted, free of charge");
  if (!isMit(fs.readFileSync(path.join(out, "LICENSE"), "utf8"))) problems.push("LICENSE: not the MIT licence");

  const workspace = workspaceValue(out, "license");
  for (const c of CRATES) {
    const text = fs.readFileSync(path.join(out, "crates", c, "Cargo.toml"), "utf8");
    const own = /^license\s*=\s*"([^"]+)"/m.exec(text)?.[1];
    const licence = own ?? (/^license(\.workspace\s*=\s*true|\s*=\s*\{\s*workspace\s*=\s*true)/m.test(text) ? workspace : undefined);
    if (licence !== "MIT") problems.push(`crates/${c}: licence is ${licence ?? "not stated"}`);
  }
  for (const top of ["crates", "Skills", "include"]) {
    for (const file of walk(path.join(out, top))) {
      const rel = path.relative(out, file).replaceAll("\\", "/");
      const text = fs.readFileSync(file, "latin1");
      if (/^(licen[cs]e|copying)/i.test(path.basename(file)) && !isMit(text)) problems.push(`${rel}: not the MIT licence`);
      // A crate labelled MIT can still ship restricted parts: cua-perception
      // is "MIT" but carries AGPL model files.
      const restricted = /\bAGPL|\bFSL-\d|GNU (?:AFFERO |LESSER )?GENERAL PUBLIC LICENSE|Functional Source License|Business Source License/i.exec(text)?.[0];
      if (restricted && LICENCE_EXCEPTIONS[rel] !== restricted) problems.push(`${rel}: mentions "${restricted}"`);
      for (const [, id] of text.matchAll(/SPDX-License-Identifier:\s*([^\s"*]+(?:\s+(?:OR|AND|WITH)\s+[^\s"*]+)*)/g)) {
        if (id !== "MIT" && LICENCE_EXCEPTIONS[rel] !== id) problems.push(`${rel}: ${id}`);
      }
    }
  }
  if (problems.length) stop(`Licence check failed:\n  ${problems.join("\n  ")}`);
}

/** Every copied file must have the same git hash as upstream's. */
function checkBytes(up, commit, out) {
  const theirs = new Map();
  for (const line of git(["ls-tree", "-r", "-z", commit, "--", ...CRATES.map((c) => `${SRC}/crates/${c}`), ...EXTRAS.map((e) => `${SRC}/${e}`)], up).split("\0")) {
    const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
    if (m) theirs.set(m[2].slice(SRC.length + 1), m[1]);
  }
  theirs.delete("Cargo.toml"); // edited: see assemble()
  const files = [...theirs.keys()];
  const r = spawnSync("git", ["hash-object", "--no-filters", "--stdin-paths"], { cwd: out, input: files.join("\n") + "\n", encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) stop(`Couldn't hash the copied files:\n${r.stderr}`);
  const ours = r.stdout.trim().split("\n");
  const wrong = files.filter((f, i) => ours[i]?.trim() !== theirs.get(f));
  const copied = ["crates", "Skills", "include"].flatMap((d) => [...walk(path.join(out, d))]).map((f) => path.relative(out, f).replaceAll("\\", "/"));
  wrong.push(...copied.filter((f) => !theirs.has(f)));
  if (!files.length || wrong.length) stop(`These files differ from upstream:\n  ${wrong.slice(0, 20).join("\n  ")}`);
  return files.length;
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const skipBuild = args.includes("--skip-build");
  const versions = args.filter((a) => a !== "--dry-run" && a !== "--skip-build");
  if (versions.length !== 1 || !/^v?\d+\.\d+\.\d+$/.test(versions[0])) stop("Usage: node update.mjs v0.85.1 [--dry-run] [--skip-build]");
  const version = versions[0].replace(/^v/, "");
  const tag = `v${version}`;

  if (!dryRun) {
    if (git(["status", "--porcelain"])) stop("This repo has uncommitted changes. Commit or remove them first.");
    if (git(["tag", "--list", tag])) stop(`${tag} is already mirrored.`);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "satrn-cua-"));
  try {
    const up = path.join(tmp, "upstream");
    const out = path.join(tmp, "mirror");
    fs.mkdirSync(out);
    console.log(`Downloading ${TAG_PREFIX}${tag}…`);
    const commit = download(`${TAG_PREFIX}${tag}`, up);
    assemble(up, out);
    checkVersion(out, version);
    checkDependencies(out);
    checkLicences(out);
    console.log(`Checked: ${checkBytes(up, commit, out)} files match upstream, licences OK.`);

    // Reads every manifest, and drops the crates that weren't copied from Cargo.lock.
    run("cargo", ["metadata", "--format-version", "1"], { cwd: out });
    if (skipBuild) {
      console.log("BUILD CHECK SKIPPED: build this version before using it in SATRN.");
    } else {
      console.log(`Checking that it builds on ${process.platform}…`);
      run("cargo", ["check", "--locked", ...BUILT.flatMap((c) => ["-p", c])], { cwd: out, show: true, env: { CARGO_TARGET_DIR: path.join(repo, "target") } });
    }

    fs.writeFileSync(path.join(out, "UPSTREAM"), `repository: ${UPSTREAM}\npath: ${SRC}\ntag: ${TAG_PREFIX}${tag}\ncommit: ${commit}\n`);
    if (dryRun) return console.log(`\nDry run: ${tag} passes. Nothing here was changed.`);

    for (const m of MANAGED) {
      fs.rmSync(path.join(repo, m), { recursive: true, force: true });
      fs.cpSync(path.join(out, m), path.join(repo, m), { recursive: true });
    }
    git(["add", "--all", "--", ...MANAGED]);
    git(["commit", "-q", "-m", `Mirror Cua Driver ${tag}\n\n${UPSTREAM}/tree/${commit}/${SRC}`]);
    git(["tag", tag]);
    console.log(`\nCommitted and tagged ${tag}. Nothing has been pushed.\n\nTo publish:   git push origin main ${tag}\nRev for SATRN: ${git(["rev-parse", "HEAD"])}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

try {
  main();
} catch (e) {
  if (!(e instanceof Stop)) throw e;
  console.error(`\n${e.message}\n`);
  process.exitCode = 1;
}
