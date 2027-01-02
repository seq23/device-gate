# Add a gate to a new app

For an Expo app with an iOS build (`npx expo prebuild` makes `ios/<Name>.xcworkspace`). Every path below is from the
folder that holds the app's `package.json` (`app-dir`; `.` when the app is the repo root). For a monorepo whose
`package-lock.json` lives at the repo root while the mobile app lives in `apps/mobile`, set `install-dir: '.'` and
`app-dir: 'apps/mobile'`.

## 1. Pin the harness

```sh
npm install --save-dev "github:seq23/device-gate#v1.7.1" tsx
```

`package-lock.json` now holds the exact sha. Use a tag, never a branch.

## 2. The gate folder: `scripts/device-gate/`

**`checks.ts`**: one check per journey a person walks. Each starts from a clean install and ends on what a person sees.

```ts
import { type Check, type Ctx, type Layout, fail, miss, want, waitScreen } from '@seq23/device-gate';

/** The tab bar's labels as iOS reads them (omit LAYOUT if the app has no tab bar). */
export const LAYOUT: Layout = { tabs: ['Home', 'Plan', 'More'] };

function open(c: Ctx) { c.sim.freshInstall(c.app); c.sim.launch(); waitScreen(c, 'Start my plan ›', 'Home', 90_000); }

export const CHECKS: Record<string, Check> = {
  'first-open': { min: 4, run: c => {
    open(c);
    want(c, 'Your wedding date', 'Home');   // a miss: noted, the walk goes on
    c.ui.tap('Start my plan ›');            // a target that cannot be tapped = not-run, never a fail
    waitScreen(c, 'Step 1 of 6', 'the plan'); // a stop: the next step needs it
    return 'Home and the plan opened';
  } },
};
```

Rules the review holds you to:
- What a check expects comes from the app's own modules (its products, its questions), never a copy.
- `want`/`miss`/`absent` for anything the walk can go on from, so one run reports every miss; `see`/`waitScreen`/
  `fail` only where the next step needs it.
- `min` is the fewest taps, typed boxes and things seen a real walk takes. A pass under it is not-run (Rule 0).
- Throw `AppFail` (or `fail()`) only when the app did the wrong thing; `TestError` when the robot could not.
- When `gate-build-env` is set, two Release `.app` builds are built: `c.app` / `c.storeApp` (the clean store build) and
  `c.gateApp` (the second build with `gate-build-env` applied).

**`groups.json`**: every check in exactly one group; one group = one Simulator job (5 run at once).

```json
{ "_why": "checks per Simulator", "A": ["first-open", "settings-and-delete"], "B": ["plan-builder"] }
```

**`mutations/<name>.patch`**: one per way the app can break, from the repo root (`git diff` output), with a header.
Every check must be named by at least one patch. Optional headers: `# build: store` (build under clean store env) and
`# expect: <substring>` (the failing check's `why` must mention `<substring>`). Lint refuses any other `# word:` line above the diff.

```
# check: first-open
# breaks: Home never shows the wedding date
diff --git a/src/home.tsx b/src/home.tsx
...
```

Check it all before any macOS runner: `npx tsx node_modules/@seq23/device-gate/src/cli.ts lint --dir "$PWD/scripts/device-gate"`.

## 3. The caller workflow: `.github/workflows/device-gate.yml`

The gate runs **nightly on `main`** (`schedule`), **by hand** (`workflow_dispatch`), and on **mutation branches**
(`push` to `device-gate/mutate**`) — **never** on `pull_request` or `push` to `main`.

```yaml
name: Device gate (Simulator)
on:
  schedule:
    - cron: '0 8 * * *'   # 02:00 CST / 03:00 CDT
  workflow_dispatch:
    inputs:
      mutate: { description: 'none, all, or patch names', default: none, type: string }
      group: { description: 'all, or group names', default: all, type: string }
  push:
    branches: ['device-gate/mutate**']
permissions:
  contents: read
  actions: read
concurrency:
  group: device-gate-${{ github.ref }}
  cancel-in-progress: true
jobs:
  gate:
    uses: seq23/device-gate/.github/workflows/gate.yml@<sha of v1.7.1>   # v1.7.1
    with:
      app-name: DreamWedding
      build-paths: src app assets package.json package-lock.json app.json
      mutate: ${{ github.event.inputs.mutate || (startsWith(github.ref_name, 'device-gate/mutate') && 'all') || 'none' }}
      group: ${{ github.event.inputs.group || 'all' }}
```

- `build-paths`: every file the app is built from, and nothing else (a change to `checks.ts` must not rebuild).
- `install-dir`: set to `.` when `package-lock.json` is at the repo root and `app-dir` is a subdirectory.
- `gate-build-env`, `before-prebuild`, `before-build`, `before-gate-build`, `verify-builds`: optional build hooks for apps
  that build a second gate `.app` alongside the clean store `.app`.
- `encrypt-artifacts: true` + `secrets: { gate-test-key: ${{ secrets.REVENUECAT_TEST_STORE_KEY }} }`: encrypts cached and
  uploaded `.app` archives and redacts the secret from evidence files when a test key is embedded in the gate build.
- The workflow file must be on main before `workflow_dispatch` works; until then the mutation proof runs from a push to
  a `device-gate/mutate*` branch.
- macOS runners are shared by every app's gate: start only the runs you need and cancel your own superseded ones.

## 4. Prove it

1. A real run, every group green. Read `checks.tsv` from EVERY group (the artifacts `device-gate-group-<g>`), never
   only the first red.
2. A mutation run (`device-gate/mutate*` push, or `mutate=all`): every job `MUTATION CAUGHT`.
3. In the PR: the run ids, `## Mutation proof` with one row per patch.

## Upgrading

Bump the tag in `package.json` (`npm install --save-dev "github:seq23/device-gate#vX.Y.Z"`) and the `uses:` sha in
the same commit. Out of step = `NAMED STOP [GATE_HARNESS_MISMATCH]` before any macOS runner starts.
