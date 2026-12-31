/* extension#114. The same save, pressed again in the same tab while the first one is under way, joins the first:
   nothing is sent for it and nothing is said for it.

   Here: what a save is told by while it is under way (lib/underway.ts, `sameSave`), how a second one joins and when
   nothing is held any more (`underWay`), and the place in the worker where a press is taken in.
   In a browser, with a page and the fake core holding its answer back: tests/e2e/twice-before-the-first-answer.test.mjs.
   Made-up pages on example.com and made-up words only. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sameSave, underWay } from '../../src/lib/underway.ts';

const PAGE = { kind: 'link', url: 'https://example.com/a-made-up-page', title: 'A made-up page', text: 'A made-up passage.\nIts second line.', entry: 'toolbar' } as const;
const TAB = 7;

const read = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
/** One function of a source file, whole: from the line that begins with `starts` to the first line after it that
    closes it at the left margin. */
function whole(source: string, starts: string): string {
  const from = source.indexOf(`\n${starts}`);
  assert.ok(from >= 0, `${starts} is in the source`);
  const to = source.indexOf('\n}', from + 1);
  assert.ok(to > from, `${starts} ends`);
  return source.slice(from + 1, to + 2);
}

/** A save whose end the test decides. `runs`: how often it was started. */
function held() {
  let end = (): void => {};
  const over = new Promise<void>((ok) => (end = ok));
  const it = {
    runs: 0,
    save: (): Promise<void> => {
      it.runs += 1;
      return over;
    },
    end: (): void => end(),
  };
  return it;
}
/** Whether it has ended, once everything that was ready to run has run. */
async function ended(p: Promise<unknown>): Promise<boolean> {
  let over = false;
  const mark = (): void => void (over = true);
  void p.then(mark, mark);
  await new Promise((ok) => setImmediate(ok));
  return over;
}

test('what a save is told by: the tab, its kind, its address and its text, and nothing else; with no tab there is nothing to tell it by (extension#114)', () => {
  const same = sameSave(PAGE, TAB);
  assert.equal(typeof same, 'string');
  assert.equal(sameSave({ ...PAGE }, TAB), same, 'the same press again');
  assert.equal(sameSave({ ...PAGE, title: 'Another made-up title', entry: 'context-menu' }, TAB), same, 'the title and where it was pressed play no part: the button and the menu send the same page');
  assert.equal(sameSave({ kind: 'link', url: PAGE.url, text: PAGE.text }, TAB), same);
  for (const [what, other] of [
    ['another tab', sameSave(PAGE, TAB + 1)],
    ['another address', sameSave({ ...PAGE, url: `${PAGE.url}?page=2` }, TAB)],
    ['another passage, by one character', sameSave({ ...PAGE, text: `${PAGE.text}.` }, TAB)],
    ['the page with no passage', sameSave({ kind: 'link', url: PAGE.url }, TAB)],
    ['the passage by itself, as the menu sends it', sameSave({ kind: 'text', url: PAGE.url, text: PAGE.text }, TAB)],
  ] as const) {
    assert.equal(typeof other, 'string', what);
    assert.notEqual(other, same, what);
  }
  /* the parts cannot run into one another */
  assert.notEqual(sameSave({ kind: 'link', url: 'https://example.com/a', text: 'b' }, TAB), sameSave({ kind: 'link', url: 'https://example.com/a","b', text: '' }, TAB));
  assert.notEqual(sameSave({ kind: 'link', url: 'https://example.com/a' }, 12), sameSave({ kind: 'link', url: 'https://example.com/a' }, 1));
  assert.equal(typeof sameSave(PAGE, 0), 'string', 'the tab numbered 0 is a tab');
  assert.equal(sameSave(PAGE, undefined), null, 'no tab: nothing is held for it');
});

test('pressed again while the first is under way: the second is not run, however often, and what it is handed ends when the first has ended and not before (extension#114)', async () => {
  const once = underWay();
  const same = sameSave(PAGE, TAB);
  const first = held();
  const second = held();
  const a = once(same, first.save);
  const b = once(same, second.save);
  assert.deepEqual([first.runs, second.runs], [1, 0], 'taken in at once: the second finds the first there although nothing was waited for in between');
  assert.deepEqual([await ended(a), await ended(b)], [false, false], 'both wait for the one answer');
  const c = once(same, second.save);
  assert.equal(await ended(c), false);
  first.end();
  await Promise.all([a, b, c]);
  assert.deepEqual([first.runs, second.runs], [1, 0], 'three presses, one save');
});

test('once the first has ended nothing is held: the same save pressed again is run again, as a press of its own (extension#114)', async () => {
  const once = underWay();
  const same = sameSave(PAGE, TAB);
  const first = held();
  const a = once(same, first.save);
  first.end();
  await a;
  for (const nth of ['a second time', 'a third time']) {
    const again = held();
    const b = once(same, again.save);
    assert.equal(again.runs, 1, nth);
    assert.equal(await ended(b), false, `${nth}: and it is under way in its turn`);
    const joins = held();
    const c = once(same, joins.save);
    assert.equal(joins.runs, 0, `${nth}: pressed again meanwhile, it joins that one`);
    again.end();
    await Promise.all([b, c]);
  }
});

