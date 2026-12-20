import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import { ASSET, checkZipVersion, generateNotes, INSTALL_NOTES, installNotes, installText, zipVersion } from '../../dev/release-zip.mjs';

// extension#8: the v1.2.1 and v1.2.2 ZIPs both said 1.0.0 in manifest.json. The release now builds the ZIP as the
// version it is about to get and checks that file before it is uploaded (dev/release-zip.mjs). The ZIPs here are
// written by this test, not by build.mjs: the check has to read a ZIP whoever wrote it. The real build is rehearsed
// by the "release ZIP drill" step of .github/workflows/ci.yml.
const dir = mkdtempSync(join(tmpdir(), 'ke-release-zip-'));
after(() => rmSync(dir, { recursive: true, force: true }));

/** A ZIP with the files stored uncompressed: just enough for `unzip -p`. */
function storedZip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8');
    const nameBytes = Buffer.from(name, 'utf8');
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    head.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(offset, 42);
    parts.push(head, nameBytes, data);
    central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

let n = 0;
const zipOf = (files: Record<string, string>): string => {
  const path = join(dir, `z${n++}.zip`);
  writeFileSync(path, storedZip(files));
  return path;
};
const withVersion = (version: unknown): string => zipOf({ 'manifest.json': JSON.stringify({ manifest_version: 3, name: 'KeepEssence', version }), 'options.html': '<p>x</p>' });

test('the check reads manifest.version out of the ZIP', () => {
  assert.equal(zipVersion(withVersion('1.2.3')), '1.2.3');
});

test('a ZIP whose manifest.version is the release version (the tag without the v) passes', () => {
  assert.equal(checkZipVersion(withVersion('1.2.3'), '1.2.3'), '1.2.3');
});

test('a ZIP that says 1.0.0 fails for the next release, and the message names both versions', () => {
  // exactly what v1.2.1 and v1.2.2 were
  assert.throws(() => checkZipVersion(withVersion('1.0.0'), '1.2.3'), /says version 1\.0\.0, but this release is 1\.2\.3 \(tag v1\.2\.3\)/);
});

test('only an exact match passes: not a prefix, not a longer version, not a prerelease', () => {
  for (const found of ['1.2', '1.2.30', '1.2.3.0', '1.2.3-beta.1', ' 1.2.3', '01.2.3']) {
    assert.throws(() => checkZipVersion(withVersion(found), '1.2.3'), /but this release is 1\.2\.3/, found);
  }
});

test('a ZIP that cannot say its version fails instead of passing by default', () => {
  assert.throws(() => checkZipVersion(zipOf({ 'options.html': '<p>x</p>' }), '1.2.3'), /cannot read manifest\.json/);
  assert.throws(() => checkZipVersion(zipOf({ 'manifest.json': '{ not json' }), '1.2.3'), /is not JSON/);
  assert.throws(() => checkZipVersion(zipOf({ 'manifest.json': '{"name":"KeepEssence"}' }), '1.2.3'), /has no version/);
  assert.throws(() => checkZipVersion(withVersion(3), '3'), /has no version/); // a number is not a version string
  const notAZip = join(dir, 'not-a-zip.zip');
  writeFileSync(notAZip, 'this is text');
  assert.throws(() => checkZipVersion(notAZip, '1.2.3'), /cannot read manifest\.json/);
  assert.throws(() => checkZipVersion(join(dir, 'missing.zip'), '1.2.3'), /cannot read manifest\.json/);
});

/* The command line is how a person re-checks a ZIP (node dev/release-zip.mjs --check <zip> <version>). It must
   answer the same whether the script is reached by its real path or through a symlink (on a Mac /tmp is one):
   by the old test of "am I the script that was started" it silently did nothing there and exited 0. */
