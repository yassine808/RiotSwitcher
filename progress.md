# Progress — RiotSwitcher

## Plan
- [x] Clear all SonarCloud issues and pass the quality gate
- [x] Feed coverage reports and the app version to Sonar
- [x] Bump to 3.3.1 so the new-code window moves off the whole repo
- [x] Apply the performance optimizations (backend, main process, renderer)
- [ ] Run the full gate, push, and confirm the Sonar scan stays green

## Log

### 2026-12-09 — SonarCloud clean
- Goal: 0 open issues, passing quality gate.
- Done: fixed 21 issues across scripts, CI and app source; wired JS/Python coverage; declared colocated Vitest files as tests; released 3.3.1 to move the `previous_version` boundary.
- Verified: `sonar list issues` -> `"total": 0`; gate `OK` with new-code coverage 85.7% (overall 53.0%), 0 bugs, 0 vulnerabilities, 0 code smells, 0 hotspots, ratings A/A/A.
- Next: performance pass with three scoped agents.

### 2026-12-09 — Performance pass (in progress)
- Goal: faster app with no UI and no behaviour change.
- Done: main-process optimizations committed as `65c1734` (single-pass stdout line parsing, tray-config overlap with page load, merged backend event listeners).
- Verified: `tsc -p tsconfig.node.json` exit 0; eslint on the three files exit 0; `window.test.ts` + `launchClose.test.ts` 19/19 passed.
- Done: renderer pass committed as `0656ca0` (memoized grid/tiles/cards, O(n) order lookups, stable reorder callback, timer cleanup); backend pass committed as `985ebba` (one process snapshot per kill-wait poll, cached loopback TLS context, regression test).
- Verified: `tsc -p tsconfig.web.json` exit 0; eslint renderer exit 0; renderer tests 71/71; prettier clean; pytest 244 passed; ruff and compileall clean; full Vitest 121/122 with only the known Windows `portableUpdate` EPERM flake (6/6 alone).
- Next: production build, push, confirm the Sonar scan keeps 0 issues and a passing gate.
