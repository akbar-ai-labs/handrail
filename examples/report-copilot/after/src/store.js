// File-backed store. Every write goes straight to disk as JSON, so the demo survives a restart.
// The folder comes from DATA_DIR (tests point it at a throwaway temp folder).
import { mkdirSync, existsSync, readFileSync, writeFileSync, appendFileSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";

const SEED_DIR = new URL("../seed/", import.meta.url);
const SEEDED = ["sales", "crm", "contacts", "users"];
const DEFAULTS = {
  reports: {},
  proposals: {},
  approvals: {},
  shares: {},
  feedback: [],
  prefs: {},
  usage: {},
  outbox: [],
  control: { paused: false },
};

export function openStore(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  for (const name of SEEDED) {
    const target = join(dataDir, `${name}.json`);
    if (!existsSync(target)) copyFileSync(new URL(`${name}.json`, SEED_DIR), target);
  }
  const cache = {};
  const file = (name) => join(dataDir, `${name}.json`);

  function get(name) {
    if (!(name in cache)) {
      cache[name] = existsSync(file(name))
        ? JSON.parse(readFileSync(file(name), "utf8"))
        : structuredClone(DEFAULTS[name] ?? {});
    }
    return cache[name];
  }
  function set(name, value) {
    cache[name] = value;
    writeFileSync(file(name), JSON.stringify(value, null, 2));
    return value;
  }
  function save(name) {
    return set(name, get(name));
  }

  // Append-only activity log (H5.2). Nothing in the app rewrites or deletes lines.
  const activityFile = join(dataDir, "activity.jsonl");
  function appendActivity(entry) {
    appendFileSync(activityFile, JSON.stringify(entry) + "\n");
  }
  function readActivity() {
    if (!existsSync(activityFile)) return [];
    return readFileSync(activityFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }

  return { dataDir, get, set, save, appendActivity, readActivity };
}

export function newId(prefix) {
  return `${prefix}-${randomBytes(5).toString("hex")}`;
}

// Stable JSON (sorted keys) so the same arguments always hash the same way.
export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function hashOf(value) {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}
