// Shared helpers for the oc-go-usage-display bin commands.
// Dependency-free (node:fs/os/path only). Secrets are never printed;
// only their presence is reported.
//
// The pure decision logic (host list, flag table, target selection, prompt
// rendering) lives in `./cli-core.js`, which imports nothing so the unit tier
// can import it directly; this module adds the filesystem, PATH and stdin I/O.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import readline from "node:readline";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { checkTopLevelArray, editTopLevelArrayText, parseJsonc } from "./jsonc.js";
import {
  assertKnownArgs,
  chooseTargets,
  cliErrorMessage,
  fail,
  HOSTS,
  parseTargetList,
  planTargets,
  usageFor,
} from "./cli-core.js";

export {
  assertKnownArgs,
  chooseTargets,
  cliErrorMessage,
  fail,
  HOSTS,
  parseTargetChoice,
  parseTargetList,
  planTargets,
  renderTargetPrompt,
  usageFor,
  wantsHelp,
} from "./cli-core.js";

export const SERVER_PLUGIN_REL = "./plugins/oc-go-usage-display-v1/oc-go-usage-display.ts";
export const TUI_PLUGIN_REL = "./plugins/oc-go-usage-display-v1/oc-go-usage-display.tsx";
export const SERVER_FILE_NAME = "oc-go-usage-display.ts";
export const TUI_FILE_NAME = "oc-go-usage-display.tsx";

// v1 files live in their own directory because opencode v2 shares the same
// config root and auto-discovers every immediate `.ts` file in `<config>/plugins`.
// A flat v1 server bundle is therefore loaded by v2 and fails; a nested directory
// without a package manifest is not a discovered package, so it is ignored.
const V1_PACKAGE_DIR = "oc-go-usage-display-v1";
const V2_PACKAGE_DIR = "oc-go-usage-display";

// Every bin calls this before it does anything else: it rejects unknown flags
// and positionals (`init status` used to mean "install"), and prints --help
// then exits 0. Returns the argv to work with so a bin reads as
// `const argv = guardArgs("init")`.
export function guardArgs(command, argv = process.argv.slice(2)) {
  const { help } = assertKnownArgs(command, argv);
  if (help) {
    console.log(usageFor(command));
    process.exit(0);
  }
  return argv;
}

// Per-host install layout. Kilo is a fork with its own config root
// ($KILO_CONFIG_DIR / $XDG_CONFIG_HOME/kilo), its own bundle filenames, and a
// tui.json schema that rejects `sidebar`/`statusline` (it would skip the whole
// file), so its TUI entry is registered without options.
const HOST_LAYOUTS = {
  opencode: {
    fileDir: V1_PACKAGE_DIR,
    serverFile: "oc-go-usage-display.ts",
    tuiFile: "oc-go-usage-display.tsx",
    serverRel: SERVER_PLUGIN_REL,
    tuiRel: TUI_PLUGIN_REL,
    serverConfigFile: "opencode.jsonc",
    serverConfigKey: "plugin",
    tuiOptions: true,
  },
  kilo: {
    serverFile: "oc-go-usage-display.kilo.ts",
    tuiFile: "oc-go-usage-display.kilo.tsx",
    serverRel: "./plugins/oc-go-usage-display.kilo.ts",
    tuiRel: "./plugins/oc-go-usage-display.kilo.tsx",
    serverConfigFile: "kilo.json",
    serverConfigKey: "plugin",
    tuiOptions: false,
  },
  "opencode-v2": {
    fileDir: V2_PACKAGE_DIR,
    discovered: true,
    serverFile: "index.ts",
    tuiFile: "tui.ts",
    serverBundle: "oc-go-usage-display.v2.ts",
    tuiBundle: "oc-go-usage-display.v2.tui.ts",
    serverConfigFile: "opencode.jsonc",
    serverConfigKey: "plugins",
    tuiOptions: false,
  },
};

export function hostLayout(host) {
  const layout = HOST_LAYOUTS[host];
  if (layout === undefined) fail(`unknown target: ${host} (expected ${HOSTS.join("/")})`);
  return layout;
}

// Plugin spec written into the host config. opencode resolves `./...` against
// its config dir (verified); Kilo does NOT (relative specs resolve against the
// project dir), so Kilo entries are absolute paths to the installed copy. v2
// discovered plugins are named by their package directory, which is what its
// own discovery walks.
export function pluginSpec(host, configDir, kind) {
  const layout = hostLayout(host);
  const fileName = kind === "server" ? layout.serverFile : layout.tuiFile;
  if (fileName === undefined) return undefined;
  if (layout.discovered) return pluginFileDir(configDir, host);
  // v2's module.ts only treats a target as a local file when it is an
  // absolute path (`path.isAbsolute(target)`); a relative spec is resolved as
  // a package directory and finds no entrypoint. Kilo needs the same.
  if (host === "kilo") return path.join(configDir, "plugins", fileName);
  return kind === "server" ? layout.serverRel : layout.tuiRel;
}

// Directory the host's plugin files live in. opencode v1 and v2 each own a
// subdirectory; Kilo keeps the shared `<config>/plugins`.
export function pluginFileDir(configDir, host) {
  const layout = hostLayout(host);
  if (layout.fileDir === undefined) return path.join(configDir, "plugins");
  return path.join(configDir, "plugins", layout.fileDir);
}

// Top-level error boundary shared by every bin: one clean line on stderr (no
// stack trace, no rethrow) and exit 1. The synchronous fd write keeps the
// message from being truncated by `process.exit` when stderr is a pipe (bunx).
export function exitWithError(error) {
  try {
    fs.writeSync(process.stderr.fd, `${cliErrorMessage(error)}\n`);
  } catch {
    // No writable stderr: the exit code still carries the failure.
  }
  process.exit(1);
}

export function repoDirFromArgv(argv) {
  const flagValue = readFlag(argv, "--repo");
  if (flagValue !== null) return path.resolve(flagValue);
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..");
}