test('the first ended badly: it is over all the same and the same save pressed again is really run; a press that had joined is not handed the failure (extension#114)', async () => {
  const same = sameSave(PAGE, TAB);
  /* it threw after a wait, with a press that had joined meanwhile */
  const once = underWay();
  const a = once(same, async () => {
    await new Promise((ok) => setImmediate(ok));
    throw new Error('made up, after a wait');
  });
  const joined = held();
  const b = once(same, joined.save);
  assert.equal(joined.runs, 0);
  await assert.rejects(a, /made up, after a wait/, 'the press itself ends as it would have');
  await b;
  const again = held();
  const c = once(same, again.save);
  assert.equal(again.runs, 1, 'run again');
  again.end();
  await c;

  /* it threw before anything was waited for */
  const other = underWay();
  const d = other(same, () => {
    throw new Error('made up, at once');
  });
  await assert.rejects(d, /made up, at once/);
  const next = held();
  const e = other(same, next.save);
  assert.equal(next.runs, 1, 'nothing was left held');
  next.end();
  await e;
});

test('other saves are not held by it: another tab, another passage, the passage by itself, and saves with no tab each run by themselves (extension#114)', async () => {
  const once = underWay();
  const first = held();
  const a = once(sameSave(PAGE, TAB), first.save);
  const others = [
    sameSave(PAGE, TAB + 1),
    sameSave({ ...PAGE, text: 'Another made-up passage.' }, TAB),
    sameSave({ kind: 'text', url: PAGE.url, text: PAGE.text }, TAB),
    sameSave(PAGE, undefined),
    sameSave(PAGE, undefined),
  ].map((same) => {
    const save = held();
    return { save, over: once(same, save.save) };
  });
  assert.deepEqual(others.map((o) => o.save.runs), [1, 1, 1, 1, 1]);
  /* and one of them ending does not end the first */
  others[0]!.save.end();
  await others[0]!.over;
  assert.equal(await ended(a), false);
  const joins = held();
  const b = once(sameSave(PAGE, TAB), joins.save);
  assert.equal(joins.runs, 0, 'the first is still under way');
  for (const o of others) o.save.end();
  first.end();
  await Promise.all([a, b, ...others.map((o) => o.over)]);
});

test('the worker takes a press in on the first line of `saveRequest`, before anything is waited for, and what is under way is in its own memory only (extension#114)', () => {
  const worker = read('background.ts');
  const save = whole(worker, 'async function saveRequest(');
  assert.equal(save.split('\n')[1], '  return once(sameSave(request, tabId), async () => {', 'the first line');
  assert.ok(save.indexOf('once(sameSave(request, tabId)') < save.indexOf('await '), 'nothing is waited for before it');
  for (const inside of ['await ready(tabId)', 'await pageMark(request, server, document)', 'savedWithIt(tabId, mark)', 'await meta(server)', 'ask(request, tabId, server, document)', 'deliver(newSave(request), tabId, server, undefined, mark ?? undefined)']) {
    assert.ok(save.indexOf(inside) > save.indexOf('once(sameSave(request, tabId)'), `${inside} is inside it`);
  }
  assert.equal(worker.split('once(').length, 2, 'in one place');
  assert.ok(worker.includes('\nconst once = underWay();\n'), 'one for the worker, for as long as it lives');
  /* every press of a page, a passage or a link comes through it, and the answer to the question about a password */
  assert.ok(worker.includes('  if (request) await saveRequest(request, tab.id, false, selection.document);\n'), 'the button and the key');
  assert.ok(worker.includes("  if (target.what === 'request') return saveRequest(target.request, tab?.id);\n"), 'the menu');
  assert.ok(worker.includes('  if (a && yes) await saveRequest(a.request, a.tabId, true, a.document);\n'), 'the answer "yes"');
  /* the picture of the right-click menu goes its own way, as before */
  assert.ok(!/\b(once|saveRequest)\(/.test(whole(worker, 'async function saveImage(')));
  /* nothing of it is stored and nothing of it is timed: the library does not name the browser or a clock */
  assert.ok(!/\bchrome\b|\bstorage\b|\bDate\b|\bsetTimeout\b|\bcrypto\b/.test(read('lib/underway.ts').replace(/\/\*[\s\S]*?\*\//g, '')));
  assert.ok(!/chrome\.storage\.[a-z]+\.set\(\{[^}]*\b(once|going|underWay)\b/.test(worker), 'never handed to what the browser keeps');
  for (const file of ['lib/store.ts', 'lib/types.ts', 'lib/queue.ts', 'lib/remembered.ts', 'options.ts', 'page.ts']) assert.ok(!/underWay|sameSave|lib\/underway/.test(read(file)), `${file} knows nothing of it`);
});
