// The reusable workflow's promises, read from the file itself: the same release as the code, AXe pinned by version
// and checksum, every group and mutation runs (fail-fast off), and an empty plan or a missing checks.tsv is red.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..');
const wf = readFileSync(join(root, '.github', 'workflows', 'gate.yml'), 'utf8');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };

test('the workflow and the code are one release: HARNESS_VERSION is package.json\'s version, and a mismatch stops', () => {
  assert.equal(/^\s+HARNESS_VERSION: (\S+)$/m.exec(wf)?.[1], pkg.version);
  assert.match(wf, /GATE_HARNESS_MISMATCH/);
  assert.ok(wf.includes(`# v${pkg.version}, never a branch`), 'the usage line names this release');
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