export function openCodeDirFromArgv(argv) {
  const flagValue = readFlag(argv, "--config-dir");
  if (flagValue !== null) return path.resolve(flagValue);
  const envValue = toNonEmptyString(process.env.OPENCODE_CONFIG_DIR);
  if (envValue !== null) return path.resolve(envValue);
  return path.join(xdgHome("XDG_CONFIG_HOME", [".config"]), "opencode");
}

export function kiloDirFromArgv(argv) {
  const flagValue = readFlag(argv, "--kilo-config-dir");
  if (flagValue !== null) return path.resolve(flagValue);
  const envValue = toNonEmptyString(process.env.KILO_CONFIG_DIR);
  if (envValue !== null) return path.resolve(envValue);
  return path.join(xdgHome("XDG_CONFIG_HOME", [".config"]), "kilo");
}

export function hostDirFromArgv(host, argv) {
  return host === "kilo" ? kiloDirFromArgv(argv) : openCodeDirFromArgv(argv);
}

function xdgHome(key, fallbackSegments) {
  const envValue = toNonEmptyString(process.env[key]);
  if (envValue !== null) return envValue;
  return path.join(process.env.HOME || os.homedir(), ...fallbackSegments);
}

// Data dir the host stores auth.json in (never written here, detection only).
function hostDataDir(host) {
  const dataHost = host === "opencode-v2" ? "opencode" : host;
  return path.join(xdgHome("XDG_DATA_HOME", [".local", "share"]), dataHost);
}

// PATH lookup without spawning: covers brew/npm/curl/source installs that put
// the binary on PATH. Never throws.
function executableOnPath(name) {
  const pathValue = toNonEmptyString(process.env.PATH);
  if (pathValue === null) return false;
  const names = process.platform === "win32" ? [name, `${name}.exe`, `${name}.cmd`] : [name];
  for (const dir of pathValue.split(path.delimiter)) {
    if (dir.length === 0) continue;
    for (const candidate of names) {
      try {
        if (fs.statSync(path.join(dir, candidate)).isFile()) return true;
      } catch {
        // Missing entries are the normal case while scanning PATH.
      }
    }
  }
  return false;
}

// Best-effort host detection for reporting; never throws. A host counts as
// detected when its binary is on PATH or its config/data dir exists, which
// covers every install flavor (brew, npm, curl, source checkout, portable).
// `show` reports this; the install prompt uses `hostRows` instead, which tells
// "binary found" apart from "only a config dir happens to exist".
export function detectHosts() {
  const rows = hostRows();
  return Object.fromEntries(rows.map((row) => [row.host, row.onPath || row.configured]));
}

// Per host: is its binary on PATH, and does a config/data dir exist. Only
// `onPath` marks a host as available in the prompt — a leftover config dir must
// not look like an installed agent.
export function hostRows() {
  try {
    return HOSTS.map((host) => ({
      host,
      onPath: executableOnPath(host),
      configured: fs.existsSync(hostDirFromArgv(host, [])) || fs.existsSync(hostDataDir(host)),
    }));
  } catch {
    return HOSTS.map((host) => ({ host, onPath: false, configured: false }));
  }
}

// Targets for init/update. Explicit --target or a per-host --config-dir wins
// and never prompts (the scriptable path an AI agent uses). Otherwise a human on
// a TTY is ALWAYS asked, even when only one host is available: silently
// rewriting a config is the one thing init must not do. A non-interactive run
// (piped, CI) takes every host and never reads stdin, so it cannot hang.
export async function selectTargetInfo(
  argv,
  { interactive = process.stdin.isTTY === true && process.stdout.isTTY === true } = {},
) {
  const info = explicitTargetInfo(argv);
  if (info !== null) return { ...info, prompted: false };
  const rows = hostRows();
  const plan = planTargets({ rows, interactive, color: colorEnabled() });
  if (plan.kind === "auto")
    return { targets: plan.targets, explicit: [], prompted: false, source: "auto" };
  process.stdout.write(plan.prompt);
  const answer = await readAnswer();
  return { targets: chooseTargets(rows, answer), explicit: [], prompted: true, source: "prompt" };
}

export async function selectTargets(argv, options) {
  return (await selectTargetInfo(argv, options)).targets;
}

export function planToggles(targets, explicit, { sidebar = null, statusline = null } = {}) {
  if (sidebar === null && statusline === null) {
    return { note: null, sidebarFor: () => null, statuslineFor: () => null };
  }
  const unsupported = explicit.filter((host) => host !== "opencode" && targets.includes(host));
  if (unsupported.length > 0) {
    fail(
      `--sidebar/--statusline do not apply to ${unsupported.join(", ")} (explicitly targeted; they apply to opencode only)`,
    );
  }
  if (!targets.includes("opencode")) {
    fail("--sidebar/--statusline require opencode, which is not among the selected hosts");
  }
  const ignored = targets.filter((host) => host !== "opencode");
  return {
    note:
      ignored.length > 0
        ? `--sidebar/--statusline apply to opencode only; not applied to ${ignored.join(", ")}`
        : null,
    sidebarFor: (host) => (host === "opencode" ? sidebar : null),
    statuslineFor: (host) => (host === "opencode" ? statusline : null),
  };
}

// Removal never prompts: explicit flags pick hosts, otherwise both are visited
// (removing from a host without an install is a no-op).
export function resolveRemoveTargets(argv) {
  return explicitTargets(argv) ?? [...HOSTS];
}

// Status checks only the hosts that have something installed unless the caller
// asked for specific ones.
export function resolveStatusTargets(argv) {
  const info = explicitTargetInfo(argv);
  return info !== null && info.source === "target" ? info.targets : null;
}

export function explicitTargetInfo(argv) {
  const explicit = readFlag(argv, "--target");
  if (explicit !== null) {
    const targets = parseTargetList(explicit);
    const normalized = explicit.trim().toLowerCase();
    const isAll = normalized === "all" || normalized === "both";
    return { targets, explicit: isAll ? [] : [...targets], source: "target" };
  }
  const dirTargets = [];
  if (readFlag(argv, "--config-dir") !== null) dirTargets.push("opencode", "opencode-v2");
  if (readFlag(argv, "--kilo-config-dir") !== null) dirTargets.push("kilo");
  if (dirTargets.length === 0) return null;
  return {
    targets: HOSTS.filter((host) => dirTargets.includes(host)),
    explicit: [],
    source: "dirs",
  };
}

