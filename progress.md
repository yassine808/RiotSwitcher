# Progress — RiotSwitcher

## Plan
- [x] Clear all SonarCloud issues and pass the quality gate
- [x] Feed coverage reports and the app version to Sonar
- [x] Bump to 3.3.1 so the new-code window moves off the whole repo
- [ ] Apply the performance optimizations (backend, main process, renderer)
- [ ] Run the full gate and commit the optimizations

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
- Next: review the backend and renderer agent diffs, run the full gate, commit.
