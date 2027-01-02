// The reusable workflow's promises, read from the file itself: the same release as the code, AXe pinned by version
// and checksum, every group and mutation runs (fail-fast off), and an empty plan or a missing checks.tsv is red.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(__dirname, '..');
const wf = readFileSync(join(root, '.github', 'workflows', 'gate.yml'), 'utf8');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };

test('the workflow and the code are one release: HARNESS_VERSION is package.json\'s version, and a mismatch stops', () => {
  assert.equal(/^\s+HARNESS_VERSION: (\S+)$/m.exec(wf)?.[1], pkg.version);
  assert.match(wf, /GATE_HARNESS_MISMATCH/);
  assert.ok(wf.includes(`# v${pkg.version}, never a branch`), 'the usage line names this release');
  const doc = readFileSync(join(root, 'docs', 'add-a-gate.md'), 'utf8');
  assert.ok(doc.includes(`device-gate#v${pkg.version}"`) && doc.includes(`<sha of v${pkg.version}>   # v${pkg.version}`), 'a new app is told to pin this release');
});

test('two calls in one run keep their own artifacts: every artifact name and merge path carries the label', () => {
  assert.match(wf, /^\s+ART: device-gate\$\{\{ inputs\.label && format\('-\{0\}', inputs\.label\) \}\}$/m);
  const names = [...wf.matchAll(/(?:upload|download)-artifact@v4\n(?:\s+if: .*\n)?\s+with:\n\s+(?:name|pattern): (.*)$/gm)].map(x => x[1]!);
  assert.ok(names.length >= 7, `artifact steps read: ${names.length}`);
  for (const n of names) assert.ok(n.startsWith('${{ env.ART }}-'), `${n} would collide with the other call`);
  assert.doesNotMatch(wf, /groups\/device-gate-/, 'the merge reads only its own call\'s groups');
});

test('AXe is pinned by version and sha256, and checked before it is unpacked', () => {
  const line = /v=(\S+) sum=([0-9a-f]+) /.exec(wf);
  assert.equal(line?.[1], '2.2.0');
  assert.equal(line?.[2]?.length, 64);
  assert.ok(wf.indexOf('shasum -a 256 -c -') < wf.indexOf('tar -xzf "$RUNNER_TEMP/axe.tar.gz"'), 'checksum first, then unpack');
  assert.doesNotMatch(wf, /brew (install|tap)/, 'never the Homebrew tap (401 on clone)');
});

test('every group and mutation runs: the matrix job never stops at the first red', () => {
  const run = wf.slice(wf.indexOf('\n  run:\n'), wf.indexOf('\n  merge:\n'));
  assert.match(run, /fail-fast: false/);
  assert.match(run, /item: \$\{\{ fromJSON\(needs\.plan\.outputs\.matrix\) \}\}/);
});

