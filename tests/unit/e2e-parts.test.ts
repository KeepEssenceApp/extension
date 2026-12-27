import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { caseFiles, E2E_DIR, listPart, partOf } from '../../dev/e2e-parts.mjs';

// extension#88: the browser cases run in parts, side by side (.github/workflows/ci.yml, the jobs `browser-part`
// and `browser`). dev/e2e-parts.mjs works out which case file is in which part. Held here: no case file is left
// out or run twice, whatever the number of parts; the command only prints; and the workflow runs a part the way
// `npm run test:e2e` runs all of them. That a run really did so is checked in the run itself, by the job `browser`.
const root = fileURLToPath(new URL('../..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'ke-e2e-parts-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
const ci = parse(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')) as {
  jobs: Record<string, { needs?: string | string[]; if?: string; 'timeout-minutes'?: number; strategy?: { 'fail-fast'?: boolean; matrix?: { part?: unknown } }; steps: { name?: string; run?: string; env?: Record<string, string> }[] }>;
};
/** The files `npm run test:e2e` hands to `node --test`, written in the script as one quoted pattern at its end. */
const GLOB = '"tests/e2e/*.test.mjs"';

/** A made-up repository with these names in tests/e2e/. */
function madeUp(name: string, names: string[]): string {
  const at = join(dir, name);
  mkdirSync(join(at, E2E_DIR), { recursive: true });
  for (const n of names) writeFileSync(join(at, E2E_DIR, n), '');
  return at;
}

test('the case files are the files `npm run test:e2e` runs, sorted by name', () => {
  const script = pkg.scripts['test:e2e'] ?? '';
  assert.ok(script.endsWith(` ${GLOB}`), `test:e2e ends with the pattern of the case files: ${script}`);
  const globbed = globSync(GLOB.slice(1, -1), { cwd: root }).map((f) => f.split('\\').join('/')).sort();
  const files = caseFiles();
  assert.ok(files.length > 0, 'there are case files');
  assert.deepEqual(files, globbed, 'the same files as the pattern of test:e2e finds');
  assert.deepEqual(files, [...files].sort(), 'sorted by name');
  assert.ok(files.every((f) => f.startsWith(`${E2E_DIR}/`) && f.endsWith('.test.mjs')), 'each as tests/e2e/<name>.test.mjs');

  // What is not a case file is not one here either: the helpers, a folder that is named like one, a hidden file.
  const odd = madeUp('odd', ['b.test.mjs', 'a.test.mjs', 'helpers.mjs', 'notes.test.mjs.txt', '.hidden.test.mjs', 'c.test.ts']);
  mkdirSync(join(odd, E2E_DIR, 'folder.test.mjs'));
  assert.deepEqual(caseFiles(odd), ['tests/e2e/a.test.mjs', 'tests/e2e/b.test.mjs']);
});

test('every case file is in exactly one part, however many parts there are', () => {
  const lists = [caseFiles(), [], ['only.test.mjs'], Array.from({ length: 97 }, (_, i) => `made-up-${String(i).padStart(3, '0')}.test.mjs`)];
  for (const files of lists) {
    for (let parts = 1; parts <= 40; parts++) {
      const all: string[] = [];
      for (let part = 1; part <= parts; part++) all.push(...partOf(files, part, parts));
      assert.equal(all.length, files.length, `${files.length} files in ${parts} parts: as many as there are, so none twice`);
      assert.deepEqual([...all].sort(), [...files].sort(), `${files.length} files in ${parts} parts: the same files, so none left out`);
      const sizes = Array.from({ length: parts }, (_, i) => partOf(files, i + 1, parts).length);
      assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, `${files.length} files in ${parts} parts: no part has two files more than another`);
    }
  }
});

test('the rule is the place in the list sorted by name; a case file that is added is in a part without being listed anywhere', () => {
  const files = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n) => `tests/e2e/${n}.test.mjs`);
  const names = (part: number, list = files) => partOf(list, part, 3).map((f: string) => f.slice('tests/e2e/'.length, -'.test.mjs'.length)).join(' ');
  assert.deepEqual([names(1), names(2), names(3)], ['a d g', 'b e', 'c f']);

  const before = madeUp('added', ['a.test.mjs', 'c.test.mjs', 'd.test.mjs']);
  assert.deepEqual([listPart(1, 2, before), listPart(2, 2, before)], [['tests/e2e/a.test.mjs', 'tests/e2e/d.test.mjs'], ['tests/e2e/c.test.mjs']]);
  writeFileSync(join(before, E2E_DIR, 'b.test.mjs'), '');
  assert.deepEqual([listPart(1, 2, before), listPart(2, 2, before)], [['tests/e2e/a.test.mjs', 'tests/e2e/c.test.mjs'], ['tests/e2e/b.test.mjs', 'tests/e2e/d.test.mjs']]);
});

