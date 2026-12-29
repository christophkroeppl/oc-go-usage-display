---
name: testing-and-dev-install
description: Test tiers, hermeticity rules, and the dev-tgz install plus config snapshot/restore flow for oc-go-usage-display. Use when running or adding tests, debugging CI-only failures, or installing a develop build with install-dev.sh.
---

# Testing and dev install

## Test tiers

Two kinds of tests:

- **unit** (host + CI): readonly — no fs writes (not even tmp), no child
  processes, no sockets. Enforced by `scripts/check-unit-purity.mjs`.
- **integration + e2e** (Docker image only): everything that touches real
  files, processes or hosts, including the tmux-driven TUI display checks.

| Command | Runs | Needs |
| ------- | ---- | ----- |
| `bun run test` | `bun run build` + `test:unit` (readonly) | nothing else |
| `bun run test:unit` | purity check + pure helper tests + live usage shape test (skips without `OPENCODE_GO_API_KEY`) | prior `bun run build` |
| `bun run test:docker` | `docker compose run --rm --build test` — the authoritative gate | Docker |
| `bun run test:integration` | bin CLI, snapshot, `pack` contract, fail-safe, redirect wiring | container only |
| `bun run test:e2e` | real `opencode`/`kilo` load checks + TUI usage-display assertions in tmux | container only |

Inside the container the gate runs `opencode --version && kilo --version &&
bun install && bun run build && bun run test:integration && bun run test:e2e`.
The devcontainer (`.devcontainer/`) uses the same Dockerfile with a bind-mounted
workspace; `docker compose` bakes the checkout into the image (no bind mount)
and is the authoritative CI gate.

Guidance: `bun run test` is safe to run anywhere. Run `bun run test:docker` before
pushing loader/packaging/TUI/CI changes — the e2e TUI tests are the ones that
prove usage actually renders, and they need the image's pinned binaries
(opencode + kilo + tmux). Hosts with older opencode/kilo versions skip the TUI
tests with an explicit reason.

## The API key: one shape check, no live surfaces

The key exists for exactly one thing: proving the usage API still returns the
JSON we parse (`test/unit/live-usage.test.js`, a single GET, in the `unit` job
on the host). Nothing else touches it:

- every TUI display test runs on `OPENCODE_OC_GO_MOCK=1`, because it asserts
  LAYOUT, and a layout assertion does not need live numbers;
- the per-model mix, which needs real token accounting to exist at all, gets it
  from a LOCAL fake provider (`test/helpers/fake-provider.js`): the real
  `opencode-go` id pointed at a loopback SSE endpoint, so the host writes real
  assistant messages with real usage. No key, no network, no tokens spent;
- the container gate therefore needs no secret at all (compose.yml forwards
  none), which also makes it hermetic by construction;
- one call per workflow run is the budget: do not add a "live" display variant
  back, and do not fan a single check out over several hosts.

## Hermeticity

Tests must never read or write the developer's real config:

- `test/helpers/run.js` builds child envs rooted in a `mkdtemp` dir: HOME, all
  XDG roots, and `OPENCODE_CONFIG_DIR` point inside the root,
  `OPENCODE_GO_MOCK=1`, credentials are stripped, inherited behavior toggles
  (`OPENCODE_GO_DISPLAY/SIDEBAR/STATUSLINE`) and opencode override vars
  (`OPENCODE_CONFIG`, `OPENCODE_CONFIG_CONTENT`, `OPENCODE_TUI_CONFIG`,
  `OPENCODE_PERMISSION`, `OPENCODE_DB`, `OPENCODE_PLUGIN_META_FILE`) are
  removed, and hermetic keys are re-checked against the root. The live tests
  opt keys back in via `allowSecrets` (never a default).
- `test/helpers/tmp.js` owns disposable fixtures; callers clean up.
- `test/helpers/tui.js` drives the real TUI with a private tmux socket under
  the tmp root (`TMUX_TMPDIR`), 200x50, and captures plain text with
  `capture-pane -p`; models come from `<binary> models opencode-go` at runtime.
- The plugin-contract suite redirects HOME/XDG before importing `dist/*` and
  fails loudly if `CONFIG_DIR` / auth paths escape the tmp root.
- The container-only load checks (`test/e2e/{opencode,kilo}-load.test.js`) are
  the exception: they run only when compose sets `OC_GO_TEST_CONTAINER=1`,
  install through the real `oc-go-usage-display-init` CLI, and use the
  disposable container HOME (`~/.config/{opencode,kilo}`) on purpose — the
  container is the isolation boundary there.
- Hand checks must do the same (tmp HOME/XDG or the container). Never run
  `bin/*` against the default `~/.config/opencode` or `~/.config/kilo`.

