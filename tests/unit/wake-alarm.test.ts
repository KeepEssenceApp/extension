/* extension#30. A save that waits is sent again by the worker's own timer, and the timer goes with the worker: once
   the browser had stopped the worker, nothing looked at the queue until something else started one. An alarm set
   beside the timer has the browser start a worker for it, and a worker that starts looks at the queue.

   Here: what the manifest asks for; where in the worker the alarm is set and where it is taken away; that its
   listener does nothing and is there when the worker starts; that it is set again when the browser starts and when
   the extension is installed or updated; that nothing else in the source names an alarm; and README.md's row.
   In a browser: tests/e2e/wake-sends-what-waits.test.mjs (the worker stopped, the alarm's time),
   tests/e2e/wake-after-the-browser-starts-again.test.mjs, tests/e2e/wake-cleared-when-nothing-waits.test.mjs and
   tests/e2e/wake-ends-a-save-as-today.test.mjs. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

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
const times = (source: string, part: string) => source.split(part).length - 1;
/** The source without its comments: what the worker does, not what is said about it. */
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

test('the manifest asks for `alarms`, after what it asked for before; no host and nothing optional is added, and the oldest browser it runs in has the alarm as it is used here (extension#30)', () => {
  const manifest = JSON.parse(read('manifest.json')) as Record<string, unknown>;
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'contextMenus', 'storage', 'notifications', 'alarms']);
  assert.deepEqual(manifest.host_permissions, ['https://keepessence.app/*']);
  assert.deepEqual(manifest.optional_host_permissions, ['https://*/*', 'http://*/*']);
  assert.equal(manifest.optional_permissions, undefined);
  /* `chrome.alarms.create` answers with a promise from Chrome 111 */
  assert.ok(Number(manifest.minimum_chrome_version) >= 111, String(manifest.minimum_chrome_version));
});

test('the alarm is set where the timer is set, right after it, under one name, thirty seconds ahead by the browser\'s count; that is later than the timer, and the timer is what it was (extension#30)', () => {
  const background = read('background.ts');
  assert.ok(background.includes('\nconst RETRY_MS = 20000;\n'), 'the timer: twenty seconds, as before');
  assert.ok(background.includes("\nconst WAKE = 'ke-queue';\nconst WAKE_MS = 30000;\n"), 'the alarm: one name, thirty seconds');
  assert.equal(
    whole(background, 'function retryLater('),
    [
      'function retryLater(notBefore?: number): void {',
      '  clearTimeout(retry);',
      '  const wait = notBefore === undefined ? RETRY_MS : Math.min(RETRY_MS, Math.max(notBefore - Date.now(), 0) + 250);',
      '  retry = setTimeout(() => void flushQueue(), wait);',
      '  wakeLater();',
      '}',
    ].join('\n'),
    'the timer as it was, and then the alarm',
  );
  const wakeLater = whole(background, 'function wakeLater(');
  assert.ok(wakeLater.includes('    void chrome.alarms.create(WAKE, { delayInMinutes: WAKE_MS / 60000 }).catch(() => {});\n'), wakeLater);
  /* not by this worker's clock, and once: a look that leaves something waiting sets the next one */
  assert.ok(!/\bwhen\b|periodInMinutes|Date\.now/.test(wakeLater), 'no time of the worker\'s own, and it does not repeat');
  /* a browser without the alarm: the timer is still set, and nothing is thrown at the press */
  assert.ok(/^function wakeLater\(\): void \{\n  try \{\n[\s\S]*\n  \} catch \{\n[\s\S]*\n  \}\n\}$/.test(wakeLater), wakeLater);
  const does = code(background);
  assert.equal(times(does, 'chrome.alarms.create('), 1, 'set in that one place');
  assert.equal(times(does, 'setTimeout(() => void flushQueue()'), 1, 'the one timer that looks at the queue');
  assert.equal((does.match(/\bwakeLater\(\);/g) ?? []).length, 2, 'asked for where the timer is set, and when the browser or the extension starts again');
  /* every place that set the timer sets the alarm: they all go through `retryLater` */
  assert.equal(times(does, 'retryLater('), 3, 'declared; a press that waits; a look that leaves something for later');
});

test('a look that finds nothing waiting, or leaves nothing waiting, takes the alarm away; one that is not connected leaves it alone; what a look sends, says and ends is what it was (extension#30)', () => {
  const background = read('background.ts');
  const flushQueue = whole(background, 'async function flushQueue(');
  const after = flushQueue.slice(flushQueue.indexOf('\n  });\n') + 7);
  assert.equal(
    after,
    [
      '  /* extension#30: nothing waits any more (the queue was empty, or this look sent the last of it): no alarm */',
      '  if (!report || !report.remaining.length) wakeNoMore();',
      '  if (!report) return;',
      '  for (const x of report.rejected) await ended(x, server);',
      "  if (report.stopped === 'unauthorized') await remove('credential', 'device');",
      "  if (report.stopped === 'later') retryLater(report.notBefore);",
      '}',
    ].join('\n'),
    'after the look: the alarm goes when nothing is left; then the lines that were there before, in their order',
  );
  /* not connected: the function returns before the queue is read, as before; the alarm is neither set nor taken away */
  assert.ok(flushQueue.indexOf('  if (!credential) return;\n') > 0 && flushQueue.indexOf('  if (!credential) return;\n') < flushQueue.indexOf('withQueue('));
  const wakeNoMore = whole(background, 'function wakeNoMore(');
  assert.ok(wakeNoMore.includes('    void chrome.alarms.clear(WAKE).catch(() => {});\n'), wakeNoMore);
  const does = code(background);
  assert.equal(times(does, 'chrome.alarms.clear('), 1);
  assert.equal((does.match(/\bwakeNoMore\(\);/g) ?? []).length, 1, 'taken away in that one place');
  assert.ok(!/clearAll/.test(does));
});