export function explicitTargets(argv) {
  const info = explicitTargetInfo(argv);
  return info === null ? null : info.targets;
}

// ANSI only reaches a terminal. NO_COLOR is honoured as a backstop so a piped
// or CI run that fakes a TTY still gets plain text.
function colorEnabled() {
  if (process.stdout.isTTY !== true) return false;
  return toNonEmptyString(process.env.NO_COLOR) === null;
}

function readAnswer() {
  return new Promise((resolve, reject) => {
    let settled = false;
    const rl = readline.createInterface({ input: process.stdin, terminal: false });
    const cancel = () => {
      if (settled) return;
      settled = true;
      process.removeListener("SIGINT", onSigint);
      try {
        rl.close();
      } catch {}
      reject(new Error("oc-go-usage-display: cancelled: no target selection was made"));
    };
    const onSigint = () => cancel();
    rl.once("line", (line) => {
      if (settled) return;
      settled = true;
      process.removeListener("SIGINT", onSigint);
      try {
        rl.close();
      } catch {}
      resolve(line);
    });
    rl.once("close", cancel);
    rl.once("error", cancel);
    process.stdin.once("error", cancel);
    process.once("SIGINT", onSigint);
  });
}

export function linkModeFromArgv(argv) {
  if (argv.includes("--symlink")) return "symlink";
  if (argv.includes("--copy")) return "copy";
  return "copy";
}

export function readFlag(argv, name) {
  const prefix = `${name}=`;
  for (const arg of argv) {
    if (arg.startsWith(prefix)) {
      const value = arg.slice(prefix.length);
      if (value.trim().length === 0) fail(`empty value for ${name}`);
      return value;
    }
  }
  const index = argv.indexOf(name);
  if (index !== -1 && index + 1 < argv.length) {
    const value = argv[index + 1];
    if (value.trim().length === 0) fail(`empty value for ${name}`);
    if (!value.startsWith("--")) return value;
  }
  return null;
}

export function parseOptionalToggle(argv, name) {
  const raw = readFlag(argv, name);
  if (raw === null) return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "1" || normalized === "true") return true;
  if (normalized === "0" || normalized === "false") return false;
  fail(`invalid value for ${name}: expected 0/1/true/false, got ${JSON.stringify(raw)}`);
}

function toNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseJsonTolerant(text, filePath) {
  return parseJsonc(text, filePath);
}

export function readTextIfPresent(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if (error !== null && typeof error === "object" && error.code === "ENOENT") return null;
    fail(`cannot read ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function readJsonFile(filePath) {
  const raw = readTextIfPresent(filePath);
  if (raw === null) return { found: false, value: null };
  return { found: true, value: parseJsonTolerant(raw, filePath) };
}

export function createTempFile(tempPath, content, { replacesExisting }) {
  const mode = replacesExisting ? 0o600 : 0o666;
  fs.writeFileSync(tempPath, content, { encoding: "utf8", flag: "wx", mode });
}

export function writeTextAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  let target = filePath;
  let mode = null;
  for (let hop = 0; hop < 10; hop++) {
    let stat;
    try {
      stat = fs.lstatSync(target);
    } catch {
      break;
    }
    if (stat.isSymbolicLink()) {
      target = path.resolve(path.dirname(target), fs.readlinkSync(target));
      continue;
    }
    if (stat.isFile()) {
      mode = stat.mode;
      try {
        target = fs.realpathSync(target);
      } catch {}
    }
    break;
  }
  if (safeLstat(target)?.isSymbolicLink()) {
    fail(`cannot write ${filePath}: symlink loop at ${target}`);
  }
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = path.join(dir, `.${path.basename(target)}.tmp-${process.pid}-${randomUUID()}`);
  try {
    createTempFile(tempPath, content, { replacesExisting: mode !== null });
    if (mode !== null) fs.chmodSync(tempPath, mode & 0o7777);
    fs.renameSync(tempPath, target);
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {}
    throw error;
  }
}

export function writeJsonFile(filePath, value) {
  writeTextAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

export function editJsonArrayFile(filePath, key, updater) {
  const raw = readTextIfPresent(filePath);
  if (raw === null) fail(`cannot read ${filePath}`);
  const result = editTopLevelArrayText(raw, key, filePath, updater);
  if (result.changed) writeTextAtomic(filePath, result.text);
  return result.changed;
}

function serverConfigEntries(host, configDir) {
  if (host === "kilo") {
    return [{ filePath: path.join(configDir, "kilo.json"), fileName: "kilo.json", key: "plugin" }];
  }
  if (host === "opencode-v2") {
    return [
      {
        filePath: path.join(configDir, "opencode.jsonc"),
        fileName: "opencode.jsonc",
        key: "plugins",
      },
      {
        filePath: path.join(configDir, "opencode.json"),
        fileName: "opencode.json",
        key: "plugins",
      },
    ];
  }
  return [
    { filePath: path.join(configDir, "opencode.jsonc"), fileName: "opencode.jsonc", key: "plugin" },
    { filePath: path.join(configDir, "opencode.json"), fileName: "opencode.json", key: "plugin" },
  ];
}

function touchedConfigEntries(host, configDir) {
  const entries = new Map();
  const add = (fileName, key, required = true) => {
    const filePath = path.join(configDir, fileName);
    entries.set(`${filePath}\0${key}`, { filePath, fileName, key, required });
  };
  if (host === "kilo") {
    add("kilo.json", "plugin");
    add("tui.json", "plugin");
  } else if (host === "opencode-v2") {
    add("opencode.jsonc", "plugins");
    add("opencode.json", "plugins");
    add("opencode.jsonc", "plugin", false);
    add("opencode.json", "plugin", false);
    add("cli.json", "plugins", false);
    add("tui.json", "plugin", false);
  } else {
    add("opencode.jsonc", "plugin");
    add("opencode.json", "plugin");
    add("tui.json", "plugin");
  }
  return [...entries.values()];
}

export function preflightConfigs(entries, { mode = "normal" } = {}) {
  const byFile = new Map();
  for (const { host, configDir } of entries) {
    for (const entry of touchedConfigEntries(host, configDir)) {
      if (!byFile.has(entry.filePath)) {
        byFile.set(entry.filePath, { fileName: entry.fileName, requiredKeys: new Set(), repairKeys: new Set() });
      }
      const group = byFile.get(entry.filePath);
      if (entry.required) group.requiredKeys.add(entry.key);
      else group.repairKeys.add(entry.key);
    }
  }
  const skippedFiles = new Set();
  const skippedKeys = new Set();
  const skipForRemove = (filePath, error) => {
    console.error(`warning: skipping ${filePath} during remove: ${cliErrorMessage(error)}`);
    skippedFiles.add(filePath);
  };
  for (const [filePath, { fileName, requiredKeys, repairKeys }] of byFile) {
    let raw;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch (error) {
      if (error !== null && typeof error === "object" && error.code === "ENOENT") continue;
      const readError = new Error(
        `oc-go-usage-display: cannot read ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (mode === "remove" || requiredKeys.size > 0) throw readError;
      skippedFiles.add(filePath);
      continue;
    }
    const mentionsOurs = raw.includes("oc-go-usage-display");
    let value;
    try {
      value = parseJsonc(raw, filePath);
      if (!isRecord(value)) fail(`${fileName} is not an object: ${filePath}`);
    } catch (error) {
      if (mode === "remove" && !mentionsOurs) {
        skipForRemove(filePath, error);
        continue;
      }
      if (mode === "normal" && requiredKeys.size === 0) {
        skippedFiles.add(filePath);
        continue;
      }
      throw error;
    }
    let skipFile = false;
    for (const key of requiredKeys) {
      try {
        checkTopLevelArray(raw, key, filePath);
      } catch (error) {
        if (mode === "remove" && !mentionsOurs) {
          skipForRemove(filePath, error);
          skipFile = true;
          break;
        }
        throw error;
      }
    }
    if (skipFile) continue;
    for (const key of repairKeys) {
      try {
        checkTopLevelArray(raw, key, filePath);
      } catch (error) {
        if (mode === "remove") {
          if (!mentionsOurs) {
            skipForRemove(filePath, error);
            skipFile = true;
            break;
          }
          throw error;
        }
        skippedKeys.add(`${filePath}\0${key}`);
      }
    }
  }
  return { skippedFiles, skippedKeys };
}

