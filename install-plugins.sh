#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node - "$ROOT_DIR" "$@" <<'NODE'
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const [rootDir, ...argv] = process.argv.slice(2);
const yamlPath = path.join(rootDir, "plugins.yaml");
const collectionPath = path.join(rootDir, ".bb", "plugins.json");

let dryRun = false;
let skipNpm = false;
const filters = [];

for (const arg of argv) {
  if (arg === "--dry-run") {
    dryRun = true;
  } else if (arg === "--skip-npm") {
    skipNpm = true;
  } else if (arg === "-h" || arg === "--help") {
    console.log(`Usage: ./install-plugins.sh [--dry-run] [--skip-npm] [plugin-name ...]

Reads plugins.yaml, keeps .bb/plugins.json in sync, and installs or rebuilds
and reloads every matching plugin in BB.

Options:
  --dry-run   Print planned actions without modifying files or BB state
  --skip-npm  Skip \`npm install\` inside each plugin directory
  -h, --help  Show this help text`);
    process.exit(0);
  } else if (arg.startsWith("-")) {
    console.error(`Unknown option: ${arg}`);
    process.exit(1);
  } else {
    filters.push(arg);
  }
}

if (!fs.existsSync(yamlPath)) {
  console.error(`Missing ${yamlPath}`);
  process.exit(1);
}