test('when the browser starts, and when the extension is installed or updated, the alarm is set again if something waits; the queue is read where it always is and nothing of it is changed (extension#30)', () => {
  const background = read('background.ts');
  assert.ok(
    background.includes(
      ['const wakeAgain = (): Promise<void> =>', '  withQueue(async (queue) => {', '    if (queue.length) wakeLater();', '    return { queue, value: undefined };', '  }).catch(() => {});', ''].join('\n'),
    ),
  );
  assert.ok(background.includes('  void tidyQueue(); // extension#81: and the queue an older one kept\n  void wakeAgain(); // extension#30: and what waits has its alarm again\n'), 'installed or updated: after the queue was read as it is to wait');
  assert.ok(background.includes('  void tidyQueue(); // extension#81\n  void wakeAgain(); // extension#30\n});\n'), 'the browser starts: after the queue was read as it is to wait');
  const installed = whole(background, 'chrome.runtime.onInstalled.addListener(');
  const started = whole(background, 'chrome.runtime.onStartup.addListener(');
  assert.equal(times(installed, 'void wakeAgain();'), 1);
  assert.equal(times(started, 'void wakeAgain();'), 1);
  assert.equal(times(code(background), 'wakeAgain()'), 2, 'those two places: a worker that only starts does not set it (its look does, when something is left)');
});

test('the alarm\'s listener does nothing: the worker the browser started for it looks at the queue as every worker that starts does, once; the listener is there as the worker starts (extension#30)', () => {
  const background = read('background.ts');
  const listener = '\nchrome.alarms?.onAlarm.addListener(() => {});\n';
  assert.equal(times(background, listener), 1);
  assert.equal(times(code(background), 'onAlarm'), 1, 'the one listener');
  /* at the left margin, with the other listeners: registered while the worker's first lines run, which is what the
     browser starts a worker for; and before the look every worker does when it starts */
  const at = background.indexOf(listener);
  const look = background.indexOf('\nvoid flushQueue();\n');
  assert.ok(at > background.indexOf('\nchrome.runtime.onStartup.addListener(') && at < background.indexOf('\nchrome.action.onClicked.addListener('), 'with the other listeners');
  assert.ok(look > at, 'before the look');
  assert.equal(times(background, '\nvoid flushQueue();\n'), 1, 'the one look of a worker that starts');
  /* the three things the worker does with an alarm: set it, take it away, be started for it */
  assert.equal(times(code(background), 'chrome.alarms'), 3);
});

test('nothing else names an alarm: not the libraries (what a look decides, the ten minutes, the sentences), not the options page, not the page script; a save that ends as not saved asks for a notification where it did (extension#30)', () => {
  const lib = readdirSync(new URL('../../src/lib/', import.meta.url)).filter((name) => name.endsWith('.ts'));
  assert.ok(lib.includes('queue.ts') && lib.includes('messages.ts') && lib.includes('notsaved.ts'), lib.join());
  for (const path of [...lib.map((name) => `lib/${name}`), 'options.ts', 'page.ts', 'options.html']) {
    assert.ok(!/alarm|\bWAKE\b|wakeLater|wakeNoMore|wakeAgain/i.test(read(path)), path);
  }
  for (const locale of readdirSync(new URL('../../src/_locales/', import.meta.url))) {
    assert.ok(!/alarm|闹钟/i.test(read(`_locales/${locale}/messages.json`)), `no word of the interface is about it: ${locale}`);
  }
  const background = read('background.ts');
  /* the one place a notification is asked for, as before; the functions of the alarm ask for none and say nothing */
  assert.equal(times(code(background), 'chrome.notifications.create('), 1);
  for (const name of ['function wakeLater(', 'function wakeNoMore(']) {
    assert.ok(!/\bsay\(|\btell\(|elsewhere\(|toast\(|notifications|setBadge|\bsend\(|api\.|fetch\(/.test(whole(background, name)), name);
  }
  const ended = background.slice(background.indexOf('const ended = async'), background.indexOf('/** Sends what is waiting, silently.'));
  assert.ok(ended.length > 100 && !/alarm|wake/i.test(ended), 'a queued save that ends: nothing in it knows what started the worker');
});

test('README.md: one row for `alarms` in the table of what the extension can see, in the settled words, after the row for `notifications`; the rows are the manifest\'s permissions in their order, then its host (extension#30)', () => {
  const text = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  /* the user-experience review's sentence (the ticket's comment 8256333212), put here by program from that comment */
  const row = '| `alarms` | 排着队的条目过一会儿自己再送一次，不用你再按 |';
  assert.equal(times(text, `\n${row}\n`), 1, 'the row is in README.md once, whole');
  assert.equal(times(text, 'alarms'), 1, 'and the word nowhere else');
  const from = text.indexOf('\n## 它能看到什么\n');
  const table = text.slice(from, text.indexOf('\n\n', text.indexOf('\n|', from)));
  const rows = table.split('\n').filter((line) => line.startsWith('| `')).map((line) => /^\| `([^`]+)` \|/.exec(line)?.[1]);
  const manifest = JSON.parse(read('manifest.json')) as { permissions: string[]; host_permissions: string[] };
  assert.deepEqual(rows, [...manifest.permissions, ...manifest.host_permissions]);
  /* the English sentence of that comment is for a page that has this table in English; this README has it in Chinese only */
  assert.ok(!/Sends a queued item again by itself/.test(text));
});