function warnSkipRepair(filePath, error) {
  console.error(`warning: skipping legacy repair in ${filePath}: ${cliErrorMessage(error)}`);
}

function repairEdit(filePath, key, updater) {
  try {
    if (readTextIfPresent(filePath) === null) return false;
    return editJsonArrayFile(filePath, key, updater);
  } catch (error) {
    warnSkipRepair(filePath, error);
    return false;
  }
}

function entrySpec(entry) {
  if (typeof entry === "string") return entry;
  if (Array.isArray(entry)) return typeof entry[0] === "string" ? entry[0] : null;
  if (isRecord(entry) && typeof entry.package === "string") return entry.package;
  return null;
}

function entrySpecMatches(entry, spec, configDir) {
  const raw = entrySpec(entry);
  if (raw === null || spec === undefined || spec === null) return false;
  return path.resolve(configDir, raw) === path.resolve(configDir, spec);
}

export function linkPluginFiles(repoDir, configDir, mode, host = "opencode") {
  const layout = hostLayout(host);
  const pluginsDir = path.join(configDir, "plugins");
  const targetDir = pluginFileDir(configDir, host);
  fs.mkdirSync(targetDir, { recursive: true });
  // Bundled self-contained outputs (no `./shared` import, no shared file):
  // `bun run build` produces dist/plugins/*, which is what gets installed.
  const pairs = [
    [
      path.join(repoDir, "dist", "plugins", layout.serverBundle ?? layout.serverFile),
      path.join(targetDir, layout.serverFile),
    ],
    ...(layout.tuiFile
      ? [
          [
            path.join(repoDir, "dist", "plugins", layout.tuiBundle ?? layout.tuiFile),
            path.join(targetDir, layout.tuiFile),
          ],
        ]
      : []),
  ];
  for (const [source, target] of pairs) {
    if (!fs.existsSync(source)) fail(`repo bundle missing: ${source} (run bun run build)`);
    if (mode === "copy") {
      const stat = safeLstat(target);
      if (stat?.isDirectory()) {
        // copyFileSync would fail with a raw EISDIR; fail fast with the fix.
        fail(`cannot replace a directory with the plugin file: ${target} (remove it, then re-run)`);
      }
      if (stat?.isSymbolicLink() || stat?.isFile()) fs.rmSync(target, { force: true });
      fs.copyFileSync(source, target);
      continue;
    }
    const existing = safeReadlink(target);
    if (existing !== null && path.resolve(path.dirname(target), existing) === source) continue;
    fs.rmSync(target, { force: true });
    fs.symlinkSync(source, target);
  }
  if (host === "opencode" || host === "opencode-v2") adoptLegacyV1Files(configDir);
  if (layout.discovered) removeLegacyFlatFiles(pluginsDir);
}

// opencode v1 installs before this layout put the two bundles flat in
// `<config>/plugins/`. v2 auto-discovers that directory, so a flat v1 server
// bundle is loaded by v2 and fails even when no v1 config names it. Every v1 or
// v2 install therefore moves the flat files into v1's own subdirectory and
// rewrites the entries that pointed at them, which keeps both hosts working.
const LEGACY_V1_CONFIGS = ["opencode.jsonc", "opencode.json"];
const LEGACY_TUI_CONFIGS = ["tui.json"];

