// The `device` input, run for real: the boot step's own shell, with a stub `xcrun` standing in for the runner.
// An app rejected on an iPad is only proven on an iPad, so a named device must never quietly become an iPhone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const wf = readFileSync(join(__dirname, '..', '.github', 'workflows', 'gate.yml'), 'utf8');

/** The boot step's shell, up to the line that stops when no Simulator was picked; it then prints the one it picked. */
function pickScript(): string {
  const step = wf.slice(wf.indexOf('- name: Boot the Simulator'));
  const lines = step.slice(step.indexOf('run: |\n') + 'run: |\n'.length).split('\n');
  const end = lines.findIndex((l) => l.trim().startsWith('[ -n "$udid" ]'));
  assert.ok(end > 0, 'the boot step stops when it picked nothing');
  return [...lines.slice(0, end + 1).map((l) => l.replace(/^ {10}/, '')), 'echo "UDID=$udid"'].join('\n');
}

const STUB = `#!/bin/bash
case "$2 $3" in
  "list devicetypes") echo '{"devicetypes":[{"name":"iPhone 17","identifier":"t.iphone17"},{"name":"iPad Air 11-inch (M2)","identifier":"t.air.m2"},{"name":"iPad Air 11-inch (M3)","identifier":"t.air.m3"},{"name":"iPad Air 13-inch (M3)","identifier":"t.air13"}]}' ;;
  "list runtimes") echo '{"runtimes":[{"isAvailable":true,"platform":"iOS","version":"18.5","identifier":"r.ios18"},{"isAvailable":true,"platform":"iOS","version":"26.2","identifier":"r.ios26"}]}' ;;
  "list devices") echo '{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-26-2":[{"name":"iPhone 17","udid":"IPHONE-UDID"}]}}' ;;
  *) [ "$2" = create ] && echo "CREATED:$4:$5" ;;
esac
`;

function pick(device: string): { status: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), 'dg-device-'));
  try {
    writeFileSync(join(dir, 'xcrun'), STUB);
    chmodSync(join(dir, 'xcrun'), 0o755);
    const r = spawnSync('bash', ['-eo', 'pipefail', '-c', pickScript()], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, DEVICE: device } });
    return { status: r.status, out: r.stdout + r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the device input is declared, empty by default', () => {
  assert.match(wf, /\n      device:\n        description: [^\n]+\n        type: string\n        default: ''\n/);
  assert.match(wf, /DEVICE: \$\{\{ inputs\.device \}\}/);
});

test('no device named: the iPhone, as before', () => {
  assert.match(pick('').out, /^UDID=IPHONE-UDID$/m);
});

test('a named iPad is made on the newest iOS, never swapped for the iPhone', () => {
  const r = pick('iPad Air 11-inch');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /^UDID=CREATED:t\.air\.m3:r\.ios26$/m);
});

test('a device this runner cannot make is a named stop, never an iPhone instead', () => {
  const r = pick('iPad Air 99-inch');
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /GATE_NO_SIMULATOR/);
  assert.doesNotMatch(r.out, /UDID=/);
});
