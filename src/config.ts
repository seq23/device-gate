// THE DEVICE GATE's checks of an app's gate folder (lint) and the jobs a run starts (plan), both before any macOS
// runner is taken. Rule 0: a gate folder with no check, no group, an empty group or no mutation is a problem, never a
// green run; so is a check in no group or two, or a check no mutation patch names.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
// @ts-ignore plain JavaScript module
import { groupsOf } from './result.mjs';

export interface Mutation { name: string; checks: string[]; breaks: string; build?: 'store' | 'gate'; expect?: string[]; unread?: string[] }
/** The "# word:" lines above the diff that parsePatch reads. Any other is refused by lint: a misspelt "# expect:"
 *  would otherwise let any failure pass as the right one. */
const HEADERS = ['check', 'breaks', 'build', 'expect'];
/** A mutation patch's header: "# check: a,b" (the checks it must make fail), "# breaks: what it breaks",
 *  optional "# build: store|gate", and optional "# expect: <substring>" lines. */
export function parsePatch(name: string, text: string): Mutation {
  const head = (k: string) => (new RegExp(`^# ${k}: (.*)$`, 'm').exec(text)?.[1] ?? '').trim();
  const buildRaw = head('build');
  const build = buildRaw === 'store' || buildRaw === 'gate' ? buildRaw : undefined;
  const expect = [...text.matchAll(/^# expect: (.*)$/gm)].map(m => m[1]!.trim()).filter(Boolean);
  const unread = [...text.split(/^diff --git /m)[0]!.matchAll(/^#[ \t]*([A-Za-z][\w-]*)[ \t]*:.*$/gm)]
    .filter(m => !HEADERS.some(h => m[0].startsWith(`# ${h}: `))).map(m => m[0].trim());
  if (buildRaw && !build) unread.push(`# build: ${buildRaw}`);
  return { name, checks: head('check').split(',').map(s => s.trim()).filter(Boolean), breaks: head('breaks'), ...(build ? { build } : {}), ...(expect.length ? { expect } : {}), ...(unread.length ? { unread } : {}) };
}
/** The app's mutations/*.patch, by name (file name without .patch). */
export function readMutations(dir: string): Mutation[] {
  let files: string[] = [];
  try { files = readdirSync(join(dir, 'mutations')).filter(f => f.endsWith('.patch')).sort(); } catch { /* none */ }
  return files.map(f => parsePatch(f.replace(/\.patch$/, ''), readFileSync(join(dir, 'mutations', f), 'utf8')));
}
export function readGroups(dir: string): Record<string, string[]> {
  return groupsOf(JSON.parse(readFileSync(join(dir, 'groups.json'), 'utf8')));
}

/** Every problem with a gate folder's config; [] when it can run. `applies` says whether a patch still applies. */
export function lint(checks: string[], groups: Record<string, string[]>, mutations: Mutation[], applies: (m: Mutation) => string | null = () => null): string[] {
  const p: string[] = [];
  if (!checks.length) p.push('checks.ts exports no check (CHECKS is empty)');
  if (!Object.keys(groups).length) p.push('groups.json holds no group');
  if (!mutations.length) p.push('mutations/ holds no patch: nothing proves a check can fail');
  for (const [g, list] of Object.entries(groups)) {
    if (!Array.isArray(list) || !list.length) p.push(`group ${g} is empty`);
    for (const c of Array.isArray(list) ? list : []) if (!checks.includes(c)) p.push(`group ${g} names "${c}", which is not a check`);
  }
  for (const c of checks) {
    const inGroups = Object.entries(groups).filter(([, l]) => Array.isArray(l) && l.includes(c)).map(([g]) => g);
    if (inGroups.length !== 1) p.push(`check ${c} is in ${inGroups.length ? `groups ${inGroups.join(', ')}` : 'no group'} (needs exactly one)`);
    if (!mutations.some(m => m.checks.includes(c))) p.push(`check ${c}: no mutation patch names it (# check:), so nothing proves it can fail`);
  }
  for (const m of mutations) {
    for (const h of m.unread ?? []) p.push(`mutation ${m.name}: the gate does not read "${h}" (it reads # check:, # breaks:, # build: store|gate, # expect:)`);
    if (!m.checks.length) p.push(`mutation ${m.name}: no "# check:" line`);
    for (const c of m.checks) if (!checks.includes(c)) p.push(`mutation ${m.name} names "${c}", which is not a check`);
    const why = applies(m); if (why) p.push(`mutation ${m.name}: no longer applies (${why})`);
  }
  return p;
}
/** git apply --check of a patch from the repo root (patches carry repo-root paths). */
export function gitApplies(dir: string) {
  return (m: Mutation): string | null => {
    const root = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' }).stdout.trim();
    if (!root) return 'not in a git checkout';
    const r = spawnSync('git', ['apply', '--check', join(dir, 'mutations', `${m.name}.patch`)], { cwd: root, encoding: 'utf8' });
    return r.status === 0 ? null : (r.stderr || r.stdout).trim().split('\n')[0]!.slice(0, 200);
  };
}

export interface Item { kind: 'group' | 'mutation'; name: string; checks: string }
/** The jobs one run starts. mutate "none" = the real gate: every group (or just `group`); "all" = every mutation;
 *  otherwise the named mutations (comma-separated). Throws a NAMED STOP for a name that is not there, and for a plan
 *  with no job (Rule 0). */
export function plan(groups: Record<string, string[]>, mutations: Mutation[], mutate = 'none', group = 'all'): Item[] {
  let items: Item[];
  if (mutate === 'none') {
    const names = group === 'all' || group === '' ? Object.keys(groups) : group.split(',');
    const bad = names.filter(g => !groups[g]);
    if (bad.length) throw new Error(`NAMED STOP [GATE_NO_SUCH_GROUP] ${bad.join(', ')}`);
    items = names.map(g => ({ kind: 'group', name: g, checks: groups[g]!.join(',') }));
  } else {
    const names = mutate === 'all' ? mutations.map(m => m.name) : mutate.split(',');
    const bad = names.filter(n => !mutations.some(m => m.name === n));
    if (bad.length) throw new Error(`NAMED STOP [GATE_NO_SUCH_MUTATION] ${bad.join(', ')}`);
    items = names.map(n => ({ kind: 'mutation', name: n, checks: mutations.find(m => m.name === n)!.checks.join(',') }));
  }
  if (!items.length) throw new Error('NAMED STOP [GATE_NOTHING_TO_RUN] no group and no mutation to run');
  return items;
}