function adoptLegacyV1Files(configDir) {
  const flatDir = path.join(configDir, "plugins");
  const nestedDir = path.join(flatDir, V1_PACKAGE_DIR);
  const replacements = new Map([
    [path.resolve(configDir, "plugins", SERVER_FILE_NAME), SERVER_PLUGIN_REL],
    [path.resolve(configDir, "plugins", TUI_FILE_NAME), TUI_PLUGIN_REL],
  ]);
  for (const fileName of [SERVER_FILE_NAME, TUI_FILE_NAME]) {
    const legacy = path.join(flatDir, fileName);
    const stat = safeLstat(legacy);
    if (stat === null || (!stat.isFile() && !stat.isSymbolicLink())) continue;
    const target = path.join(nestedDir, fileName);
    fs.mkdirSync(nestedDir, { recursive: true });
    if (safeLstat(target) === null) fs.renameSync(legacy, target);
    else fs.rmSync(legacy, { force: true });
  }
  for (const fileName of LEGACY_V1_CONFIGS)
    rewriteConfigSpecs(configDir, fileName, "plugin", replacements);
  for (const fileName of LEGACY_TUI_CONFIGS)
    rewriteConfigSpecs(configDir, fileName, "plugin", replacements);
  dedupeLegacySpecsAcrossFiles(configDir);
}

function entryHasOptions(entry) {
  return (Array.isArray(entry) && entry.length > 1) || (isRecord(entry) && "options" in entry);
}

function dedupeLegacySpecsAcrossFiles(configDir) {
  const files = ["opencode.jsonc", "opencode.json", "tui.json"].map((fileName) =>
    path.join(configDir, fileName),
  );
  for (const ownSpec of [SERVER_PLUGIN_REL, TUI_PLUGIN_REL]) {
    const ownResolved = path.resolve(configDir, ownSpec);
    let firstFile = null;
    let keeperFile = null;
    for (const filePath of files) {
      let value;
      try {
        const read = readJsonFile(filePath);
        if (!read.found) continue;
        value = read.value;
      } catch {
        continue;
      }
      if (!isRecord(value) || !Array.isArray(value.plugin)) continue;
      for (const entry of value.plugin) {
        const spec = entrySpec(entry);
        if (spec === null || path.resolve(configDir, spec) !== ownResolved) continue;
        if (firstFile === null) firstFile = filePath;
        if (entryHasOptions(entry) && keeperFile === null) keeperFile = filePath;
      }
    }
    if (firstFile === null) continue;
    if (keeperFile === null) keeperFile = firstFile;
    for (const filePath of files) {
      repairEdit(filePath, "plugin", (plugins) => {
        const isOwn = (entry) => {
          const spec = entrySpec(entry);
          return spec !== null && path.resolve(configDir, spec) === ownResolved;
        };
        let keeperIndex = plugins.findIndex((entry) => isOwn(entry) && entryHasOptions(entry));
        if (keeperIndex === -1) keeperIndex = plugins.findIndex(isOwn);
        return plugins.filter(
          (entry, index) => !isOwn(entry) || (filePath === keeperFile && index === keeperIndex),
        );
      });
    }
  }
}

function rewriteConfigSpecs(configDir, fileName, key, replacements) {
  const filePath = path.join(configDir, fileName);
  const ownNewSpecs = new Set(replacements.values());
  repairEdit(filePath, key, (plugins) => {
    const rewritten = plugins.map((entry) => rewriteConfigSpec(configDir, entry, replacements));
    // One entry per own spec: the first that carries options (the user's
    // toggles live there), else the first.
    const keepers = new Map();
    for (const entry of rewritten) {
      const spec = entrySpec(entry);
      if (spec === null || !ownNewSpecs.has(spec)) continue;
      const kept = keepers.get(spec);
      if (kept === undefined || (!entryHasOptions(kept) && entryHasOptions(entry))) keepers.set(spec, entry);
    }
    const emitted = new Set();
    return rewritten.filter((entry) => {
      const spec = entrySpec(entry);
      if (spec === null || !ownNewSpecs.has(spec)) return true;
      if (entry !== keepers.get(spec) || emitted.has(spec)) return false;
      emitted.add(spec);
      return true;
    });
  });
}

function rewriteConfigSpec(configDir, entry, replacements) {
  if (typeof entry === "string") {
    return replacements.get(path.resolve(configDir, entry)) ?? entry;
  }
  if (Array.isArray(entry)) {
    const [spec] = entry;
    if (typeof spec !== "string") return entry;
    const rewritten = replacements.get(path.resolve(configDir, spec));
    return rewritten === undefined ? entry : [rewritten, ...entry.slice(1)];
  }
  if (isRecord(entry) && typeof entry.package === "string") {
    const rewritten = replacements.get(path.resolve(configDir, entry.package));
    return rewritten === undefined ? entry : { ...entry, package: rewritten };
  }
  return entry;
}

// v2 installs before discovery existed put the two bundles flat in `plugins/`
// and named them from `opencode.jsonc`/`cli.json`. A discovered package
// directory replaces both, and a leftover flat bundle that is still named in a
// config file would load alongside it (two copies of the same id), so the stale
// files and their config entries go away with the upgrade.
const LEGACY_V2_FILES = ["oc-go-usage-display.v2.ts", "oc-go-usage-display.v2.tui.ts"];
const LEGACY_V2_CONFIGS = [
  ["opencode.jsonc", "plugins"],
  ["opencode.json", "plugins"],
  ["cli.json", "plugins"],
  ["tui.json", "plugin"],
];

function removeLegacyFlatFiles(pluginsDir) {
  for (const fileName of LEGACY_V2_FILES) {
    const target = path.join(pluginsDir, fileName);
    const stat = safeLstat(target);
    if (stat === null) continue;
    if (stat.isSymbolicLink() || stat.isFile()) fs.rmSync(target, { force: true });
  }
  const configDir = path.dirname(pluginsDir);
  const stale = new Set(
    LEGACY_V2_FILES.map((fileName) => path.resolve(configDir, "plugins", fileName)),
  );
  for (const [fileName, key] of LEGACY_V2_CONFIGS) {
    const filePath = path.join(configDir, fileName);
    repairEdit(filePath, key, (plugins) =>
      plugins.filter((entry) => {
        const spec = entrySpec(entry);
        return spec === null || !stale.has(path.resolve(configDir, spec));
      }),
    );
  }
}

function safeLstat(target) {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
  }
}

function safeReadlink(target) {
  try {
    return fs.readlinkSync(target);
  } catch {
    return null;
  }
}

