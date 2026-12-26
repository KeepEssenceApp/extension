import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

/* extension#66 (the user-experience review on extension PR #65, comment 8085815874). The button "Disconnect" says a
   longer word while its answer is out (extension#62); it grew with it, and the hint to its right moved sideways and
   back. Now the button is as wide as the wider of its two words, whichever it says. How: both words stand in the
   button besides the one it says, on lines of no height that are not drawn and not read out, and the button takes
   the widest. The words come from the catalogue: the stylesheet names the two entries, and the browser puts their
   words in for the language of the interface when it loads a stylesheet of an extension (the same way it reads the
   manifest). So no width is written anywhere and no script measures one, in either language.

   What these cases hold is what can be told from the files; that the button really is that wide, that nothing
   beside it moves and that the other word is not read out is measured in the browser
   (tests/e2e/disconnecting.test.mjs). */
const read = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
const css = read('options.css');
/** the stylesheet's rules, without its comments: [what a rule is for, what it says] */
const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => [(m[1] ?? '').trim(), (m[2] ?? '').trim()] as const);
/** the entries of the catalogue that a text names the way the browser looks for them */
const named = (text: string) => [...text.matchAll(/__MSG_([A-Za-z0-9_@]+)__/g)].map((m) => m[1] ?? '');

test('the button "Disconnect" holds both its words, unseen and not read out, and takes the width of the wider: three rules for this button only, and no width written in any of them (extension#66)', () => {
  const forTheButton = rules.filter(([selector]) => selector.includes('#disconnect'));
  assert.deepEqual(forTheButton, [
    ['#disconnect::before, #disconnect::after', 'display: block; height: 0; overflow: hidden; visibility: hidden; white-space: nowrap;'],
    ['#disconnect::before', 'content: "__MSG_opt_disconnect__" / "";'],
    ['#disconnect::after', 'content: "__MSG_opt_disconnecting__" / "";'],
  ]);
  /* no width, by whatever name, and no length but the height of nothing */
  for (const [selector, says] of forTheButton) {
    assert.ok(!/width|inline-size|flex|\bmin-|\bmax-|padding|margin/.test(says), `${selector}: no width is written`);
    assert.deepEqual(says.match(/\d[\d.]*[a-z%]*/g) ?? [], selector.includes(',') ? ['0'] : [], `${selector}: no number but the height of nothing`);
  }
  /* only this button: nothing else in the stylesheet puts anything before or after an element's own text */
  assert.deepEqual(
    rules.filter(([selector, says]) => /::?(before|after)/.test(selector) || /\bcontent\s*:/.test(says)).map(([selector]) => selector),
    ['#disconnect::before, #disconnect::after', '#disconnect::before', '#disconnect::after'],
  );
  assert.ok(!rules.some(([selector, says]) => /ghost/.test(selector) && /content|width/.test(says)), 'the other buttons of its kind keep the width of their own word');
});

test('the two words in the stylesheet are the catalogue\'s own entries, the ones the button says, and each can stand between quotation marks as it is, in both languages (extension#66)', () => {
  /* the stylesheet names these two and nothing else, its comments included: a name the catalogue does not have would
     stop the browser putting the words in */
  assert.deepEqual(named(css), ['opt_disconnect', 'opt_disconnecting']);
  assert.deepEqual(named(read('tokens.css')), []);
  for (const locale of ['zh_CN', 'en'] as const) {
    const messages = JSON.parse(read(`_locales/${locale}/messages.json`)) as Record<string, { message?: string; placeholders?: unknown }>;
    for (const name of named(css)) {
      const word = messages[name]?.message ?? '';
      assert.ok(word.length > 0, `${locale} has ${name}`);
      /* the word is put between the quotation marks of the stylesheet as it is: none of these may be in it */
      assert.ok(!/["\\\n\r\f]/.test(word), `${locale} ${name} holds no quotation mark, backslash or line break: ${word}`);
      assert.ok(!/__MSG_|\$/.test(word) && messages[name]?.placeholders === undefined, `${locale} ${name} is a plain word, with nothing to be put into it`);
    }
  }
  /* the same two entries the page's script puts on the button, and it is still the only place that does */
  const options = read('options.ts');
  assert.ok(options.includes("$('disconnect').textContent = t(waiting ? 'opt_disconnecting' : 'opt_disconnect');"));
  assert.ok(read('manifest.json').includes('"default_locale": "en"'), 'the extension has a catalogue for the browser to read');
});

test('nothing measures the button or writes a width for it: the page\'s script reads no size and sets no style, and the document has the button and its hint as they were (extension#66)', () => {
  const options = read('options.ts');
  assert.ok(!/\.style\b|offsetWidth|clientWidth|scrollWidth|getBoundingClientRect|getComputedStyle|setProperty/.test(options), 'the script neither measures nor styles anything');
  const html = read('options.html');
  assert.ok(
    html.includes('      <div class="row">\n        <button id="disconnect" class="ghost" data-i18n="opt_disconnect"></button>\n        <span class="hint" data-i18n="opt_disconnect_hint"></span>\n      </div>\n'),
    'the button with its own word, and the hint right after it in the same row; nothing else in the button, and no style on either',
  );
  assert.ok(!/style=/.test(html) && !/<style/.test(html), 'the document carries no style of its own');
});
