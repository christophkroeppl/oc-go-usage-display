# Changelog

## [2.2.1](https://github.com/christophkroeppl/oc-go-usage-display/compare/v2.2.0...v2.2.1) (2026-12-29)


### Bug Fixes

* **cli:** keep comments and options when editing host configs, and check every config before changing any ([f8ae7b5](https://github.com/christophkroeppl/oc-go-usage-display/commit/f8ae7b532dd988851cdaf0b93dad356c6589c4d8))
* **cli:** keep the temp copy of a private config private ([f8ae7b5](https://github.com/christophkroeppl/oc-go-usage-display/commit/f8ae7b532dd988851cdaf0b93dad356c6589c4d8))
* **cli:** make the dev install snapshot private, complete and taken from the dirs it changes ([f8ae7b5](https://github.com/christophkroeppl/oc-go-usage-display/commit/f8ae7b532dd988851cdaf0b93dad356c6589c4d8))
* **cli:** rebuild stale bundles in install.sh and after an update pull ([f8ae7b5](https://github.com/christophkroeppl/oc-go-usage-display/commit/f8ae7b532dd988851cdaf0b93dad356c6589c4d8))
* **cli:** use opencode.json when it is the only config and honor XDG_CONFIG_HOME ([f8ae7b5](https://github.com/christophkroeppl/oc-go-usage-display/commit/f8ae7b532dd988851cdaf0b93dad356c6589c4d8))
* **cli:** wait for the answer at the host prompt and cancel on EOF or Ctrl-C ([f8ae7b5](https://github.com/christophkroeppl/oc-go-usage-display/commit/f8ae7b532dd988851cdaf0b93dad356c6589c4d8))
* correct usage displays and make installs safer on every host ([#14](https://github.com/christophkroeppl/oc-go-usage-display/issues/14)) ([f8ae7b5](https://github.com/christophkroeppl/oc-go-usage-display/commit/f8ae7b532dd988851cdaf0b93dad356c6589c4d8))
* **server:** find the opencode credential in the opencode v2 key lookup ([f8ae7b5](https://github.com/christophkroeppl/oc-go-usage-display/commit/f8ae7b532dd988851cdaf0b93dad356c6589c4d8))
* **sidebar:** hand Kilo's own usage panel back when the plugin stops drawing in its place ([f8ae7b5](https://github.com/christophkroeppl/oc-go-usage-display/commit/f8ae7b532dd988851cdaf0b93dad356c6589c4d8))
* **sidebar:** keep the last good usage per session and follow live theme changes ([f8ae7b5](https://github.com/christophkroeppl/oc-go-usage-display/commit/f8ae7b532dd988851cdaf0b93dad356c6589c4d8))
* **sidebar:** show real per-model usage in opencode v2 and keep sessions apart ([f8ae7b5](https://github.com/christophkroeppl/oc-go-usage-display/commit/f8ae7b532dd988851cdaf0b93dad356c6589c4d8))
* **statusline:** update after mount instead of keeping the first reading ([f8ae7b5](https://github.com/christophkroeppl/oc-go-usage-display/commit/f8ae7b532dd988851cdaf0b93dad356c6589c4d8))

## [2.2.0](https://github.com/christophkroeppl/oc-go-usage-display/compare/v2.1.0...v2.2.0) (2026-12-29)


### Features

* **v2:** add opencode v2 server + TUI support ([4ef1e63](https://github.com/christophkroeppl/oc-go-usage-display/commit/4ef1e636f66022150f60112eea64e2f1102cac7d))

## [2.1.0](https://github.com/christophkroeppl/oc-go-usage-display/compare/v2.0.0...v2.1.0) (2026-10-02)


### Features

* **sidebar:** resolve a countdown to the hour and drop its empty units ([40185a3](https://github.com/christophkroeppl/oc-go-usage-display/commit/40185a38fb6dc09a0a20c1d69c021512f39a77e2))


### Bug Fixes

* **ci:** poll the registry before calling a release missing ([ade332d](https://github.com/christophkroeppl/oc-go-usage-display/commit/ade332d0e426cee0fdba2bce5f6cc6a32a549ebb))
* **install:** keep the optional UI peer ranges resolvable by npm ([cb6ff61](https://github.com/christophkroeppl/oc-go-usage-display/commit/cb6ff6111f4dfdb23058ed6fb616aa6f718e1b10))
* **sidebar:** give every meter one geometry at every reading ([30955d0](https://github.com/christophkroeppl/oc-go-usage-display/commit/30955d008f556f1c5e1483fd0325eab6c72bb44d))
* **sidebar:** give the share bar the same grid as the plan meters ([7ce5b5f](https://github.com/christophkroeppl/oc-go-usage-display/commit/7ce5b5fb681644e7b5de0eca83aef2cb299c38ab))

## [2.0.0](https://github.com/christophkroeppl/oc-go-usage-display/compare/v1.1.0...v2.0.0) (2026-09-30)


### ⚠ BREAKING CHANGES

* **tui:** Dev install snapshots config and prints a restore command instead of auto-restoring.

### Features

* **tui:** Go plan, model mix and one shared sidebar layer for both hosts ([889b2aa](https://github.com/christophkroeppl/oc-go-usage-display/commit/889b2aa6f95cd42fac87b3a9861b22a2a17a94f7))
