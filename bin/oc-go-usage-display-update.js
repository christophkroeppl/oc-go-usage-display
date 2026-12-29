#!/usr/bin/env node
// Update the installation: re-link plugin files, re-register config entries
// for the selected host(s), then fast-forward the repo (only when it has a
// remote; otherwise re-link is the update). Target selection matches init
// exactly, including the always-ask-an-interactive-human prompt.
// Restart the host(s) afterwards to pick up changes.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  ensureServerEntry,
  ensureTuiEntry,
  exitWithError,
  fail,
  guardArgs,
  hostDirFromArgv,
  linkModeFromArgv,
  linkPluginFiles,
  parseOptionalToggle,
  planToggles,
  preflightConfigs,
  repoDirFromArgv,
  selectTargetInfo,
} from "./lib.js";

function hasRemote(repoDir) {
  try {
    const out = execFileSync("git", ["-C", repoDir, "remote"], { encoding: "utf8" });
    return out.trim().length > 0;
  } catch {
    return false;
  }
}

function isClean(repoDir) {
  try {
    const out = execFileSync("git", ["-C", repoDir, "status", "--porcelain"], { encoding: "utf8" });
    return out.trim().length === 0;
  } catch {
    return false;
  }
}

try {
  const argv = guardArgs("update");
  const repoDir = repoDirFromArgv(argv);
  const mode = linkModeFromArgv(argv);
  const sidebar = parseOptionalToggle(argv, "--sidebar");
  const statusline = parseOptionalToggle(argv, "--statusline");
  const selection = await selectTargetInfo(argv);
  const targets = selection.targets;
  const toggles = planToggles(targets, selection.explicit, { sidebar, statusline });
  const hosts = targets.map((host) => ({ host, configDir: hostDirFromArgv(host, argv) }));
  preflightConfigs(hosts);
  if (toggles.note !== null) console.log(toggles.note);

  if (!fs.existsSync(path.join(repoDir, ".git"))) fail(`not a git repo: ${repoDir}`);

  let pulled = false;
  if (hasRemote(repoDir)) {
    if (!isClean(repoDir))
      fail(`repo has local changes; commit or stash before updating: ${repoDir}`);
    execFileSync("git", ["-C", repoDir, "pull", "--ff-only"], { stdio: "inherit" });
    pulled = true;
  } else {
    console.log("no remote configured; re-linking local files (no fetch)");
  }

  if (pulled) {
    try {
      execFileSync("bun", ["run", "build"], { cwd: repoDir, stdio: "inherit" });
    } catch {
      fail(
        `git pull succeeded but bun run build failed in ${repoDir}; not linking the updated plugin`,
      );
    }
  }

  console.log(`updated from ${repoDir} (${mode})`);
  for (const { host, configDir } of hosts) {
    linkPluginFiles(repoDir, configDir, mode, host);
    const server = ensureServerEntry(configDir, { host });
    const tui = ensureTuiEntry(configDir, {
      sidebar: toggles.sidebarFor(host),
      statusline: toggles.statuslineFor(host),
      host,
    });

    console.log(`${host}: ${configDir}`);
    console.log(`${host} server entry: ${server.present ? "present" : "missing"}`);
    if (host === "kilo") {
      console.log(`kilo tui entry: ${tui.entry ? "present" : "missing"}`);
    } else if (server.discovered) {
      console.log(
        `tui entry: ${tui.entry ? "present" : "missing"} (discovered package, no toggles)`,
      );
    } else {
      console.log(`tui toggles: sidebar=${tui.sidebar} statusline=${tui.statusline}`);
    }
  }
  console.log("restart the host(s) to pick up plugin changes");
} catch (error) {
  exitWithError(error);
}
