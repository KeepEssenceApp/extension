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

test('nothing measures the button or writes a width for it: the page\'s script sets no style and writes no width, and it asks the browser for a size in one function only, which is asked whether the text of a line of the "not saved" card fits its box and changes nothing (extension#71); the document has the button and its hint as they were (extension#66)', () => {
  const options = read('options.ts');
  /* extension#71. A line of the "not saved" card that is cut gets the browser's own tooltip, and whether a line is
     cut is what the browser laid out: a stylesheet cannot write an attribute, so a script has to ask. One function
     asks, `cut`. It is taken out of the script here, whole, and the rest is held as it was held before, by the same
     list of words. Before extension#71 that list was held over the whole script, with no exception. */
  const cut = /\nfunction cut\(name: HTMLElement\): boolean \{\n[\s\S]*?\n\}\n/.exec(options)?.[0] ?? '';
  assert.ok(cut.length > 60 && cut.length < 400 && options.split('function cut(').length - 1 === 1, 'the one function that asks, declared once');
  const rest = options.replace(cut, '\n');
  assert.equal(rest.length, options.length - cut.length + 1, 'taken out once');
  assert.ok(!/\.style\b|offsetWidth|clientWidth|scrollWidth|getBoundingClientRect|getComputedStyle|setProperty/.test(rest), 'outside that function the script neither measures nor styles anything');
  /* inside it: one word of that list and no other. The two whole-pixel sizes stay out of the script altogether:
     they are rounded, and miss a text that is over its box by less than a pixel (measured, docs/pitfalls.md). */
  assert.ok(!/\.style\b|offsetWidth|clientWidth|scrollWidth|getComputedStyle|setProperty/.test(options), 'none of the other words anywhere in the script, that function included');
  assert.equal(cut.split('getBoundingClientRect').length - 1, 2, 'asked twice: how wide the text is, and how much room it has');
  assert.equal(cut.split('getBoundingClientRect().width').length - 1, 2, 'each time for the width and nothing else');
  assert.ok(!/\.(height|left|right|top|bottom|x|y)\b/.test(cut), 'no other side of a box is looked at');
  /* what it reads is compared on the spot and kept nowhere; it writes nothing and changes nothing */
  assert.ok(cut.includes('  return whole.getBoundingClientRect().width > name.getBoundingClientRect().width;\n}\n'), 'the two widths are compared where they are read, and that is what the function says');
  assert.deepEqual(cut.match(/[^=!<>]=[^=>]/g)?.length ?? 0, 1, 'one name is given a value in it: the range over the line\'s text');
  assert.ok(cut.includes('  const whole = document.createRange();\n  whole.selectNodeContents(name);\n'));
  assert.ok(!/setAttribute|removeAttribute|toggleAttribute|textContent|classList|dataset|hidden|append|prepend|remove\(|replace|insert|focus|scroll|storage|sendMessage|\bt\(/.test(cut), 'it sets no attribute, writes no text, moves nothing and stores nothing');
  /* asked from one place: where the tooltips of the lines are set, for the names of the lines of that card */
  assert.equal(options.split('cut(').length - 1, 2, 'declared once and called once');
  const tips = /\nfunction tips\(\): void \{\n[\s\S]*?\n\}\n/.exec(options)?.[0] ?? '';
  assert.ok(tips.includes("  const names = [...$('not-saved-list').querySelectorAll<HTMLElement>('li > :first-child')];\n  const cutOnes = new Set(names.filter((name) => cut(name)));\n"), 'called for what each line of the "not saved" card shows, and for nothing else');
  /* neither of the two has anything to do with the button "Disconnect", or with any button */
  assert.ok(!/disconnect|button/i.test(cut + tips), 'no button is named where a size is asked for or a tooltip is set');
  /* and no width is written by the script, anywhere: the word stands only in those two readings */
  const code = options.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(code.split(/width/i).length - 1, 2, 'the only widths the script names are the two it reads');
  assert.ok(!/\d\s*px\b|['"`]\d+(\.\d+)?(px|em|rem|%)['"`]/.test(code), 'no length is written in the script');
  const html = read('options.html');
  assert.ok(
    html.includes('      <div class="row">\n        <button id="disconnect" class="ghost" data-i18n="opt_disconnect"></button>\n        <span class="hint" data-i18n="opt_disconnect_hint"></span>\n      </div>\n'),
    'the button with its own word, and the hint right after it in the same row; nothing else in the button, and no style on either',
  );
  assert.ok(!/style=/.test(html) && !/<style/.test(html), 'the document carries no style of its own');
});
