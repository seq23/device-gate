// The install settle wait (src/sim.ts) on Linux (no Simulator): after an install, no check starts until the
// Simulator's log shows iOS finished processing it; no signal in time is a named stop (not-run), never a pass and
// never an app failure (approvalprep #248, gate run 48612198957).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attempt } from '../src/gate';
import { Sim, TestError, settleSignals, waitInstallSettled } from '../src/sim';

const ID = 'com.example.app';
/** A `log show --style ndjson` line at `ms`, written with a -0600 offset as the Simulator writes it. */
const entry = (ms: number, proc: string, msg: string) => {
  const local = new Date(ms - 6 * 3600_000).toISOString().replace('T', ' ').replace('Z', '');
  return JSON.stringify({ timestamp: `${local}000-0600`, processImagePath: `/usr/libexec/${proc}`, eventMessage: msg });
};
const SEARCHD = (ms: number, id = ID) => entry(ms, 'searchd', `Apps changed: (\n    "${id}"\n)`);
const ACCOUNT = (ms: number, id = ID) => entry(ms, 'appleaccountd', `Dataclass App Install Observer - Ignoring ["${id}"]`);

test('only a searchd or appleaccountd install line naming this app, logged after the install, is a settle signal', () => {
  const t = Date.parse('2026-12-10T23:10:51Z');
  assert.deepEqual(settleSignals(SEARCHD(t + 192_000), ID, t), ['searchd 192 s after the install']);
  assert.deepEqual(settleSignals(ACCOUNT(t), ID, t), ['appleaccountd 0 s after the install']); // the boundary itself counts
  assert.deepEqual(settleSignals([
    ACCOUNT(t - 1), // the uninstall's own line, before the install: not this install
    SEARCHD(t + 5_000, 'com.other.app'), // another app
    entry(t + 5_000, 'lsd', `Sending applicationsDidInstall: for ( ${ID} )`), // other daemons are still working
    entry(t + 5_000, 'searchd', `Indexing ${ID}`), // searchd, but not the "Apps changed" line
    JSON.stringify({ timestamp: 'garbled', processImagePath: '/usr/libexec/searchd', eventMessage: `Apps changed: ${ID}` }), // no readable time
    'Timestamp               Thread     Type        Activity', 'not json',
  ].join('\n'), ID, t), []);
});

test('the wait polls until iOS has processed the install, then lets the check start', () => {
  let clock = 1_000_000, reads = 0;
  const installed = clock;
  const msg = waitInstallSettled({ bundleId: ID, installed, now: () => clock, wait: ms => { clock += ms; },
    read: () => { reads++; return { status: 0, out: clock - installed >= 30_000 ? [ACCOUNT(installed - 5_000), SEARCHD(clock - 500)].join('\n') : ACCOUNT(installed - 5_000), err: '' }; } });
  assert.match(msg, /^install settled: searchd 3\d s after the install$/);
  assert.equal(reads, 16); // 0, 2, ... 30 s: it waited for the signal and stopped at the first one
});

test('no signal by the deadline is the named stop SIMULATOR_NOT_SETTLED: not-run, never a pass or an app failure', () => {
  let clock = 0;
  const run = () => waitInstallSettled({ bundleId: ID, installed: 0, deadline: 90_000, now: () => clock, wait: ms => { clock += ms; },
    read: () => ({ status: 0, out: SEARCHD(500, 'com.other.app'), err: '' }) });
  assert.throws(run, (e: Error) => e instanceof TestError && /NAMED STOP \[SIMULATOR_NOT_SETTLED\].*com\.example\.app 90 s after it/.test(e.message));
  assert.ok(clock >= 90_000 && clock < 95_000, `stopped at ${clock} ms: bounded by the deadline`);
  clock = 0;
  const a = attempt(() => { run(); return 'walked'; }, []);
  assert.equal(a.result, 'not-run');
  assert.match(a.why, /^test error: NAMED STOP \[SIMULATOR_NOT_SETTLED\]/);
});

test('a log that cannot be read is never taken as settled: the stop names the read error', () => {
  let clock = 0;
  assert.throws(() => waitInstallSettled({ bundleId: ID, installed: 0, deadline: 10_000, now: () => clock, wait: ms => { clock += ms; },
    read: () => ({ status: 1, out: SEARCHD(500), err: 'Unable to boot the log store' }) }),
  /SIMULATOR_NOT_SETTLED.*the log could not be read: Unable to boot the log store/);
});

test('the real path: Sim.install runs simctl install, then waits on the Simulator log before it returns', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dg-settle-')), bin = join(dir, 'bin'), app = join(dir, 'Example.app'), calls = join(dir, 'calls');
  mkdirSync(bin); mkdirSync(app); writeFileSync(calls, '');
  // A fake xcrun: records each call; `log show` prints no signal on its first two reads, then searchd's line, dated now.
  writeFileSync(join(bin, 'xcrun'), `#!/bin/sh
echo "$*" >> "${calls}"
case "$*" in *"log show"*)
  n=$(grep -c "log show" "${calls}")
  [ "$n" -ge 3 ] && printf '{"timestamp":"%s","processImagePath":"/usr/libexec/searchd","eventMessage":"Apps changed: ( ${ID} )"}\\n' "$(date '+%Y-%m-%d %H:%M:%S.000000%z')"
esac
exit 0
`);
  chmodSync(join(bin, 'xcrun'), 0o755);
  const path = process.env.PATH, logged: string[] = [];
  process.env.PATH = `${bin}:${path}`;
  try { new Sim('UDID-1', { bundleId: ID, process: 'Example' }, s => logged.push(s)).install(app); }
  finally { process.env.PATH = path; }
  const lines = readFileSync(calls, 'utf8').trim().split('\n');
  assert.match(lines[0]!, /^simctl install UDID-1 .*Example\.app$/);
  assert.equal(lines.filter(l => l.includes('log show')).length, 3);
  assert.match(lines[1]!, /simctl spawn UDID-1 log show --style ndjson --last \d+s --predicate .*com\.example\.app/);
  assert.match(logged.join('\n'), /install settled: searchd/);
});