## Dev install (`install-dev.sh`)

`./install-dev.sh` installs the latest successful `develop` dev tarball.
Requires an authenticated `gh`, plus `bun`.

Flow:

1. resolve the latest successful `dev-build.yml` run on `develop`
   (`gh run list --branch develop --workflow dev-build.yml --status success
   --limit 1`; override with `--branch`, `--workflow`, or `--run-id`),
2. download the `dev-tgz` artifact into `./tmp-dev` (override with `--dir`),
3. sanity-check the tarball (`dist/index.js` and the init bin are present),
4. fail closed: `scripts/dev-config-snapshot.sh save` snapshots every config
   path an install can write (v1, v2 and both legacy flat layouts) before any
   mutation,
5. `bun install --no-save file:<tgz>` then `oc-go-usage-display-init --copy`
   (plus best-effort `show --json` and `status`),
6. print the restore command and the published fallback.

Snapshot paths (relative to the opencode config dir): `opencode.jsonc`,
`opencode.json`, `tui.json`, `cli.json`, `plugins/oc-go-usage-display.ts`,
`plugins/oc-go-usage-display.tsx`,
`plugins/oc-go-usage-display-v1/oc-go-usage-display.ts`,
`plugins/oc-go-usage-display-v1/oc-go-usage-display.tsx`,
`plugins/oc-go-usage-display.v2.ts`, `plugins/oc-go-usage-display.v2.tui.ts`,
`plugins/oc-go-usage-display/index.ts`, `plugins/oc-go-usage-display/tui.ts`,
`oc-go-usage-display.json`, `oc-go-usage-display-cache.json`. The flat plugin
paths are snapshot entries only: they are the pre-split layouts, and a restore
still has to put them back if that is what the machine had. The Kilo root is
snapshotted too when `--kilo-config-dir` is passed (or `KILO_CONFIG_DIR` is
set; `install-dev.sh` always passes the resolved kilo dir): `kilo.json`,
`tui.json`, `plugins/oc-go-usage-display.kilo.ts`,
`plugins/oc-go-usage-display.kilo.tsx`, recorded as `kilo/<path>` manifest
entries. Manifests written before kilo entries existed restore unchanged.

There is **no auto-restore** — run it yourself when done:

```sh
scripts/dev-config-snapshot.sh restore --backup-dir <snapshot path>
# add --config-dir <path> for a project-scoped install, and
# --kilo-config-dir <path> when the snapshot has kilo entries (install-dev.sh
# prints the resolved kilo dir in its restore command)
```

`restore` copies `present` entries back with their original type/mode and
deletes `absent` entries only if they were created since the snapshot; unsafe
paths are refused. Backups default to
`${TMPDIR:-/tmp}/oc-go-usage-display-backup/<timestamp>-<pid>`
(`--backup-dir` overrides; `--snapshot` aliases it). Fall back to the published
package with
`bunx -p oc-go-usage-display oc-go-usage-display-init --copy --config-dir <path>`

Flags: `--dry-run` (download + sanity check only), `--branch` (default
`develop`), `--workflow` (default `dev-build.yml`), `--run-id`, `--dir`,
`--force` / `--clean` (replace a non-empty download dir), `--target`,
`--sidebar=0/1`, `--statusline=0/1`, `--config-dir`, `--kilo-config-dir`,
`--backup-dir`. The npm-init surface also takes `--target` and `--kilo-config-dir` (Kilo
entries are absolute paths: Kilo does not resolve `./...` against its config dir).

## The init host prompt

`init` (and `update`, which shares the selection) never decides a host for a
human: on a TTY with no `--target` / `--config-dir` it lists **both** hosts and
asks, even when only one has a binary on PATH. A host with no binary on PATH is
struck through (SGR 9, TTY only, `NO_COLOR` honoured) and left out of the
default, but stays selectable by number — pre-installing config for an app you
have not installed yet is legitimate. Enter takes the default, which falls back
to both hosts when nothing is on PATH.

Piped/CI/agent runs install into every host without prompting and without reading
stdin, so there is no hang; `--target` / `--config-dir` take the same short-cut
on a TTY. Unknown flags and unknown positionals are rejected (`init status` used
to be a full install), and `--help` prints the accepted flags instead of
installing.

The pure half of this is `bin/cli-core.js` (no imports, unit-tested in
`test/unit/init-targets.test.js`); `bin/lib.js` adds PATH/filesystem/stdin. The
CLI-level behaviour is pinned in `test/integration/install-cli.test.js`, which
uses a pty (`script`) for the interactive paths and a timeout for the no-hang
guarantee.