function parsePluginsYaml(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  const items = [];
  let inPlugins = false;
  let current = null;

  for (const [idx, rawLine] of raw.split(/\r?\n/).entries()) {
    const line = rawLine.replace(/#.*$/, "");
    if (line.trim() === "") continue;

    if (/^plugins:\s*$/.test(line)) {
      inPlugins = true;
      continue;
    }
    if (!inPlugins) {
      throw new Error(`Unexpected line ${idx + 1} in plugins.yaml: ${rawLine}`);
    }

    const itemStart = line.match(/^\s*-\s*(.*)$/);
    if (itemStart) {
      if (current) items.push(current);
      current = {};
      const rest = itemStart[1].trim();
      if (rest) {
        const kv = rest.match(/^([A-Za-z0-9_-]+):\s*(.+)$/);
        if (!kv) {
          throw new Error(`Invalid YAML entry at line ${idx + 1}: ${rawLine}`);
        }
        current[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, "");
      }
      continue;
    }

    const prop = line.match(/^\s+([A-Za-z0-9_-]+):\s*(.+)$/);
    if (prop && current) {
      current[prop[1]] = prop[2].trim().replace(/^["']|["']$/g, "");
      continue;
    }

    throw new Error(`Invalid YAML syntax at line ${idx + 1}: ${rawLine}`);
  }
  if (current) items.push(current);

  if (items.length === 0) {
    throw new Error("plugins.yaml lists no plugins");
  }
  return items;
}

function derivePluginId(pkgName) {
  const finalSegment = pkgName.includes("/") ? pkgName.split("/").pop() : pkgName;
  const stripped = finalSegment.replace(/^bb-plugin-/, "");
  return stripped
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function runCommand(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    encoding: "utf8",
    cwd: options.cwd,
  });
  if (result.error) {
    throw new Error(`Failed to run ${cmd}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = options.capture ? (result.stderr || result.stdout || "").trim() : "";
    throw new Error(
      `Command failed (${result.status}): ${cmd} ${args.join(" ")}${detail ? `\n${detail}` : ""}`,
    );
  }
  return result.stdout ?? "";
}

function getInstalledPlugins() {
  const out = runCommand("bb", ["plugin", "list", "--json"], { capture: true });
  const parsed = JSON.parse(out);
  const list = Array.isArray(parsed) ? parsed : (parsed.plugins ?? []);
  return new Map(list.map((p) => [p.id, p]));
}

const rawPlugins = parsePluginsYaml(yamlPath);
const plugins = rawPlugins.map((entry) => {
  if (!entry.name || !entry.path) {
    throw new Error(
      `Each plugins.yaml entry requires both name and path: ${JSON.stringify(entry)}`,
    );
  }
  const absPath = path.resolve(rootDir, entry.path);
  const pkgPath = path.join(absPath, "package.json");
  if (!fs.existsSync(pkgPath)) {
    throw new Error(`Plugin "${entry.name}" is missing ${pkgPath}`);
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  if (!pkg.bb || !pkg.name) {
    throw new Error(`Plugin "${entry.name}" package.json is missing "name" or "bb"`);
  }
  const normalizedSource = entry.path.startsWith("./")
    ? entry.path
    : `./${entry.path}`;
  return {
    name: entry.name,
    source: normalizedSource,
    absPath,
    pluginId: derivePluginId(pkg.name),
  };
});

// Warn about any unlisted plugin directories in the repository root.
const listedPaths = new Set(plugins.map((p) => p.absPath));
for (const dirent of fs.readdirSync(rootDir, { withFileTypes: true })) {
  if (
    !dirent.isDirectory() ||
    dirent.name.startsWith(".") ||
    dirent.name === "node_modules"
  ) {
    continue;
  }
  const candidateDir = path.join(rootDir, dirent.name);
  const pkgPath = path.join(candidateDir, "package.json");
  if (!fs.existsSync(pkgPath)) continue;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    if (pkg.bb && !listedPaths.has(candidateDir)) {
      console.error(
        `Warning: directory "./${dirent.name}" contains a BB plugin not listed in plugins.yaml`,
      );
    }
  } catch {
    // Ignore unreadable package.json files.
  }
}

// Keep .bb/plugins.json synchronized with plugins.yaml.
if (dryRun) {
  console.log(`[dry-run] Would sync ${collectionPath} from ${yamlPath}`);
} else {
  fs.mkdirSync(path.dirname(collectionPath), { recursive: true });
  const manifest = {
    $schema: "https://getbb.app/schemas/plugins.schema.json",
    schemaVersion: 1,
    name: "bb-plugins",
    plugins: plugins.map(({ name, source }) => ({ name, source })),
  };
  fs.writeFileSync(collectionPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

const selected =
  filters.length === 0
    ? plugins
    : plugins.filter(
        (p) => filters.includes(p.name) || filters.includes(p.pluginId),
      );

if (filters.length > 0) {
  const matched = new Set(selected.flatMap((p) => [p.name, p.pluginId]));
  const missing = filters.filter((f) => !matched.has(f));
  if (missing.length > 0) {
    console.error(`Plugin(s) not found in plugins.yaml: ${missing.join(", ")}`);
    process.exit(1);
  }
}

const installedById = getInstalledPlugins();

for (const plugin of selected) {
  const existing = installedById.get(plugin.pluginId);
  const samePath =
    existing &&
    (existing.rootDir === plugin.absPath ||
      existing.source === `path:${plugin.absPath}`);
  const action = samePath ? "update" : "install";

  console.log(`==> ${plugin.name} (${plugin.pluginId}): ${action} from ${plugin.absPath}`);

  if (dryRun) {
    if (!skipNpm) {
      console.log(`    [dry-run] (cd "${plugin.absPath}" && npm install --no-audit --no-fund)`);
    }
    if (action === "install") {
      console.log(`    [dry-run] bb plugin install "${plugin.absPath}" --yes`);
    } else {
      console.log(
        `    [dry-run] bb plugin build "${plugin.absPath}" && bb plugin reload "${plugin.pluginId}"`,
      );
    }
    continue;
  }

  if (!skipNpm) {
    runCommand("npm", ["install", "--no-audit", "--no-fund", "--silent"], {
      cwd: plugin.absPath,
    });
  }

  if (action === "install") {
    runCommand("bb", ["plugin", "install", plugin.absPath, "--yes"]);
  } else {
    runCommand("bb", ["plugin", "build", plugin.absPath]);
    runCommand("bb", ["plugin", "reload", plugin.pluginId]);
  }
}

if (!dryRun) {
  console.log("\nLive BB status:");
  const afterById = getInstalledPlugins();
  for (const p of plugins) {
    const live = afterById.get(p.pluginId);
    const status = live ? `${live.status} (v${live.version})` : "not installed";
    console.log(`  - ${p.name} [${p.pluginId}]: ${status}`);
  }
}
NODE