export function describeLink(target) {
  const stat = safeLstat(target);
  if (stat === null) return { state: "missing", detail: null };
  if (stat.isSymbolicLink()) return { state: "symlink", detail: safeReadlink(target) };
  if (stat.isFile()) return { state: "file", detail: null };
  return { state: "other", detail: null };
}

export function isDanglingSymlink(target) {
  const stat = safeLstat(target);
  if (stat === null || !stat.isSymbolicLink()) return false;
  try {
    fs.statSync(target);
    return false;
  } catch {
    return true;
  }
}

export function ensureServerEntry(configDir, { create = true, host = "opencode" } = {}) {
  const layout = hostLayout(host);
  if (layout.discovered) {
    const packageDir = pluginFileDir(configDir, host);
    if (safeLstat(path.join(packageDir, layout.serverFile)) === null) {
      return { changed: false, present: false, discovered: true };
    }
  }
  const spec = pluginSpec(host, configDir, "server");
  const discovered = layout.discovered === true;
  const entries = serverConfigEntries(host, configDir);
  const presentFlags = entries.map((entry) => {
    const raw = readTextIfPresent(entry.filePath);
    if (raw !== null) checkTopLevelArray(raw, entry.key, entry.filePath);
    return raw !== null;
  });
  entries.forEach((entry) => {
    const { found, value } = readJsonFile(entry.filePath);
    if (!found) return;
    if (!isRecord(value)) fail(`${entry.fileName} is not an object: ${entry.filePath}`);
    if (entry.key in value && !Array.isArray(value[entry.key])) {
      fail(`"${entry.key}" in ${entry.filePath} is not an array`);
    }
  });
  for (const entry of entries) {
    const { found, value } = readJsonFile(entry.filePath);
    if (!found || !isRecord(value)) continue;
    const plugins = Array.isArray(value[entry.key]) ? value[entry.key] : [];
    if (plugins.some((pluginEntry) => entrySpecMatches(pluginEntry, spec, configDir))) {
      return { changed: false, present: true, discovered };
    }
  }
  const primaryIndex = presentFlags[0] ? 0 : presentFlags[1] ? 1 : 0;
  const primary = entries[primaryIndex];
  if (!presentFlags[primaryIndex]) {
    if (!create) return { changed: false, present: false, discovered };
    writeJsonFile(primary.filePath, { [primary.key]: [spec] });
    return { changed: true, present: true, discovered };
  }
  const changed = editJsonArrayFile(primary.filePath, primary.key, (plugins) => [...plugins, spec]);
  return { changed, present: true, discovered };
}

export function tuiConfigFile(host = "opencode") {
  return hostLayout(host).tuiConfigFile ?? "tui.json";
}

export function tuiConfigKey(host = "opencode") {
  return hostLayout(host).tuiConfigKey ?? "plugin";
}

export function readTuiSelection(configDir, host = "opencode") {
  const layout = hostLayout(host);
  if (layout.discovered) {
    const present = safeLstat(path.join(pluginFileDir(configDir, host), layout.tuiFile)) !== null;
    return { found: true, entry: present, sidebar: null, statusline: null };
  }
  const spec = pluginSpec(host, configDir, "tui");
  if (spec === undefined) return { found: false, entry: false, sidebar: null, statusline: null };
  const filePath = path.join(configDir, tuiConfigFile(host));
  const { found, value } = readJsonFile(filePath);
  if (!found) return { found: false, entry: false, sidebar: null, statusline: null };
  const key = tuiConfigKey(host);
  const plugins = isRecord(value) && Array.isArray(value[key]) ? value[key] : [];
  for (const entry of plugins) {
    const normalized = normalizeTuiEntry(entry);
    if (normalized === null) continue;
    if (!entrySpecMatches(entry, spec, configDir)) continue;
    return {
      found: true,
      entry: true,
      sidebar: normalized.sidebar,
      statusline: normalized.statusline,
    };
  }
  return { found: true, entry: false, sidebar: null, statusline: null };
}

export function normalizeTuiEntry(entry) {
  if (typeof entry === "string") return { spec: entry, sidebar: null, statusline: null };
  if (isRecord(entry) && typeof entry.package === "string") {
    const options = isRecord(entry.options) ? entry.options : {};
    return {
      spec: entry.package,
      sidebar: typeof options.sidebar === "boolean" ? options.sidebar : null,
      statusline: typeof options.statusline === "boolean" ? options.statusline : null,
    };
  }
  if (!Array.isArray(entry) || typeof entry[0] !== "string") return null;
  const options = entry.length > 1 && isRecord(entry[1]) ? entry[1] : {};
  return {
    spec: entry[0],
    sidebar: typeof options.sidebar === "boolean" ? options.sidebar : null,
    statusline: typeof options.statusline === "boolean" ? options.statusline : null,
  };
}

