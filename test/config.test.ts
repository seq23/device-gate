// An app's gate folder before any macOS runner: lint (Rule 0 on config), plan (the jobs a run starts), and the group
// results join (result.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { lint, parsePatch, plan, type Mutation } from '../src/config';
// @ts-ignore plain JavaScript module
import { groupsOf, join as joinGroups, passed } from '../src/result.mjs';

const M = (name: string, ...checks: string[]): Mutation => ({ name, checks, breaks: 'x' });
const G = { A: ['a', 'b'], B: ['c'] };

test('lint: a runnable folder has no problem', () => {
  assert.deepEqual(lint(['a', 'b', 'c'], G, [M('m1', 'a', 'b'), M('m2', 'c')]), []);
});

test('lint, Rule 0: no check, no group, an empty group or no mutation is a problem', () => {
  assert.match(lint([], {}, []).join('\n'), /exports no check[\s\S]*holds no group[\s\S]*holds no patch/);
  assert.match(lint(['a'], { A: ['a'], B: [] }, [M('m', 'a')]).join('\n'), /group B is empty/);
  assert.match(lint(['a'], { A: ['a'] }, []).join('\n'), /holds no patch/);
});

test('lint: each check in exactly one group, every grouped name a check, every check named by a mutation that applies', () => {
  const p = lint(['a', 'b', 'c', 'd'], { A: ['a', 'b'], B: ['b', 'zz'] }, [M('m1', 'a', 'b', 'nope'), M('m2'), M('m3', 'c')], m => m.name === 'm3' ? 'patch does not apply' : null).join('\n');
  assert.match(p, /check b is in groups A, B/);
  assert.match(p, /check c is in no group/);
  assert.match(p, /group B names "zz"/);
  assert.match(p, /check d: no mutation patch names it/);
  assert.match(p, /mutation m1 names "nope"/);
  assert.match(p, /mutation m2: no "# check:" line/);
  assert.match(p, /mutation m3: no longer applies/);
});

test('a patch header names its checks and what it breaks', () => {
  assert.deepEqual(parsePatch('first-open', '# check: first-open, kits\n# breaks: Home lists one kit fewer\ndiff --git a/x b/x\n'),
    { name: 'first-open', checks: ['first-open', 'kits'], breaks: 'Home lists one kit fewer' });
  assert.deepEqual(parsePatch('bare', 'diff --git a/x b/x\n').checks, []);
});

test('plan: the real gate is one job per group; a mutation run one job per patch; a wrong name or nothing is a NAMED STOP', () => {
  const muts = [M('m1', 'a', 'b'), M('m2', 'c')];
  assert.deepEqual(plan(G, muts), [{ kind: 'group', name: 'A', checks: 'a,b' }, { kind: 'group', name: 'B', checks: 'c' }]);
  assert.deepEqual(plan(G, muts, 'none', 'B'), [{ kind: 'group', name: 'B', checks: 'c' }]);
  assert.deepEqual(plan(G, muts, 'all').map(i => i.name), ['m1', 'm2']);
  assert.deepEqual(plan(G, muts, 'm2'), [{ kind: 'mutation', name: 'm2', checks: 'c' }]);
  assert.throws(() => plan(G, muts, 'true'), /GATE_NO_SUCH_MUTATION\] true/, 'kmp run 46217385071: mutate=true is not a patch');
  assert.throws(() => plan(G, muts, 'none', 'Z'), /GATE_NO_SUCH_GROUP\] Z/);
  assert.throws(() => plan({}, muts), /GATE_NOTHING_TO_RUN/);
  assert.throws(() => plan(G, [], 'all'), /GATE_NOTHING_TO_RUN/);
});

test('results: a group that uploaded nothing, or an empty file, fails the run; not-run never passes; no group is a problem', () => {
  const groups = groupsOf({ _why: 'notes', ...G });
  assert.deepEqual(Object.keys(groups), ['A', 'B']);
  const allPass = (g: string) => (groups[g] as string[]).map(c => `${c}\tpass\tok`).join('\n');
  const files = { A: 'A', B: 'B' };
  assert.equal(passed(joinGroups(groups, files, allPass), files), true);
  assert.equal(passed(joinGroups(groups, { ...files, A: null }, allPass), { ...files, A: null }), false);
  assert.equal(passed(joinGroups(groups, files, (g: string) => g === 'B' ? '' : allPass(g)), files), false);
  assert.equal(passed(joinGroups(groups, files, (g: string) => allPass(g).replace('\tpass\t', '\tnot-run\t')), files), false);
  assert.equal(passed(joinGroups(groups, { A: 'A' }, (g: string) => allPass(g).split('\n')[0]!), { A: 'A' }), false, 'a check with no row is not-run');
  assert.equal(passed(joinGroups(groups, {}, () => ''), {}), false, 'no group named');
  assert.match(joinGroups({}, {}, () => '').problems.join(), /holds no group/);
  assert.match(joinGroups(groups, { Z: 'Z' }, () => '').problems.join(), /group Z: not in groups.json/);
});

test('parsePatch reads optional # build: and # expect: lines for two-build and targeted mutation proofs', () => {
  const m = parsePatch('p1', '# check: a, b\n# breaks: broken\n# build: store\n# expect: missing key\n# expect: fallback\ndiff --git a/x b/x\n');
  assert.deepEqual(m, { name: 'p1', checks: ['a', 'b'], breaks: 'broken', build: 'store', expect: ['missing key', 'fallback'] });
});

test('a header the gate does not read is a problem, never silence', () => {
  const head = '# check: a\n# breaks: x\n# names: Home\n#expect: Home\n# Expect: Home\n# build: stor\ndiff --git a/x b/x\n+# note: code\n';
  const p = lint(['a'], { A: ['a'] }, [parsePatch('m', head)]).join('\n');
  for (const h of ['# names: Home', '#expect: Home', '# Expect: Home', '# build: stor']) assert.ok(p.includes(`does not read "${h}"`), h);
  assert.doesNotMatch(p, /note: code/);
  assert.deepEqual(lint(['a'], { A: ['a'] }, [parsePatch('m', '# check: a\n# breaks: x\n# build: gate\n# expect: Home\ndiff --git a/x b/x\n')]), []);
});
