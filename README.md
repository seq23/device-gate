# device-gate

The shared iPhone gate. It builds an app's real iPhone app from a commit, opens it on an iPhone Simulator on a free
GitHub macOS runner, and has a robot tap through it the way a person would, one check per journey. Every check runs,
whatever the others did, and each one saves a screen video, a screenshot, the screen tree and the device log.

One copy of the robot for every app: an app keeps only what is its own.

| Here (shared) | In each app |
| --- | --- |
| `src/sim.ts` Simulator hands: install, wipe, launch, links, the app's files, video | `checks.ts`: its checks (`CHECKS`) and its tab bar (`LAYOUT`) |
| `src/ui.ts` eyes and finger: read the screen with AXe, tap only where a tap lands, type | `groups.json`: which checks share a Simulator |
| `src/steps.ts` steps for checks: `want`/`miss`/`absent` (noted, walk goes on), `see`/`waitScreen`/`fail` (stop), OCR of system sheets, PDF text | `mutations/*.patch`: each breaks the app for the checks its `# check:` line names |
| `src/gate.ts` the runner: tries, collected misses, Rule 0, crash = fail, mutation caught | a caller workflow of ~20 lines |
| `src/result.mjs` one result from every group's `checks.tsv` | |
| `.github/workflows/gate.yml` plan → build → one job per group or mutation → merge, AXe pinned by version and sha256 | |

## What a result means

- `pass`: the journey was walked (at least its `min` steps), with a video and a screenshot on disk, and nothing missed.
- `fail`: the app did the wrong thing (an `AppFail`, any `miss`, or a crash). A fail is tried again on a clean
  install; failing twice is a SUSPECTED APP BUG. A pass after a fail is still a fail (unstable).
- `not-run`: the robot or the Simulator could not do its part. Never a pass.
- Every install (`sim.install`, so every `freshInstall`) waits until the Simulator's log shows iOS finished
  processing it (searchd "Apps changed" or appleaccountd "App Install Observer" naming the app), up to 240 s; none
  by then is `NAMED STOP [SIMULATOR_NOT_SETTLED]`, a not-run try, never blamed on the app.
- A mutation is caught only when at least one try of its check failed and no try passed.
- Rule 0: no check, no group, an empty group, no mutation, a check no mutation names, a run with no `checks.tsv` row,
  or a group that uploaded nothing is red, never green.

## Use it

[docs/add-a-gate.md](docs/add-a-gate.md): add a gate to a new app.

Tests (Linux, no Simulator): `npm ci && npm test`.

## Releases

A release is a tag `vX.Y.Z` equal to `package.json`'s version and the workflow's `HARNESS_VERSION` (a test holds
them equal). Apps pin both: the workflow by sha, the code by tag in `package.json` (its lockfile holds the sha).