test('numbers that are not a part are refused, and so is a part that would have no file', () => {
  const files = caseFiles();
  for (const [part, parts] of [[0, 5], [6, 5], [-1, 5], [1.5, 5], [Number.NaN, 5], [1, 0], [1, -2], [1, 2.5], [1, Number.NaN]] as const) {
    assert.throws(() => partOf(files, part, parts), /must be a whole number/, `part ${part} of ${parts}`);
  }
  // `node --test` that is handed no file looks for test files by itself: an empty part must stop the step.
  const two = madeUp('two', ['a.test.mjs', 'b.test.mjs']);
  assert.deepEqual(listPart(2, 2, two), ['tests/e2e/b.test.mjs']);
  assert.throws(() => listPart(3, 3, two), /part 3 of 3 has no case file: there are fewer case files than parts/);
});

/* The command is what the workflow calls. It prints the files of a part and nothing else; anything it cannot
   make a part of is an error with nothing printed (what it prints is handed to `node --test`). By the real path
   and through a symlink, as for dev/release-zip.mjs. */
test('the command prints the files of a part, one on a line, and refuses anything else without printing a file', () => {
  const real = join(root, 'dev');
  const link = join(dir, 'dev-link');
  symlinkSync(real, link);
  const run = (script: string, args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  for (const script of [join(real, 'e2e-parts.mjs'), join(link, 'e2e-parts.mjs')]) {
    const printed: string[] = [];
    for (let part = 1; part <= 5; part++) {
      const out = run(script, [String(part), '5']);
      assert.equal(out.status, 0, `${script} ${part} 5: ${out.stderr}`);
      assert.equal(out.stdout, partOf(caseFiles(), part, 5).map((f: string) => `${f}\n`).join(''), `${script} ${part} 5`);
      printed.push(...out.stdout.split('\n').filter(Boolean));
    }
    assert.deepEqual(printed.sort(), caseFiles(), 'the five parts together are all the case files');
    const more = String(caseFiles().length + 1); // one part more than there are case files: the last part is empty
    for (const args of [[], ['1'], ['1', '5', '5'], ['0', '5'], ['6', '5'], ['x', '5'], ['1', '0'], ['1.5', '5'], ['-1', '5'], ['1', 'five'], ['', '5'], ['--help'], [more, more]]) {
      const out = run(script, args);
      assert.equal(out.status, 1, `${script} ${JSON.stringify(args)} is an error`);
      assert.equal(out.stdout, '', `${script} ${JSON.stringify(args)} prints no file`);
      assert.match(out.stderr, /^FAIL: /, `${script} ${JSON.stringify(args)} says why`);
    }
  }
});

test('the workflow runs a part the way `npm run test:e2e` runs all the case files, one file after another', () => {
  const part = ci.jobs['browser-part'];
  assert.ok(part, 'the job browser-part');
  const list = part.steps.find((s) => s.run?.includes('dev/e2e-parts.mjs'));
  assert.ok(list?.run?.includes('node dev/e2e-parts.mjs ${{ matrix.part }} ${{ strategy.job-total }}'), 'the part and the number of parts come from the matrix, not from a number written twice');

  const cases = part.steps.find((s) => s.name === 'browser cases');
  const lines = (cases?.run ?? '').split('\n').map((l) => l.trim());
  const script = pkg.scripts['test:e2e'] ?? '';
  assert.ok(script.includes('node --test --test-concurrency=1 '), 'the cases of test:e2e run one file after another');
  let at = -1;
  for (const command of script.replace(GLOB, '"${files[@]}"').split(' && ')) {
    const found = lines.findIndex((l, i) => i > at && (l === command || l.startsWith(`${command} `)));
    assert.ok(found > at, `the step "browser cases" runs \`${command}\`, in the order of test:e2e`);
    at = found;
  }
});

test('the parts are numbered 1 to n, none stops the others, and each has a limit of its own', () => {
  const part = ci.jobs['browser-part'];
  const numbers = part?.strategy?.matrix?.part;
  assert.ok(Array.isArray(numbers) && numbers.length >= 1, 'a list of parts');
  assert.deepEqual(numbers, Array.from({ length: (numbers as unknown[]).length }, (_, i) => i + 1), 'the parts are 1, 2, … n: the number of parts is how many entries the list has');
  assert.equal(part?.strategy?.['fail-fast'], false, 'a part that fails does not stop the others');
  const limit = part?.['timeout-minutes'];
  assert.ok(typeof limit === 'number' && limit >= 1 && limit <= 20, `each part has a limit of its own, of 20 minutes at most: ${limit}`);
});

test('the job that must pass, `browser`, runs whatever came of the parts and is red unless they all passed', () => {
  const browser = ci.jobs.browser;
  assert.ok(browser, 'the job browser: the name the rules of main ask for');
  assert.deepEqual([browser.needs].flat(), ['browser-part'], 'it waits for the parts');
  // Without this GitHub skips the job when a part fails, and a job that is skipped does not hold a pull request back.
  assert.equal(browser.if, 'always()', 'it runs when a part failed, was cancelled or was skipped');
  const first = browser.steps[0];
  assert.deepEqual(first?.env, { PARTS: '${{ needs.browser-part.result }}' }, 'its first step is handed what came of the parts');
  assert.match(first?.run ?? '', /if \[ "\$PARTS" != success \]; then\n(.*\n)*?\s*exit 1\n/, 'and fails unless that is "success"');
});