export function ensureTuiEntry(
  configDir,
  { sidebar = null, statusline = null, create = true, host = "opencode" } = {},
) {
  const layout = hostLayout(host);
  if (layout.tuiFile === undefined) {
    return { changed: false, entry: false, sidebar: null, statusline: null };
  }
  if (layout.discovered) {
    // Discovery takes the TUI half from the package directory, so there is no
    // config entry and no place to put per-plugin toggles.
    if (sidebar !== null || statusline !== null) {
      fail(`--sidebar/--statusline do not apply to ${host} (discovered plugins take no options)`);
    }
    const entry = safeLstat(path.join(pluginFileDir(configDir, host), layout.tuiFile)) !== null;
    return { changed: false, entry, sidebar: null, statusline: null };
  }
  if (!layout.tuiOptions && (sidebar !== null || statusline !== null)) {
    fail(`--sidebar/--statusline do not apply to ${host} (its tui.json rejects those options)`);
  }
  const spec = pluginSpec(host, configDir, "tui");
  if (spec === undefined) {
    return { changed: false, entry: false, sidebar: null, statusline: null };
  }
  const configFile = tuiConfigFile(host);
  const configKey = tuiConfigKey(host);
  const filePath = path.join(configDir, configFile);
  const { found, value } = readJsonFile(filePath);
  const sidebarNext = sidebar ?? true;
  const statuslineNext = statusline ?? true;
  const useObjectForm = configFile === "cli.json";
  const desiredEntry = layout.tuiOptions
    ? useObjectForm
      ? { package: spec, options: { sidebar: sidebarNext, statusline: statuslineNext } }
      : [spec, { sidebar: sidebarNext, statusline: statuslineNext }]
    : useObjectForm
      ? { package: spec }
      : spec;
  if (!found) {
    if (!create) return { changed: false, entry: false, sidebar: null, statusline: null };
    writeJsonFile(filePath, { [configKey]: [desiredEntry] });
    return {
      changed: true,
      entry: true,
      sidebar: layout.tuiOptions ? sidebarNext : null,
      statusline: layout.tuiOptions ? statuslineNext : null,
    };
  }
  if (!isRecord(value)) fail(`${configFile} is not an object: ${filePath}`);
  if (configKey in value && !Array.isArray(value[configKey])) {
    fail(`"${configKey}" in ${filePath} is not an array`);
  }
  const changed = editJsonArrayFile(filePath, configKey, (plugins) => {
    let seen = false;
    const next = plugins.map((entry) => {
      const normalized = normalizeTuiEntry(entry);
      if (normalized === null) return entry;
      if (!entrySpecMatches(entry, spec, configDir)) return entry;
      seen = true;
      if (!layout.tuiOptions) {
        if (useObjectForm && isRecord(entry) && !("options" in entry)) return entry;
        if (!useObjectForm && typeof entry === "string") return entry;
        return desiredEntry;
      }
      const sidebarFinal = sidebar ?? normalized.sidebar ?? true;
      const statuslineFinal = statusline ?? normalized.statusline ?? true;
      // The entry keeps the form the user wrote: a record stays a record even in
      // tui.json, so none of its other fields or options are lost.
      const keepRecord = useObjectForm || isRecord(entry);
      const matches = keepRecord
        ? isRecord(entry) &&
          isRecord(entry.options) &&
          entry.options.sidebar === sidebarFinal &&
          entry.options.statusline === statuslineFinal
        : Array.isArray(entry) &&
          isRecord(entry[1]) &&
          entry[1].sidebar === sidebarFinal &&
          entry[1].statusline === statuslineFinal;
      if (matches) return entry;
      if (keepRecord) {
        const existingOptions = isRecord(entry) && isRecord(entry.options) ? entry.options : {};
        return {
          ...(isRecord(entry) ? entry : {}),
          package: spec,
          options: { ...existingOptions, sidebar: sidebarFinal, statusline: statuslineFinal },
        };
      }
      const existingOptions = Array.isArray(entry) && isRecord(entry[1]) ? entry[1] : {};
      const rest = Array.isArray(entry) ? entry.slice(2) : [];
      return [spec, { ...existingOptions, sidebar: sidebarFinal, statusline: statuslineFinal }, ...rest];
    });
    if (!seen) next.push(desiredEntry);
    return next;
  });
  const selection = readTuiSelection(configDir, host);
  return {
    changed,
    entry: selection.entry,
    sidebar: selection.sidebar,
    statusline: selection.statusline,
  };
}

export function secretPresence(configDir) {
  const candidates = [
    process.env.OPENCODE_OC_GO_API_KEY,
    process.env.OPENCODE_OC_GO_AUTH_COOKIE,
    process.env.OPENCODE_OC_GO_WORKSPACE_ID,
  ];
  const envPresent = candidates.some((value) => toNonEmptyString(value) !== null);
  const fileConfig = path.join(configDir, "oc-go-usage-display.json");
  return {
    envPresent,
    filePresent: fs.existsSync(fileConfig),
  };
}

export function removePluginFiles(configDir, host = "opencode") {
  const layout = hostLayout(host);
  const targetDir = pluginFileDir(configDir, host);
  const removed = [];
  const kept = [];
  for (const fileName of [layout.serverFile, layout.tuiFile].filter(Boolean)) {
    const target = path.join(targetDir, fileName);
    const stat = safeLstat(target);
    if (stat === null) continue;
    if (stat.isSymbolicLink() || stat.isFile()) {
      fs.rmSync(target, { force: true });
      removed.push(fileName);
    } else {
      kept.push(fileName);
    }
  }
  if (layout.fileDir !== undefined && kept.length === 0) {
    try {
      fs.rmdirSync(targetDir);
    } catch {
      // A non-empty package directory keeps whatever else the user put there.
    }
  }
  if (host === "opencode") {
    for (const fileName of [SERVER_FILE_NAME, TUI_FILE_NAME]) {
      const legacy = path.join(configDir, "plugins", fileName);
      const stat = safeLstat(legacy);
      if (stat === null) continue;
      if (stat.isSymbolicLink() || stat.isFile()) fs.rmSync(legacy, { force: true });
    }
  }
  if (host === "opencode-v2") removeLegacyFlatFiles(path.join(configDir, "plugins"));
  return { removed, kept };
}

export function removeServerEntry(configDir, { host = "opencode", skipFiles = new Set() } = {}) {
  hostLayout(host);
  let changed = false;
  for (const entry of serverConfigEntries(host, configDir)) {
    if (skipFiles.has(entry.filePath)) continue;
    if (readTextIfPresent(entry.filePath) === null) continue;
    const { value } = readJsonFile(entry.filePath);
    if (!isRecord(value)) fail(`${entry.fileName} is not an object: ${entry.filePath}`);
    if (!(entry.key in value)) continue;
    const entryChanged = editJsonArrayFile(entry.filePath, entry.key, (plugins) =>
      plugins.filter((pluginEntry) => !isOwnConfigSpec(host, "server", configDir, pluginEntry)),
    );
    changed = changed || entryChanged;
  }
  return { changed, present: false };
}

