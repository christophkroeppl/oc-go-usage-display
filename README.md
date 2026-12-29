# oc-go-usage-display

[![npm version](https://img.shields.io/npm/v/oc-go-usage-display.svg)](https://www.npmjs.com/package/oc-go-usage-display)

OpenCode Go subscription usage for [opencode](https://opencode.ai) (v1 and v2) and Kilo:

| Target | Bundled entry | Surface |
| ------ | ------------- | ------- |
| server | `dist/plugins/oc-go-usage-display.ts` | `go_usage` tool (`Go 5h 42% (reset 3h12m) \| 7d 15% \| 30d 61%`) |
| tui | `dist/plugins/oc-go-usage-display.tsx` | `Go Usage` sidebar + `session_prompt_right` statusline (opencode) |
| server (v2) | `dist/plugins/oc-go-usage-display.v2.ts` | `go_usage` tool for opencode v2; reads the same auth store |
| tui (v2) | `dist/plugins/oc-go-usage-display.v2.tui.ts` | `Go Usage` sidebar + `prompt.footer.status` statusline (opencode v2) |
| server (kilo) | `dist/plugins/oc-go-usage-display.kilo.ts` | `go_usage` tool for Kilo; reads Kilo's own auth store |
| tui (kilo) | `dist/plugins/oc-go-usage-display.kilo.tsx` | same TUI surfaces for Kilo |

`shared.ts` is inlined at build time. Requires Node >= 22 and opencode >= 1.19 (or
opencode >= 2.1 for the v2 target). All six bundles ship in the one npm package
and one version; the build fails if any host's bundle is missing.


![Go Usage sidebar and statusline](docs/screenshot.png)

## Install

| Mode | Command |
| ---- | ------- |
| Persistent (recommended) | `bun add oc-go-usage-display && bunx oc-go-usage-display-init --copy` |
| One-shot (bunx) | `bunx -p oc-go-usage-display oc-go-usage-display-init --copy` |
| Project scope | `bunx -p oc-go-usage-display oc-go-usage-display-init --copy --config-dir .opencode` |

`--copy` is the default and self-contained; `--symlink` is dev-only (rebuild +
restart). Restart opencode afterwards. Every command here is unversioned on
purpose, so none of them goes stale. If you need a reproducible install, keep
the resolved version in your own `package-lock.json` instead of pinning one
here.

Alternative — no files copied: declare the package and let opencode resolve it
at startup (add `@<version>` to pin it):

```jsonc
// opencode.jsonc — server target (go_usage tool)
{ "plugin": ["oc-go-usage-display"] }
// tui.json — TUI target (sidebar + statusline)
{ "plugin": [["oc-go-usage-display", { "sidebar": true, "statusline": true }]] }
```

From a checkout: `./install.sh` (copy install; add `--target kilo` for Kilo),
`./install.sh --symlink` (dev-only), `./install-dev.sh` (latest `develop`
dev-tgz + config snapshot; there is no auto-restore — it prints the restore
command).

### Kilo

Kilo is a separate target: `bunx oc-go-usage-display-init --target kilo` copies
`oc-go-usage-display.kilo.{ts,tsx}` into `$KILO_CONFIG_DIR` /
`$XDG_CONFIG_HOME/kilo` / `~/.config/kilo` and registers `kilo.json` +
`tui.json`. Kilo's `tui.json` rejects `sidebar`/`statusline`, so its entry is a
plain plugin spec (both surfaces default on), and Kilo does not resolve
`./...` against its config dir, so the entries are absolute paths to the
installed copies.

### opencode v2

`--target opencode-v2` installs one discovered plugin package into the config
dir it shares with opencode v1:

```text
~/.config/opencode/
├── opencode.jsonc                  # "plugins": ["/home/you/.config/opencode/plugins/oc-go-usage-display"]
└── plugins/oc-go-usage-display/
    ├── index.ts                    # go_usage tool
    └── tui.ts                      # sidebar + statusline
```

v2 discovers `<config>/plugins/` on its own, but a headless `serve` only loads
what it is told, so the installer also names the package directory in the
existing server config's `plugins` (`opencode.jsonc`, or `opencode.json` when
that is the only one present; a fresh install creates `opencode.jsonc`). The
path is absolute, like Kilo's, because v2
resolves a relative spec as a package name rather than against its config dir.
Both halves live in one directory because v2 resolves `server`/`tui` entrypoints
from a package directory; a flat `.tsx` in `plugins/` is ignored silently, and a
flat TUI bundle cannot resolve the host's `solid-js`/`@opentui/*`.

The v2 install also removes the flat `oc-go-usage-display.v2.{ts,tui.ts}` files
and their `opencode.jsonc`/`opencode.json`/`cli.json`/`tui.json` entries left by
earlier builds of this target. `--sidebar`/`--statusline` do not apply: a
discovered package takes no options.

### Which host(s) get installed

Without `--target` / `--config-dir`, `init` never decides for you:

| Run | Behaviour |
| ---- | --------- |
| human on a terminal | **always** asks, even when only one host is detected. Every host is listed; a host whose binary is not on PATH is struck through and left out of the default — but still selectable by number, so you can pre-install config for an app you have not installed yet |
| piped, CI, an agent | installs into every host, prints no prompt, reads no stdin — it cannot hang |

Detection is the binary on PATH, so a leftover config dir does not make a host
look installed. In a terminal with nothing on PATH the default falls back to
every host, so a portable/source install still gets in. Pass `--target
opencode|opencode-v2|kilo|all` (or `--help`) to skip the question entirely.

Every command fails closed on an unrecognized argument: `init status` and
`init --help` are errors or usage output, never a silent install into your real
config.

## Commands

After `bun add` the names below are on PATH; from a checkout use
`bun ./bin/<bin>.js`.

| Command | What it does |
| ------- | ------------ |
| `oc-go-usage-display-init` | install + register; `--target opencode\|opencode-v2\|kilo\|all` (default: ask on a TTY, else every host) |
| `oc-go-usage-display-remove` | uninstall files + config entries (secrets untouched) |
| `oc-go-usage-display-show` | print effective install per host; `--json` for machine output |
| `oc-go-usage-display-status` | health check; exit 0 healthy, 1 with reasons |
| `oc-go-usage-display-update` | re-install + `git pull --ff-only` when a remote exists |

Flags: `--config-dir <path>` (opencode and opencode-v2; default
`$OPENCODE_CONFIG_DIR`, `$XDG_CONFIG_HOME/opencode`, or `~/.config/opencode`),
`--kilo-config-dir <path>`
(default `$KILO_CONFIG_DIR` or `~/.config/kilo`), `--target`, `--repo <path>`,
`--copy`/`--symlink`, `--sidebar=0/1`, `--statusline=0/1` (opencode v1 only;
v2's discovered package takes no options), `--json` (show), `--help` (every
command; lists exactly what it accepts).

## Display toggles

Three axes, all defaulting to on/integrated. Each is a command in the palette,
persisted per surface, and it applies to whichever sidebar mode is active. The
palette layer is opencode v1 and Kilo; the v2 entry has no commands, so its
surfaces are steered by the env vars below (a persisted `display` choice is
ignored there, since no v2 command could undo it; the shared collapse state
is still read).

The two on/off axes label themselves with the effect they will have, so the entry
always says which way it goes: `Go usage: hide statusline` becomes
`Go usage: show statusline` once the statusline is folded.

| Axis | Command | Also settable as |
| ---- | ------- | ---------------- |
| sidebar on/off | `Go usage: show sidebar panel` / `... hide sidebar panel` | `sidebar` option, `OPENCODE_OC_GO_SIDEBAR` / `KILO_OC_GO_SIDEBAR` |
| statusline on/off | `Go usage: toggle statusline` | `statusline` option, `OPENCODE_OC_GO_STATUSLINE` / `KILO_OC_GO_STATUSLINE` |
| display mode (Kilo) | `Go usage: use integrated panel` / `... use standalone panel` | `sidebar_mode` option, `KILO_OC_GO_SIDEBAR_MODE` |

The palette titles name the state the command moves you to, the way Kilo's own do
(`Show sidebar` / `Hide sidebar`), so you can read the current state off the menu
instead of having to know it.

```json
{ "plugin": [["./plugins/oc-go-usage-display-v1/oc-go-usage-display.tsx", { "sidebar": true, "statusline": true }]] }
```

Hiding the sidebar hides it in either mode; the mode decides *what* it draws, not
whether it is there. Environment variables and the legacy `display` option apply
only when the `tui.json` toggles are absent. Restart the host after changing
static config. Kilo's `tui.json` rejects the `sidebar`/`statusline` options, so
on that host the palette and the env vars are the way to set them.

Which sessions the block answers for is also the same in both modes: a session on
an `opencode-go` model. What differs is *who else* is on screen — see
[integrated mode](#kilo-sidebar-mode) below.

## What the sidebar shows

One shared implementation renders the block on both hosts; only the sidebar's
width differs (~30 cells on opencode, ~40 on Kilo), and that is what decides the
layout. Both screenshots below are real captures of the pinned hosts, taken by
`scripts/capture-shots.mjs` (mocked usage, no subscription touched).

| opencode | Kilo (integrated) |
| -------- | ----------------- |
| ![opencode sidebar](docs/sidebar-opencode.png) | ![Kilo sidebar](docs/sidebar-kilo.png) |

**opencode** — the plan as meters, with the next reset on its own line, and a
model section that starts collapsed:

```
Go Usage
 5h resets in 2h5m
 5h             ████░░░░░░ 42%
 7d             ██░░░░░░░░ 15%
 30d            ██████░░░░ 61%

▶ Top Go models (7)
  mimo 59%·qwen 25%
```

Fold the section open (the header is a disclosure control, like the host's own
`MCP` / `Models` sections) for one row per model:

```
▾ Top Go models (7)
  mimo-v2.6-p █████░ 59%
  qwen3-max   ███░░░░░ 25%
  gpt-5.1     █░░░░░░ 12%
  2.31M of 2.4M Go tokens
  161 steps · $1.51
```

A model's **weight** is its share of the Go tokens spent in this session, taken
from the host's own message store over the rendered session — the same scope as
opencode's `Context` panel next to it. It is a share of tokens: never a share of
the plan, a quota, or a price, because the plan's absolute limits are not
client-visible. Bars use the plan's threshold coloring (muted < 75% ≤ warning <
90% ≤ error), and a capped window is always the error color however low its
percent reads.

Both hosts draw the plan the same way: the next reset on one line, then three
stacked meters whose bars share a left edge and whose percents share a right
edge.

**Kilo** — `sidebar_mode` picks what the block is:

- **integrated** (default): the host's own `Token Usage` panel is retired and
  the block renders `Session Tokens` / `Models` in its place. The plan is
  drawn **once**, as the `Go Plan` meters inside the `OpenCode Go` group, and
  every Go model row carries its `Go share`. There is deliberately no separate
  `Go Usage` block saying the same three numbers again.
- **standalone**: our `Go Usage` block, and the host panel stays.

Both modes sit in the same free band of Kilo's sidebar — directly below its
`Context` panel — so switching between them applies immediately, with no
restart.

### Kilo sidebar mode

One rule, and every state follows from it: **we are the only usage block in the
sidebar exactly while we are drawing in it.**

Integrated mode retires Kilo's token-usage panel, so the two are a pair — and
that panel comes straight back whenever we stop filling the space:

| session model | integrated | standalone |
| ------------- | ---------- | ---------- |
| `opencode-go/…` | our panel (`Session Tokens` + `Models`), Kilo's retired | our `Go Usage` block *and* Kilo's panel |
| anything else | **Kilo's own `Token Usage` panel** | Kilo's own `Token Usage` panel |
| hidden sidebar, or block folded away | Kilo's own `Token Usage` panel | Kilo's own `Token Usage` panel |

So a session on another provider never loses its token readout, and folding the
block away hands the band over rather than leaving a hole. It follows the model
live: pick a different provider and the sidebar follows, with no restart.

One registry we record ourselves: we only switch Kilo's panel back on when we
were the ones who switched it off (`host_usage_panel_retired` in the plugin's
kv store). If you turned Kilo's `Token Usage` panel off yourself — in Kilo's
own plugin settings — we leave it off, in every mode, unless you turn it back
on there. The panel comes back on its own when the band stops being ours:
switching provider, folding the block, disabling the sidebar surface, or
disposing the plugin all restore it when (and only when) we retired it.

One migration exception: versions before the claim existed could retire the
panel in integrated mode with no record of who did it. So on the first run
after upgrading, an off panel with no record counts as ours — in integrated
mode only (older versions re-enabled the panel in standalone, so there an
off panel with no record is yours). If you had turned the panel off yourself
under an older version in integrated mode, it comes back on once; turn it off
again and it stays off, now recorded as your choice.

Why a non-Go session defers rather than being replaced: the integrated panel is a
**fork** of Kilo's, not an extension of it — Kilo's panel cannot be extended from
a plugin (its band has no sub-slots, and the slot registry is not reachable), so
we redraw it, and our copy has no `Terminal Bench 2.0` section and no
`Generation speed` row. Replacing a panel we cannot fully reproduce would quietly
drop whatever a newer Kilo adds. Deferring means every section a future Kilo
version introduces is on screen whenever we are not adding anything of our own.
`standalone` is always available as the way to show both.

## Auth and config

First match wins (secrets are never logged); each host reads only its own
credential store:

| # | Source | Behavior |
| - | ------ | -------- |
| 1 | `OPENCODE_OC_GO_MOCK=1` | deterministic mock snapshot (never cached) |
| 2 | `OPENCODE_OC_GO_API_KEY` | `GET https://opencode.ai/zen/go/v1/usage` with `Authorization: Bearer <key>` |
| 3 | provider `auth.json` | same Bearer path; `opencode-go` key, else `opencode`. opencode: `$XDG_DATA_HOME/opencode/auth.json` (`~/.local/share/opencode/auth.json`), then `~/.config/opencode/auth.json`. Kilo: the same files under `kilo` (`$KILO_CONFIG_DIR` / `$XDG_CONFIG_HOME/kilo`) |
| 4 | workspace + cookie | scrape `GET https://opencode.ai/workspace/{workspaceId}/go` with the `auth` cookie; file config from the host's config dir |
| 5 | none | unavailable snapshot (`not configured (set OPENCODE_OC_GO_API_KEY)`) |

File config (`oc-go-usage-display.json` in the host's config dir, e.g.
`~/.config/opencode` or `~/.config/kilo`):

```jsonc
{ "workspaceId": "...", "authCookie": "..." }
```

Successful snapshots cache 60s (memory + `oc-go-usage-display-cache.json` in
the host's config dir); failures are never cached. ### Environment variables

Every variable this plugin reads is **scoped to the coding agent that reads it**,
so one shell can drive the two hosts independently:

| Suffix | opencode | Kilo |
| ------ | -------- | ---- |
| `API_KEY` | `OPENCODE_OC_GO_API_KEY` | `KILO_OC_GO_API_KEY` |
| `WORKSPACE_ID` | `OPENCODE_OC_GO_WORKSPACE_ID` | `KILO_OC_GO_WORKSPACE_ID` |
| `AUTH_COOKIE` | `OPENCODE_OC_GO_AUTH_COOKIE` | `KILO_OC_GO_AUTH_COOKIE` |
| `MOCK` | `OPENCODE_OC_GO_MOCK` | `KILO_OC_GO_MOCK` |
| `SIDEBAR` | `OPENCODE_OC_GO_SIDEBAR` | `KILO_OC_GO_SIDEBAR` |
| `STATUSLINE` | `OPENCODE_OC_GO_STATUSLINE` | `KILO_OC_GO_STATUSLINE` |
| `DISPLAY` (legacy) | `OPENCODE_OC_GO_DISPLAY` | `KILO_OC_GO_DISPLAY` |
| `SIDEBAR_MODE` | `OPENCODE_OC_GO_SIDEBAR_MODE` | `KILO_OC_GO_SIDEBAR_MODE` |

A Kilo build only reads `KILO_OC_GO_*`, so an `OPENCODE_OC_GO_*` name can never
steer it — the two hosts keep separate auth stores and config dirs for the same
reason.

```sh
# a different surface selection per host, from one shell
OPENCODE_OC_GO_SIDEBAR=1 KILO_OC_GO_SIDEBAR=0 opencode
```

The pre-2.0 unscoped `OPENCODE_GO_*` spelling is **no longer read**. It was
removed rather than deprecated: a fallback would keep one shared variable steering
both hosts after the split, which is the exact ambiguity the prefixes exist to
remove. If you configured credentials through it, move them to the host-scoped
name you actually run.

`OPENCODE_CONFIG_DIR` / `KILO_CONFIG_DIR` are read by the install CLIs, not by
the plugin entry modules.

## Development

```sh
bun install
bun run build     # tsc -> dist/ + esbuild -> dist/plugins/* (every host)
bun run check     # typecheck only
```

`bun run build` fails unless all six bundles exist, are self-contained and
export only the default module (`scripts/verify-bundles.mjs`); packed tarballs
can be checked with `node scripts/verify-tarball.mjs <file.tgz>`.

To refresh the README screenshots (boots both hosts in tmux, writes the panes
with their colors intact to `tmp/`):

```sh
docker compose run --rm -v "$PWD":/workspaces/oc-go-usage-display -v "$PWD/tmp:/out" \
  test bun scripts/capture-shots.mjs
```

| Test command | Tier |
| ------------ | ---- |
| `bun run test` | build + READONLY unit tier (host/CI) |
| `bun run test:unit` | helper tests + the sidebar band matrix + the live usage **shape** check — the one place an API key is used (a single GET; skips without `OPENCODE_OC_GO_API_KEY`) |
| `bun run test:docker` | authoritative gate: integration + e2e, incl. the real opencode (v1 and v2)/kilo TUI display checks, the v2 load inventory, the per-model mix rendered against a local fake provider, and the Kilo sidebar band across Go and non-Go sessions |
| `bun run test:integration` / `bun run test:e2e` | container-only tiers |

Unit tests are readonly by construction (`scripts/check-unit-purity.mjs` rejects
fs writes, tmp usage, child processes and sockets). Integration and e2e run only
inside the container image; host-runnable tests redirect HOME/XDG and force
`OPENCODE_OC_GO_MOCK=1`, so they never touch the real `~/.config/opencode`.

**The Kilo sidebar has one decision table**, shared by three tiers so they cannot
disagree: `test/helpers/sidebar-matrix.js` lists all 24 states (sidebar on/off ×
folded × mode × the session's provider) and what the sidebar owes the host in
each. The unit tier pins the table (`test/unit/sidebar-band.test.js`), the
integration tier drives the host-panel switch for every rung against a stub, and
the e2e boots the real TUI on the two rungs where only the rendered result counts
(`test/e2e/tui-band-kilo.test.js`): a non-Go session must show Kilo's own panel,
and a mixed-provider session must show ours.

**The API key buys one thing:** a shape check that the live usage payload is
still what we parse. Every TUI display test runs on the mock instead, because it
asserts layout, which does not need live numbers — so the container gate is
hermetic and needs no secret at all.

## CI

| Workflow | Trigger | Jobs |
| -------- | ------- | ---- |
| `test.yml` | push, PR, weekly (Mon 06:00 UTC) | `unit` always; `container-e2e` (Docker gate) only on `main` pushes, the schedule, and non-draft PRs |
| `bump-deps.yml` | weekly (Mon 12:30 UTC), every `develop` push, manual | `bun update` within the declared ranges, the Dockerfile host pins moved with the SDKs, the Docker gate on the bumped tree, then the commit — nothing is committed unless the gate is green |
| `dev-build.yml` | push to `develop` | `dev-tgz` artifact (90 days), used by `install-dev.sh` |
| `publish.yml` | push to `main` | gate -> release-please Release PR -> OIDC provenance publish; the release carries the tarball, all six plugin bundles and `SHA256SUMS`, and the registry tarball is re-verified after publish |

Releases are cut by [release-please](https://github.com/googleapis/release-please):
merging `develop` into `main` opens/updates a `chore(main): release X.Y.Z` PR
(`feat` -> minor, `fix` -> patch, breaking change -> major; `chore`/`docs`/`ci`/
`test`/`refactor`/`style`/`build`/`perf` never cut a release on their own).
Merging that PR tags `vX.Y.Z`, creates the GitHub release, and publishes to npm
after the containerized gate. To force a version, add a `Release-As: X.Y.Z`
footer to a commit merged to `main`.

## Troubleshooting

- **Plugin didn't load**: check `bunx oc-go-usage-display-show` / `status`, then
  restart the host (`opencode debug config` shows the resolved plugin list;
  `opencode --pure` skips plugins, so it is not a valid check). For v2,
  `opencode-v2 serve` exposes the inventory at `GET /api/plugin`, but it is
  empty until a location's plugins finish activating; the TUI needs a session
  before the sidebar paints.
- **No API key or subscription**: surfaces show `Go n/a (…)`; set
  `OPENCODE_OC_GO_API_KEY` or `KILO_OC_GO_API_KEY` for the host you are
  running, sign in through the
  `opencode-go` provider in the host you are running, or configure workspace +
  cookie. Each host reads only its own `auth.json`, so a Kilo login does not
  feed the opencode plugin and vice versa.
- **Kilo only**: `bunx oc-go-usage-display-init --target kilo`; Kilo ignores
  `sidebar`/`statusline` options, so toggle surfaces with the command palette
  instead.
- **opencode v2 only**: `bunx oc-go-usage-display-init --target opencode-v2`.
  The installer owns `plugins/oc-go-usage-display/`; do not put the v1 flat
  bundles back beside it, or the host will load two copies of the same id.
- **Stale copy install**: copy installs never auto-update; re-run
  `bunx oc-go-usage-display-init --copy` and restart.

## Uninstall

```sh
bunx oc-go-usage-display-remove
bun remove oc-go-usage-display
```

Removes the plugin files (including v2's discovered package directory) and the
server + `tui.json`/`plugins` entries from every installed host (`--target` or
`--config-dir`/`--kilo-config-dir` narrows it). Secrets are never touched: env
vars, `auth.json`, and `oc-go-usage-display.json` stay in place.

On Kilo, uninstalling while integrated mode has retired the host's
`Token Usage` panel leaves that panel off unless Kilo runs the plugin's
dispose path first. If it stays off, re-enable it yourself in Kilo's plugin
settings (`internal:kilo-sidebar-usage`) — or delete its `plugin_enabled`
entry from `tui.json`.
