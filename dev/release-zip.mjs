/* The ZIP a release uploads, the one check it has to pass first (extension#8), and how to install it,
   which every release page says (extension#16, extension#22).

   node dev/release-zip.mjs 1.2.3                 build the ZIP as version 1.2.3 and check it.
                                                  A drill: no tag, no GitHub Release, nothing is published.
   node dev/release-zip.mjs --check <zip> 1.2.3   only check a ZIP
   node dev/release-zip.mjs --notes               print what the release page says about installing

   semantic-release loads this file as a plugin (.releaserc.json). Its `prepare` step runs once the
   next version is known and before the tag and the GitHub Release exist, so when the check throws
   the release stops with nothing published. The browser's extensions page shows manifest.json's
   version, so the ZIP must say the version it is released as. The reader is the system's `unzip`,
   not the build's own ZIP writer: the check sees the file the way a person unpacking it does. */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The file the release uploads; .releaserc.json names the same path for @semantic-release/github. */
export const ASSET = 'keepessence-extension.zip';

/** manifest.json's `version` inside the ZIP, read with `unzip -p`. Throws when it cannot be read. */
export function zipVersion(zip) {
  let text;
  try {
    text = execFileSync('unzip', ['-p', zip, 'manifest.json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error('`unzip` is not installed, so the ZIP cannot be checked');
    // unzip writes its complaint to stdout or to stderr depending on what is wrong
    throw new Error(`cannot read manifest.json from ${zip}: ${[e.stderr, e.stdout].filter(Boolean).join(' ').trim() || e.message}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    throw new Error(`manifest.json in ${zip} is not JSON`);
  }
  if (typeof manifest?.version !== 'string') throw new Error(`manifest.json in ${zip} has no version`);
  return manifest.version;
}

/** Throws unless the ZIP's manifest.version is exactly `version` (the tag without the v). */
export function checkZipVersion(zip, version) {
  const found = zipVersion(zip);
  if (found !== version) throw new Error(`${zip}: manifest.json says version ${found}, but this release is ${version} (tag v${version})`);
  return found;
}

/** Builds keepessence-extension.zip as `version`, then checks that very file. */
export function packageRelease(version) {
  const built = join(root, `keepessence-extension-${version}.zip`);
  const asset = join(root, ASSET);
  // what is checked must have been made by this run, never left over from an earlier one
  rmSync(built, { force: true });
  rmSync(asset, { force: true });
  execFileSync(process.execPath, [join(root, 'build.mjs')], { cwd: root, env: { ...process.env, KE_VERSION: version }, stdio: 'inherit' });
  if (!existsSync(built)) throw new Error(`the build did not make ${built}: does build.mjs still take its version from KE_VERSION?`);
  copyFileSync(built, asset);
  return checkZipVersion(asset, version);
}

/* How to install the ZIP and connect it: numbered steps and one paragraph about updating, in Chinese and in English
   (extension#22, extension#38, extension#43; the words are the user-experience review's). The steps are Chrome's;
   where Edge differs, a sentence follows at once. The extension is in no store, so the release page is where a
   person learns it, and a browser never updates an extension that was loaded unpacked: the page of every version
   has to say so. README.md ("装上") says the same, word for word, from step 2 on; its step 1 does not say
   "below" but makes the file's name the link to it (extension#28). tests/unit/release-zip.test.ts holds the two
   together, and each first step to its own words. */
export const INSTALL_NOTES = {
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

/** One language's part: the steps, one to a line, then the paragraph about updating. README.md has the same text. */
export function installText(lang) {
  const { steps, update } = INSTALL_NOTES[lang];
  return `${steps.join('\n')}\n\n${update}`;
}

/** The section of a release page that says how to install: a heading, then the Chinese part and the English part. */
export function installNotes() {
  return `### 装上 · Install\n\n${installText('zh')}\n\n${installText('en')}\n`;
}

/** The semantic-release step that writes the release page. semantic-release joins what every plugin's
    `generateNotes` returns, in the order of .releaserc.json: the list of changes first, then this. */
export function generateNotes() {
  return installNotes();
}

/** The semantic-release step: runs after the next version is worked out, before anything is published. */
export function prepare(_config, { nextRelease, logger }) {
  logger.log('Packaging the extension as %s', nextRelease.version);
  const found = packageRelease(nextRelease.version);
  logger.log('%s says version %s, the same as the release', ASSET, found);
}

/** True when this file is the script node was started with, rather than a plugin semantic-release loads.
    Both sides as real paths: import.meta.url is one, process.argv[1] is whatever the caller typed, and
    through a symlink (on a Mac /tmp is one) the two differ, which made the command do nothing and exit 0.
    It must not throw: semantic-release loads this file too. */
function isTheCommand() {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isTheCommand()) {
  const [first, zip, version] = process.argv.slice(2);
  try {
    if (first === '--notes' && !zip) process.stdout.write(installNotes());
    else if (first === '--check' && zip && version) console.log(`ok: ${zip} says version ${checkZipVersion(zip, version)}, the same as the release ${version}`);
    else if (first && !first.startsWith('-') && !zip) console.log(`ok: ${ASSET} built as ${packageRelease(first)} and its manifest.json says so`);
    else throw new Error('usage: node dev/release-zip.mjs <x.y.z>   |   node dev/release-zip.mjs --check <zip> <x.y.z>   |   node dev/release-zip.mjs --notes');
  } catch (e) {
    console.error(`FAIL: ${e.message}`);
    process.exit(1);
  }
}
