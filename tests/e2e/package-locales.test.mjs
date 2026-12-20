/* extension#18. What the package holds under _locales/, looked at as files. No browser is started here, and
   nothing is imported that could start one.

   A browser set to Traditional Chinese does not fall back from zh_TW to zh_CN: with no zh_TW it shows the default
   language, English (docs/pitfalls.md, line 22, the entry on `zh_TW`). So the build copies zh_CN as zh_TW
   (build.mjs, line 130: `cpSync(at('src/_locales/zh_CN'), join(out, '_locales/zh_TW'), …)`). Nothing held that
   copy until now: a build that stopped making it, or made it from something else, would have shown English, or
   other words, to those users without a red anywhere.

   It is run with the browser cases because it needs what they need: `npm run test:e2e` builds dist/ and the ZIP
   beside it first. The ZIP is read with the system's `unzip`, the way a person unpacking it does. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
/** every file under `dir`, as paths from it, sorted */
const filesOf = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => relative(dir, join(d.parentPath, d.name)).split(sep).join('/'))
    .sort();
const source = join(root, 'src/_locales/zh_CN');
const names = filesOf(source);
const LOCALES = ['en', 'zh_CN', 'zh_TW'];

test('the package, in dist/: _locales/zh_TW is zh_CN, file for file and byte for byte (extension#18)', () => {
  assert.ok(names.includes('messages.json'), 'the source has its catalogue');
  const [cn, tw] = ['dist/_locales/zh_CN', 'dist/_locales/zh_TW'].map((p) => join(root, p));
  assert.deepEqual(filesOf(cn), names, 'dist/_locales/zh_CN: the same files as the source');
  assert.deepEqual(filesOf(tw), names, 'dist/_locales/zh_TW: the same files as zh_CN');
  for (const name of names) {
    const bytes = readFileSync(join(source, name));
    assert.ok(readFileSync(join(cn, name)).equals(bytes), `dist/_locales/zh_CN/${name} is the source's, byte for byte`);
    assert.ok(readFileSync(join(tw, name)).equals(bytes), `dist/_locales/zh_TW/${name} is zh_CN's, byte for byte`);
  }
  /* and the locales of the package are these three and no other */
  assert.deepEqual(readdirSync(join(root, 'dist/_locales')).sort(), LOCALES);
});

test('the package, in the ZIP the build wrote: _locales/zh_TW is zh_CN, file for file and byte for byte (extension#18)', () => {
  const version = JSON.parse(readFileSync(join(root, 'dist/manifest.json'), 'utf8')).version;
  const zip = join(root, `keepessence-extension-${version}.zip`);
  const listed = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' })
    .split('\n')
    .filter((n) => n && !n.endsWith('/'));
  const under = (locale) =>
    listed
      .filter((n) => n.startsWith(`_locales/${locale}/`))
      .map((n) => n.slice(`_locales/${locale}/`.length))
      .sort();
  assert.deepEqual(under('zh_CN'), names, 'the ZIP, _locales/zh_CN: the same files as the source');
  assert.deepEqual(under('zh_TW'), names, 'the ZIP, _locales/zh_TW: the same files as zh_CN');
  const inZip = (name) => execFileSync('unzip', ['-p', zip, name], { maxBuffer: 16 * 1024 * 1024 });
  for (const name of names) {
    const bytes = readFileSync(join(source, name));
    assert.ok(inZip(`_locales/zh_CN/${name}`).equals(bytes), `the ZIP's _locales/zh_CN/${name} is the source's, byte for byte`);
    assert.ok(inZip(`_locales/zh_TW/${name}`).equals(bytes), `the ZIP's _locales/zh_TW/${name} is zh_CN's, byte for byte`);
  }
  assert.deepEqual([...new Set(listed.filter((n) => n.startsWith('_locales/')).map((n) => n.split('/')[1]))].sort(), LOCALES);
});