test('Rule 0 in the workflow: an empty plan, a run with no checks.tsv row, or a group that uploaded nothing is red', () => {
  assert.match(wf, /jq -e 'length > 0'.*GATE_NOTHING_TO_RUN/);
  assert.match(wf, /test -s "\$out\/checks\.tsv" \|\| \{ echo "NAMED STOP \[GATE_NO_RESULTS\]/);
  assert.match(wf, /node harness\/result\.mjs --groups harness\/groups\.json/);
  assert.match(wf, /lint --dir/);
});

test('mutation runs judge with --expect-fail; the real gate never does', () => {
  const walk = wf.slice(wf.indexOf('- name: Walk the checks'), wf.indexOf('test -s "$out/checks.tsv"'));
  const [mut, real] = walk.split('else');
  assert.match(mut!, /--expect-fail/);
  assert.doesNotMatch(real!, /--expect-fail/);
});

test('v1.1.0 generic inputs: install-dir, two builds (gate-build-env), encrypted artifacts, test key secret & redaction', () => {
  for (const input of ['install-dir', 'before-prebuild', 'before-build', 'gate-build-env', 'before-gate-build', 'verify-builds', 'encrypt-artifacts']) {
    assert.match(wf, new RegExp(`^\\s+${input}:$`, 'm'), `input ${input} declared`);
  }
  assert.match(wf, /gate-test-key:/);
  assert.match(wf, /GATE_TEST_KEY_MISSING/);
  assert.match(wf, /openssl enc -aes-256-cbc -pbkdf2/);
  assert.match(wf, /openssl enc -d -aes-256-cbc -pbkdf2/);
  assert.match(wf, /No evidence file carries the test key/);
  assert.match(wf, /--gate-app "\$GATE_APP_PATH"/);
});

test('docs/add-a-gate.md triggers are cron, workflow_dispatch, and device-gate/mutate** only (never pull_request or push to main)', () => {
  const doc = readFileSync(join(root, 'docs', 'add-a-gate.md'), 'utf8');
  const yaml = doc.slice(doc.indexOf('```yaml'), doc.indexOf('```', doc.indexOf('```yaml') + 7));
  assert.match(yaml, /schedule:/);
  assert.match(yaml, /workflow_dispatch:/);
  assert.match(yaml, /branches:\s*\['device-gate\/mutate\*\*'\]/);
  assert.doesNotMatch(yaml, /pull_request:/);
  assert.doesNotMatch(yaml, /branches:\s*\[main/);
});

test('a real run of a second gate folder takes the app already built; a mutation run never shares one', () => {
  const lines = wf.split('\n');
  const from = lines.findIndex(l => l.includes("muts=(); [ \"$MUTATIONS\" = '[]' ]"));
  const to = lines.findIndex((l, i) => i > from && l.trim().startsWith('src=$('));
  assert.ok(from > 0 && to > from, 'the source key is computed here');
  const script = [...lines.slice(from, to + 1), 'echo "$src"'].join('\n').replace('${{ inputs.build-paths }}', 'app');
  const repo = mkdtempSync(join(tmpdir(), 'gate-key-'));
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: repo });
  git('init', '-q');
  for (const f of ['app/a.js', 'iphone/mutations/one.patch', 'ipad/mutations/two.patch']) {
    mkdirSync(join(repo, f, '..'), { recursive: true });
    writeFileSync(join(repo, f), f);
  }
  git('add', '.'); git('commit', '-qm', 'x');
  const key = (gate: string, mutations: string) => execFileSync('bash', ['-euo', 'pipefail', '-c', script], { cwd: repo, encoding: 'utf8', env: { ...process.env, GATE_PATH: gate, MUTATIONS: mutations } }).trim();
  assert.match(key('iphone', '[]'), /^[0-9a-f]{40}$/);
  assert.equal(key('ipad', '[]'), key('iphone', '[]'));
  assert.notEqual(key('ipad', '["two"]'), key('iphone', '["one"]'));
  assert.notEqual(key('iphone', '["one"]'), key('iphone', '[]'));
});

test('a Simulator that cannot be made or booted stops by name', () => {
  const step = wf.slice(wf.indexOf('- name: Boot the Simulator'), wf.indexOf('- name: Walk the checks'));
  const script = step.slice(step.indexOf('run: |\n') + 7).replace(/^ {10}/gm, '');
  const dir = mkdtempSync(join(tmpdir(), 'sim-'));
  writeFileSync(join(dir, 'xcrun'), `#!/bin/bash
[ "$2" = "$FAIL" ] && exit 1
case "$*" in
  "simctl list devicetypes -j") echo '{"devicetypes":[{"name":"iPad Air 11-inch (M3)","identifier":"T"}]}';;
  "simctl list runtimes -j") echo '{"runtimes":[{"isAvailable":true,"platform":"iOS","version":"26.0","identifier":"R"}]}';;
  "simctl create "*) echo U1;;
  "simctl list devices available -j") echo '{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-26-0":[{"udid":"U1"}]}}';;
  "simctl list devices available") echo "    iPad Air (U1) (Shutdown)";;
esac
`, { mode: 0o755 });
  const boot = (fail: string) => {
    try {
      return { code: 0, out: execFileSync('bash', ['-e', '-c', script], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, DEVICE: 'iPad Air 11-inch', FAIL: fail, GITHUB_OUTPUT: join(dir, 'out') } }) };
    } catch (e) { const x = e as { status: number; stdout: string }; return { code: x.status, out: x.stdout }; }
  };
  assert.deepEqual(boot('none'), { code: 0, out: '' });
  for (const fail of ['create', 'boot', 'bootstatus']) {
    const r = boot(fail);
    assert.equal(r.code, 2, fail);
    assert.match(r.out, /NAMED STOP \[GATE_SIM_NOT_BOOTED\]/, fail);
  }
});
