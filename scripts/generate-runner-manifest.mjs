#!/usr/bin/env node
/**
 * Generates `agenthub-runner-manifest.json` linking the AgentHub version,
 * `@xiaoran7/agenthub-remote-core` version, protocol version, and runner binary SHA-256.
 * Author: Tanner
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const rootPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const corePkg = JSON.parse(
  readFileSync(join(root, "packages", "remote-core", "package.json"), "utf8"),
);

const args = process.argv.slice(2);
let outPath = join(root, "Deliverables", "AgentHub", "agenthub-runner-manifest.json");
const artifacts = {};

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === "--out" && args[i + 1]) {
    outPath = resolve(args[++i]);
  } else if (arg === "--artifact" && args[i + 1]) {
    const pair = args[++i];
    const eq = pair.indexOf("=");
    if (eq <= 0) {
      throw new Error(`Invalid --artifact format (expected <triple>=<path>): ${pair}`);
    }
    const triple = pair.slice(0, eq).trim();
    const filePath = resolve(pair.slice(eq + 1).trim());
    if (!existsSync(filePath)) {
      throw new Error(`Artifact file does not exist: ${filePath}`);
    }
    const bytes = readFileSync(filePath);
    artifacts[triple] = {
      filename: basename(filePath),
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  }
}

const manifest = {
  schema_version: 1,
  version: rootPkg.version,
  remote_core_package: corePkg.name,
  remote_core_version: corePkg.version,
  protocol_version: "v3",
  generated_at: new Date().toISOString(),
  artifacts,
};

writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
console.log(`[runner-manifest] Wrote ${outPath} (v${manifest.version})`);