export function removeTuiEntry(configDir, host = "opencode", { skipFiles = new Set() } = {}) {
  const layout = hostLayout(host);
  if (layout.discovered) return { changed: false, present: false };
  const filePath = path.join(configDir, "tui.json");
  if (skipFiles.has(filePath)) return { changed: false, present: false };
  if (readTextIfPresent(filePath) === null) return { changed: false, present: false };
  const { value } = readJsonFile(filePath);
  if (!isRecord(value)) fail(`tui.json is not an object: ${filePath}`);
  if (!("plugin" in value)) return { changed: false, present: false };
  const changed = editJsonArrayFile(filePath, "plugin", (plugins) =>
    plugins.filter((entry) => !isOwnConfigSpec(host, "tui", configDir, entry)),
  );
  return { changed, present: false };
}

// True for the spec this host's installer writes today, and for the flat v1
// spec it wrote before v1 moved into its own subdirectory. Removal has to clear
// both, or an upgrade-then-uninstall leaves a dangling entry behind.
function isOwnConfigSpec(host, kind, configDir, entry) {
  const raw = Array.isArray(entry) ? entry[0] : entry;
  const spec =
    typeof raw === "string"
      ? raw
      : isRecord(raw) && typeof raw.package === "string"
        ? raw.package
        : null;
  if (spec === null) return false;
  const current = pluginSpec(host, configDir, kind);
  if (current !== undefined && path.resolve(configDir, spec) === path.resolve(configDir, current))
    return true;
  if (host !== "opencode") return false;
  const legacy = path.join(
    configDir,
    "plugins",
    kind === "server" ? SERVER_FILE_NAME : TUI_FILE_NAME,
  );
  return path.resolve(configDir, spec) === legacy;
}

// Effective install report for one host (show/status share this so the two
// commands can never disagree about what "installed" means).
export function describeHostInstall(host, configDir) {
  const layout = hostLayout(host);
  const serverSpec = pluginSpec(host, configDir, "server");
  const tuiSpec = pluginSpec(host, configDir, "tui");
  const targetDir = pluginFileDir(configDir, host);
  const serverLink = describeLink(path.join(targetDir, layout.serverFile));
  const tuiLink = layout.tuiFile
    ? describeLink(path.join(targetDir, layout.tuiFile))
    : { present: false, kind: "none" };
  const serverEntry = serverConfigEntries(host, configDir).some((entry) => {
    const serverConfig = readJsonFile(entry.filePath);
    return (
      serverConfig.found &&
      isRecord(serverConfig.value) &&
      Array.isArray(serverConfig.value[entry.key]) &&
      serverConfig.value[entry.key].some((pluginEntry) =>
        entrySpecMatches(pluginEntry, serverSpec, configDir),
      )
    );
  });
  const tui = readTuiSelection(configDir, host);
  return {
    configDir,
    server: { expected: serverSpec, entry: serverEntry, ...serverLink },
    tui: {
      expected: tuiSpec,
      entry: tui.entry,
      sidebar: tui.sidebar,
      statusline: tui.statusline,
      ...tuiLink,
    },
  };
}

// Health check for one host: symlinks must point at this repo, copy installs
// are accepted with a note, config entries must exist (toggles only where the
// host supports them).
export function checkHostInstall(host, configDir, repoDir) {
  const layout = hostLayout(host);
  const problems = [];
  const notes = [];
  const expectedServer = path.join(
    repoDir,
    "dist",
    "plugins",
    layout.serverBundle ?? layout.serverFile,
  );
  const expectedTui = layout.tuiFile
    ? path.join(repoDir, "dist", "plugins", layout.tuiBundle ?? layout.tuiFile)
    : null;
  const targetDir = pluginFileDir(configDir, host);
  const serverPath = path.join(targetDir, layout.serverFile);
  const tuiPath = layout.tuiFile ? path.join(targetDir, layout.tuiFile) : null;

  // Copy installs intentionally diverge, so a stale copy stays NOTE (never
  // FAIL): users who pin a copy must not break on every repo update.
  function copyMatchesRepo(installedPath, repoPath) {
    let installed;
    let source;
    try {
      installed = fs.readFileSync(installedPath, "utf8");
      source = fs.readFileSync(repoPath, "utf8");
    } catch {
      return false;
    }
    return installed === source;
  }

  function checkPlugin(label, link, installedPath, expected) {
    if (link.state === "symlink") {
      if (isDanglingSymlink(installedPath)) {
        problems.push(
          `${label} symlink target missing (dangling): ${link.detail ?? ""} (re-run install or build)`,
        );
      } else if (path.resolve(targetDir, link.detail ?? "") !== expected) {
        problems.push(`${label} symlink points at ${link.detail ?? ""}, expected ${expected}`);
      }
    } else if (link.state === "file") {
      if (copyMatchesRepo(installedPath, expected)) {
        notes.push(`${label} plugin is a copy install (file, matches repo)`);
      } else {
        notes.push(`${label} copy install differs from repo ${expected}`);
      }
    } else {
      problems.push(`${label} plugin is ${link.state}, expected symlink -> ${expected}`);
    }
  }

  checkPlugin("server", describeLink(serverPath), serverPath, expectedServer);
  if (layout.tuiFile !== undefined) {
    checkPlugin("tui", describeLink(tuiPath), tuiPath, expectedTui);
  }

  const expectedServerSpec = pluginSpec(host, configDir, "server");
  const serverEntry = serverConfigEntries(host, configDir).some((entry) => {
    const serverConfig = readJsonFile(entry.filePath);
    return (
      serverConfig.found &&
      isRecord(serverConfig.value) &&
      Array.isArray(serverConfig.value[entry.key]) &&
      serverConfig.value[entry.key].some((pluginEntry) =>
        entrySpecMatches(pluginEntry, expectedServerSpec, configDir),
      )
    );
  });
  if (!serverEntry) problems.push(`${layout.serverConfigFile} is missing the server plugin entry`);

  const tui = readTuiSelection(configDir, host);
  if (layout.tuiFile !== undefined && !tui.entry) {
    problems.push(
      layout.discovered
        ? `tui plugin is missing: ${tuiPath} (re-run install)`
        : "tui.json is missing the tui plugin entry",
    );
  }
  if (layout.tuiOptions && (tui.sidebar === null || tui.statusline === null)) {
    problems.push(`tui toggles incomplete: sidebar=${tui.sidebar} statusline=${tui.statusline}`);
  }
  return { problems, notes };
}