test('the command refuses a wrong ZIP, accepts a right one and prints its usage, by the real path and through a symlink', () => {
  const real = fileURLToPath(new URL('../../dev', import.meta.url));
  const link = join(dir, 'dev-link');
  symlinkSync(real, link);
  const run = (script: string, args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  for (const script of [join(real, 'release-zip.mjs'), join(link, 'release-zip.mjs')]) {
    const wrong = run(script, ['--check', withVersion('1.0.0'), '9.9.9']);
    assert.equal(wrong.status, 1, `${script}: a ZIP that says 1.0.0 is refused for 9.9.9`);
    assert.match(wrong.stderr, /^FAIL: .*says version 1\.0\.0, but this release is 9\.9\.9 \(tag v9\.9\.9\)/);
    const right = run(script, ['--check', withVersion('9.9.9'), '9.9.9']);
    assert.equal(right.status, 0, `${script}: a ZIP that says 9.9.9 passes for 9.9.9`);
    assert.match(right.stdout, /^ok: .* says version 9\.9\.9, the same as the release 9\.9\.9/);
    const nothing = run(script, []);
    assert.equal(nothing.status, 1, `${script}: no arguments is a usage error, not a pass`);
    assert.match(nothing.stderr, /usage: node dev\/release-zip\.mjs/);
  }
});

test('.releaserc.json runs the check before anything is published, on the file it uploads', () => {
  const rc = JSON.parse(readFileSync(new URL('../../.releaserc.json', import.meta.url), 'utf8'));
  const names: string[] = rc.plugins.map((p: string | [string, unknown]) => (typeof p === 'string' ? p : p[0]));
  assert.ok(names.includes('./dev/release-zip.mjs'), 'the check is a plugin of the release');
  const github = rc.plugins.find((p: unknown) => Array.isArray(p) && p[0] === '@semantic-release/github');
  assert.deepEqual(
    github[1].assets.map((a: { path: string }) => a.path),
    [ASSET],
    'the Release uploads the file the check reads, and only that file',
  );
  // extension#38: the page lists a file under its `label` when it has one, and under its file name when it has none.
  // Step 1 tells a person to download `keepessence-extension.zip`, so the item on the page has to be called that.
  for (const a of github[1].assets) assert.deepEqual(Object.keys(a), ['path'], 'an asset is its path and nothing else: no display name');
});

/* extension#16, extension#22: the extension is in no store, so the page of every release says how to install the ZIP
   and connect it, and that an extension loaded unpacked never updates itself. The release run writes it (the
   `generateNotes` step of this plugin), so no release page is edited by hand.
   The words are the user-experience review's. Steps 1 to 3 are extension#22's. Steps 5 and 6 and the paragraph about
   updating are extension#38's, taken from the ticket by program. Step 4 is extension#38's up to the folder to choose;
   the sentence that says which folder it is was written with extension#38 and listed there for the review to read.
   extension#43: the steps are Chrome's, and where Edge differs the review's words follow at once: a sentence in
   steps 3 and 6 and in the paragraph about updating, and in step 4 Edge's name for the button inside the brackets
   that give the other name (EDGE below holds each one, taken from that ticket and from the review's answer on its
   pull request by program); step 4's last sentence, for a folder chosen one level off, is that ticket's too and
   quotes no browser. The apostrophes are the curly ones throughout (the review, on the pull request). Punctuation and
   quotation marks count: one character changed here is a change of wording, and that needs a new ruling, not an
   edit. */
const SETTLED = {
  zh: {
    steps: [
      '1. 下载下面的 `keepessence-extension.zip`，解压到一个以后不会删的文件夹。',
      '2. 在浏览器地址栏打开 `chrome://extensions`（Edge 是 `edge://extensions`，Brave 是 `brave://extensions`）。',
      '3. 打开右上角的「开发者模式」。（Edge 上叫「开发人员模式」，开关在页面左下角。）',
      '4. 开了「开发者模式」后，上面会多出一排按钮。点「加载未打包的扩展程序」（有的版本写的是「加载已解压的扩展程序」，Edge 上是「加载解压缩的扩展」），选刚才解压出来的那个文件夹。要选的是打开后直接能看到 `manifest.json` 的那个文件夹。浏览器说加载不了，就是选错了一层：往里或往外换一层再选，不用重新下载。',
      '5. 浏览器会自己打开扩展的选项页，上面有一个短码。点「打开 KeepEssence」（没登录会先让你登录），在打开的页面上核对短码，点「允许」。',
      '6. 看工具栏右边有没有 KeepEssence 的按钮。工具栏上没看到它，就点拼图图标，在「存入到 KeepEssence」旁边点一下图钉。Edge 上一定要做这一步。以后点这个按钮一下，就存入当前网页。',
    ],
    update: '这样装的扩展不会自己更新。出新版时：再下载，解压到同一个文件夹（盖掉旧的），回到第 2 步那一页，在「存入到 KeepEssence」那张卡片的右下角点圆箭头（鼠标放上去显示「重新加载」）。（Edge 上是一个写着「重新加载」的按钮。）卡片上的版本号变了就是更新好了，不用重新接入。扩展的选项页开着的话会被关掉，这是正常的。',
  },
  en: {
    steps: [
      '1. Download `keepessence-extension.zip` below and unpack it into a folder you will keep.',
      '2. Open `chrome://extensions` in the address bar (`edge://extensions` in Edge, `brave://extensions` in Brave).',
      '3. Switch on “Developer mode” at the top right. (In Edge the switch is at the bottom left.)',
      '4. Click “Load unpacked” and choose the folder you just unpacked. Pick the folder that shows `manifest.json` as soon as you open it. If the browser says it can’t load it, you picked the wrong level: choose the folder one level in or out. No need to download again.',
      '5. The browser opens the extension’s options page by itself, showing a short code. Press “Open KeepEssence” (you are asked to sign in first if you aren’t), check the short code on the page that opens, and press Allow.',
      '6. Look for the KeepEssence button at the right of the toolbar. If it isn’t on the toolbar, click the puzzle icon and pin “Save to KeepEssence”. In Edge you always need this step. From then on, one click on that button saves the page you are on.',
    ],
    update: 'An extension installed this way does not update itself. For a new version: download it again, unpack it into the same folder (replacing the old files), go back to the page from step 2 and click the round arrow at the bottom right of the “Save to KeepEssence” card (hovering over it shows “Reload”). (In Edge it is a button that says Reload.) When the version number on the card changes, the update is done; you do not need to connect again. If the extension’s options page was open it is closed, which is expected.',
  },
};
const readme = () => readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
/** README.md from one heading up to another */
const between = (text: string, from: string, to: string) => {
  const [start, end] = [text.indexOf(from), text.indexOf(to)];
  assert.ok(start >= 0 && end > start, `README.md has ${JSON.stringify(from)} and, after it, ${JSON.stringify(to)}`);
  return text.slice(start, end);
};

test('every release page says how to install, in the settled words: the steps and the paragraph about updating, in Chinese and then in English, after the list of changes', () => {
  const notes = generateNotes();
  assert.equal(notes, installNotes());
  assert.deepEqual(INSTALL_NOTES, SETTLED);
  assert.equal(notes, `### 装上 · Install\n\n${installText('zh')}\n\n${installText('en')}\n`);
  for (const lang of ['zh', 'en'] as const) {
    const { steps, update } = SETTLED[lang];
    assert.equal(installText(lang), `${steps.join('\n')}\n\n${update}`);
    // six steps, numbered, one to a line; then one paragraph
    assert.deepEqual(steps.map((s) => s.slice(0, 3)), ['1. ', '2. ', '3. ', '4. ', '5. ', '6. ']);
    for (const line of [...steps, update]) assert.ok(!line.includes('\n'), line);
    // the file a person is told to download is the file the release uploads
    assert.ok(steps[0]?.includes(`\`${ASSET}\``));
  }
  // it does not update itself: every version is downloaded, unpacked and reloaded by hand
  assert.match(SETTLED.zh.update, /^这样装的扩展不会自己更新。/);
  assert.match(SETTLED.en.update, /^An extension installed this way does not update itself\. /);
  // a release page is not the place for a credential, an account or an address other than the browser's own pages
  assert.ok(!/https?:\/\//.test(notes));
});

/* The text that a release writes about installing is held whole: its length and its digest, so that not one
   character of it moves without this case saying so (extension#28). extension#38 changed steps 4 to 6 and the
   paragraph about updating (2998 bytes, sha256 3b83e20835189f8f4c5f1f1ed01236ddcf9c878c8be46d6b292d345a6cbd9a4d; no
   version was published with that text). extension#43 added what is said about Edge and changed step 4's last
   sentence, so the two values are those of the new text. The pages of v1.2.6 and v1.2.7 carry the text as it was
   before both (1845 bytes, sha256 03be8773182e2828b71d6dd37163dae9fb49e6eccbb3fd7379b5c0aeb5dbb29a; read back from
   GitHub on 2026-12-19 and compared by program) and stay as they were published: a page that is out is not edited
   to follow. */
test('the release page text is held whole, by its length and its digest: not one character moves unseen (extension#28, extension#38, extension#43)', () => {
  const notes = installNotes();
  assert.equal(generateNotes(), notes);
  assert.equal(Buffer.byteLength(notes), 3249);
  assert.equal(createHash('sha256').update(notes).digest('hex'), '0594c5f1f600a9679f56e304a225bae4ece449407018677fbae38c65b5facd38');
});

/* extension#38, extension#43, step 4. A person who chose the wrong folder has to be able to tell that it is the
   choice and not the download: which folder it is (the one that shows `manifest.json` when opened), and what to do
   when the browser does not load it (one level in or out, choose again, no new download). In which direction is not
   said: that differs with how the ZIP was unpacked. extension#43: the last sentence is the review's and quotes no
   browser. The sentence a browser shows was read in one browser and one language only (Edge's English has no such
   line, and nobody has seen Edge's Chinese), so the step says what happened in its own words. */
test('step 4 says which folder to choose and what to do when the browser does not load it, in either direction and without quoting a browser (extension#38, extension#43)', () => {
  const [zh, en] = [SETTLED.zh.steps[3] ?? '', SETTLED.en.steps[3] ?? ''];
  assert.ok(zh.endsWith('要选的是打开后直接能看到 `manifest.json` 的那个文件夹。浏览器说加载不了，就是选错了一层：往里或往外换一层再选，不用重新下载。'));
  assert.ok(en.endsWith('choose the folder you just unpacked. Pick the folder that shows `manifest.json` as soon as you open it. If the browser says it can’t load it, you picked the wrong level: choose the folder one level in or out. No need to download again.'));
  // in English the only words in quotation marks are the button's
  assert.deepEqual(en.match(/“[^”]*”/g), ['“Load unpacked”']);
  // the wording that gave one direction only is in neither place; nor is the one that quoted the browser's sentence
  for (const old of ['是选错了一层：要选的是', 'one level too high', '清单文件缺失或不可读取', 'manifest file is missing or unreadable', '是选错了文件夹', 'you chose the wrong folder'])
    assert.ok(!installNotes().includes(old) && !readme().includes(old), old);
});

/* extension#43: the steps are written for Chrome; where Edge differs, the review's words follow at once, and Edge
   gets no part of its own. Each piece is held here word for word (taken from the ticket by program), with what it
   follows. In step 4 it is not a sentence of its own: Edge's name for the button stands in the brackets that give
   the other name some versions show, straight after the button it names (the review's answer on the pull request;
   a sentence after "choose the folder" was half a sentence away from what it named). In English nothing is added
   to step 4: both browsers say "Load unpacked". Whether Edge's English interface uses the same words as Chrome's
   was not looked at in a window. */
const LOAD_ZH = '点「加载未打包的扩展程序」（有的版本写的是「加载已解压的扩展程序」，Edge 上是「加载解压缩的扩展」），选刚才解压出来的那个文件夹。';
const EDGE = {
  zh: {
    developer: '（Edge 上叫「开发人员模式」，开关在页面左下角。）',
    load: 'Edge 上是「加载解压缩的扩展」',
    pin: '工具栏上没看到它，就点拼图图标，在「存入到 KeepEssence」旁边点一下图钉。Edge 上一定要做这一步。',
    reload: '（Edge 上是一个写着「重新加载」的按钮。）',
  },
  en: {
    developer: '(In Edge the switch is at the bottom left.)',
    load: null,
    pin: 'If it isn’t on the toolbar, click the puzzle icon and pin “Save to KeepEssence”. In Edge you always need this step.',
    reload: '(In Edge it is a button that says Reload.)',
  },
};

test('where Edge differs, it is said straight after what it belongs to: the switch, the button that loads the folder, the pin, and the reload; nothing is added to the English step 4 (extension#43)', () => {
  const once = (text: string, part: string, what: string) => assert.equal(text.split(part).length, 2, `${what}: ${part}`);
  const { zh, en } = SETTLED;
  // step 3: the switch, straight after the sentence that names it
  assert.equal(zh.steps[2], `3. 打开右上角的「开发者模式」。${EDGE.zh.developer}`);
  assert.equal(en.steps[2], `3. Switch on “Developer mode” at the top right. ${EDGE.en.developer}`);
  // step 4: Edge's name for the button, in the brackets straight after the button, before the folder is chosen
  assert.ok(LOAD_ZH.includes(`（有的版本写的是「加载已解压的扩展程序」，${EDGE.zh.load}），选`));
  once(zh.steps[3] ?? '', `上面会多出一排按钮。${LOAD_ZH}要选的是`, 'step 4');
  // the sentence of its own that stood after the folder is gone, here and in README.md
  for (const old of ['（Edge 上叫「加载解压缩的扩展」。）', 'Edge 上叫「加载解压缩的扩展」']) assert.ok(!installNotes().includes(old) && !readme().includes(old), old);
  assert.ok(!(en.steps[3] ?? '').includes('Edge'), 'the English step 4 says nothing about Edge');
  // step 6: the sentence about pinning is replaced; what stands before it and after it is as it was
  assert.equal(zh.steps[5], `6. 看工具栏右边有没有 KeepEssence 的按钮。${EDGE.zh.pin}以后点这个按钮一下，就存入当前网页。`);
  assert.equal(en.steps[5], `6. Look for the KeepEssence button at the right of the toolbar. ${EDGE.en.pin} From then on, one click on that button saves the page you are on.`);
  // updating: straight after the sentence about the round arrow
  once(zh.update, `右下角点圆箭头（鼠标放上去显示「重新加载」）。${EDGE.zh.reload}卡片上的版本号变了`, 'updating');
  once(en.update, `(hovering over it shows “Reload”). ${EDGE.en.reload} When the version number`, 'updating');
  // each sentence is on a release page once and in README.md's part once, in its language
  const section = between(readme(), '\n## 装上\n', '\n## 接入\n');
  for (const lang of ['zh', 'en'] as const)
    for (const part of Object.values(EDGE[lang])) if (part) for (const [text, what] of [[installNotes(), 'a release page'], [section, 'README.md']] as const) once(text, part, `${lang}, ${what}`);
  // Edge is named in these sentences and in step 2's address, nowhere else: it has no part of its own
  assert.equal(installText('zh').split('Edge').length - 1, 5);
  assert.equal(installText('en').split('Edge').length - 1, 4);
  // no straight apostrophe and no straight quotation mark anywhere in what is said about installing
  for (const text of [installNotes(), section]) assert.ok(!/['"]/.test(text), text.match(/.{0,30}['"].{0,30}/)?.[0] ?? '');
});

/* extension#28: README.md and a release page differ in step 1, and nowhere else. On a release page the file is in the
   list under the text, so step 1 says "below" (SETTLED above). README.md has no such list: there the name of the file
   is itself the link to the latest release's file, and nothing says "below". Both first steps are held word for word,
   each where it belongs. README.md's are the user-experience review's (extension#22, comment 7864943880); the address
   is the one GitHub gives the latest release's file. */
const README_STEP_1 = {
  zh: '1. 下载 [keepessence-extension.zip](https://github.com/KeepEssenceApp/extension/releases/latest/download/keepessence-extension.zip)，解压到一个以后不会删的文件夹。',
  en: '1. Download [keepessence-extension.zip](https://github.com/KeepEssenceApp/extension/releases/latest/download/keepessence-extension.zip) and unpack it into a folder you will keep.',
};
/** What README.md says in one language: its own step 1, then steps 2 to 6 and the paragraph about updating exactly as a release page says them. */
const readmeInstallText = (lang: 'zh' | 'en') => `${[README_STEP_1[lang], ...SETTLED[lang].steps.slice(1)].join('\n')}\n\n${SETTLED[lang].update}`;

test('README.md says how to install in the release page\'s words, word for word, in Chinese and in English; only step 1 differs, where the name of the file is the link to it (extension#22, extension#28)', () => {
  const section = between(readme(), '\n## 装上\n', '\n## 接入\n');
  for (const lang of ['zh', 'en'] as const) {
    // one language's part in one piece: README.md's step 1, then the release page's text
    assert.ok(section.includes(`\n\n${readmeInstallText(lang)}\n\n`), `README.md does not say (${lang}):\n${readmeInstallText(lang)}`);
    // from step 2 to the end it is what a release page says, character for character
    const fromStep2 = installText(lang).slice(installText(lang).indexOf('\n') + 1);
    assert.ok(fromStep2.startsWith('2. ') && fromStep2.endsWith(SETTLED[lang].update));
    assert.ok(section.includes(`\n${fromStep2}\n\n`), `README.md does not say, as the release page does, from step 2 on (${lang}):\n${fromStep2}`);
    // each first step is only where it belongs
    assert.ok(!section.includes(SETTLED[lang].steps[0] ?? ''), `the release page's step 1 ("below") is not in README.md (${lang})`);
    assert.ok(!installNotes().includes(README_STEP_1[lang]), `README.md's step 1 is not on a release page (${lang})`);
  }
  // the two first steps are one sentence, apart from how the file is named: a link here, "below" and its name there
  const link = `[${ASSET}](https://github.com/KeepEssenceApp/extension/releases/latest/download/${ASSET})`;
  assert.equal(README_STEP_1.zh.replace(` ${link}`, `下面的 \`${ASSET}\``), SETTLED.zh.steps[0]);
  assert.equal(README_STEP_1.en.replace(link, `\`${ASSET}\` below`), SETTLED.en.steps[0]);
  // the link is in step 1, once in each language, and nowhere else in this part: the line under the steps is gone
  assert.equal(section.split(link).length - 1, 2, 'the link to the file is in step 1 of each language, and only there');
  assert.equal(section.split('releases/latest').length - 1, 2, 'no other link to the latest release in this part');
  assert.ok(!section.includes('下载 · Download'), 'the line under the steps is gone');
  // the steps are said once: building it yourself points at them and does not say them again in other words
  for (const lang of ['zh', 'en'] as const) assert.equal(section.split(SETTLED[lang].steps[2] ?? '').length, 2, `step 3 is in README.md once (${lang})`);
  assert.ok(!section.includes('点「加载已解压的扩展程序」，选'), 'the earlier wording of loading it is gone');
  // extension#38: so are the earlier wordings of steps 5 and 6 and of updating, here and on a release page
  for (const old of [
    '点「打开 KeepEssence」，在打开的页面上核对短码',
    '把「存入到 KeepEssence」固定到工具栏',
    '在扩展的卡片上点一下刷新',
    'Press “Open KeepEssence”, check the short code',
    'Click the puzzle-piece icon in the toolbar and pin “Save to KeepEssence”',
    'press the reload button on the extension’s card',
    // extension#43: and the sentence about pinning as extension#38 had it
    '没有，就点拼图图标，在「存入到 KeepEssence」右边点一下图钉。',
    'If it isn’t there, click the puzzle-piece icon and press the pin next to “Save to KeepEssence”.',
  ]) assert.ok(!section.includes(old) && !installNotes().includes(old), old);
  // how to install does not use the product's word for an item's tag
  assert.ok(!section.includes('标签') && !installNotes().includes('标签'));
});

test('README.md says "save only" without the inner word for a tier, and names loading it as step 4 and the browser\'s button do (extension#28)', () => {
  const text = readme();
  assert.ok(text.includes('\n- **只有「只存入」权限**。'), 'what the extension may do, in the settled words');
  assert.ok(!text.includes('「只存入」档'), 'the inner word is gone');
  assert.ok(text.includes('先以「加载未打包的扩展」的方式用。'), 'the status line names it as step 4 does');
  assert.ok(SETTLED.zh.steps[3]?.includes('「加载未打包的扩展程序」'), 'step 4 names the same button');
  // step 4 still gives the other name some versions show, 「加载已解压的扩展程序」; the status line no longer uses it
  assert.ok(!text.includes('「加载已解压的扩展」'), 'the earlier wording of the status line is gone');
});

test('the names the steps quote are the ones the extension shows: the button of the options page, and the extension in the browser\'s menu (extension#22)', () => {
  for (const [lang, locale, open, close] of [['zh', 'zh_CN', '「', '」'], ['en', 'en', '“', '”']] as const) {
    const messages = JSON.parse(readFileSync(new URL(`../../src/_locales/${locale}/messages.json`, import.meta.url), 'utf8')) as Record<string, { message: string }>;
    assert.ok(SETTLED[lang].steps[4]?.includes(`${open}${messages.opt_code_open?.message}${close}`), `${lang}: step 5 names the button as the options page does`);
    assert.ok(SETTLED[lang].steps[5]?.includes(`${open}${messages.ext_name?.message}${close}`), `${lang}: step 6 names the extension as the browser lists it`);
    // extension#38: the paragraph about updating names the card on the browser's page by the same name
    assert.ok(SETTLED[lang].update.includes(`${open}${messages.ext_name?.message}${close}`), `${lang}: the card to reload is named as the browser names it`);
  }
});

/* extension#38: README.md says what the extension asks the browser for, not what the browser lists (loaded unpacked,
   the browser lists nothing), and where a page cannot show the sentence, the mark on the button with a notification
   only when the system allows one. The mark is the one the extension puts there for a save that did not happen. */
test('README.md says what the extension asks the browser for, and the mark on the button where a page cannot show the sentence (extension#38)', () => {
  const text = readme();
  assert.ok(text.includes('把排着队的条目送出去。它向浏览器要的是上面这几样里用户看得见的两样：读写 keepessence.app 上的数据、显示通知。\n'));
  assert.ok(text.includes('\n- 页面不让扩展动的地方（浏览器自己的页面、扩展商店）：工具栏按钮上出一个「!」，几秒后消失；系统允许通知的话，还会发一条通知说原因。\n'));
  for (const old of ['安装时浏览器会列出两项', '工具栏按钮上出一个标记', '再发一条系统通知，说的是同一句话']) assert.ok(!text.includes(old), old);
  const background = readFileSync(new URL('../../src/background.ts', import.meta.url), 'utf8');
  assert.match(background, /const BADGE: Record<Tone, string> = \{[^}]*\bfailed: '!'/, 'the mark README.md names is the one the button gets');
});

test('README.md says how to connect in the settled words, and what disconnecting does as the options page says it (extension#22)', () => {
  const section = between(readme(), '\n## 接入\n', '\n### 自己架设的 KeepEssence\n');
  assert.ok(section.includes('\n2. 点选项页上的「打开 KeepEssence」，在打开的页面上核对短码，点「允许」。也可以在另一台设备上允许：那台设备要有「管理」权限，在 KeepEssence 的「设置 › 设备」里输入这个短码。\n'));
  assert.ok(section.includes('「断开」会撤掉这个浏览器，马上生效。'));
  // the options page says the same (extension#17): 「断开」 is its button, and the sentence is the one under it
  const zh = JSON.parse(readFileSync(new URL('../../src/_locales/zh_CN/messages.json', import.meta.url), 'utf8')) as Record<string, { message: string }>;
  const button = zh.opt_disconnect?.message ?? '';
  const hint = zh.opt_disconnect_hint?.message ?? '';
  assert.ok(button && hint.startsWith(button));
  assert.ok(section.includes(`「${button}」${hint.slice(button.length)}`));
  // the earlier wordings are gone
  for (const old of ['在一台管理档的设备上打开 KeepEssence', '会撤销这个设备，立即生效']) assert.ok(!readme().includes(old), old);
});

test('.releaserc.json lets this plugin add to the release page, after the list of changes', () => {
  const rc = JSON.parse(readFileSync(new URL('../../.releaserc.json', import.meta.url), 'utf8'));
  const names: string[] = rc.plugins.map((p: string | [string, unknown]) => (typeof p === 'string' ? p : p[0]));
  const changes = names.indexOf('@semantic-release/release-notes-generator');
  const install = names.indexOf('./dev/release-zip.mjs');
  assert.ok(changes >= 0 && install > changes, 'semantic-release joins the notes in the order of the plugins');
  const github = rc.plugins.find((p: unknown) => Array.isArray(p) && p[0] === '@semantic-release/github');
  assert.equal(github[1].releaseBodyTemplate, undefined, 'the release page is the notes as they are: nothing rewrites them');
});

test('the command prints what the release page will say about installing', () => {
  const script = fileURLToPath(new URL('../../dev/release-zip.mjs', import.meta.url));
  const out = spawnSync(process.execPath, [script, '--notes'], { encoding: 'utf8' });
  assert.equal(out.status, 0);
  assert.equal(out.stdout, installNotes());
});
