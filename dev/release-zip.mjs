/* The ZIP a release uploads, the one check it has to pass first (extension#8), and how to install it,
   which every release page says (extension#16).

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

/* How to install the ZIP: one paragraph in Chinese, one in English. The extension is in no store, so the
   release page is where a person learns it, and a browser never updates an extension that was loaded
   unpacked: the page of every version has to say so. The sentences are README.md's ("装上") wherever it
   has one; tests/unit/release-zip.test.ts holds them to it. */
export const INSTALL_NOTES = {
  zh:
    '下载下面的 `keepessence-extension.zip`，解压到一个不会删的文件夹。' +
    '打开 `chrome://extensions`（Edge 是 `edge://extensions`，Brave 是 `brave://extensions`），打开右上角的「开发者模式」，点「加载已解压的扩展程序」，选解压出来的那个文件夹。' +
    '装好后浏览器会自己打开扩展的选项页。从拼图图标的菜单里把「存入到 KeepEssence」固定到工具栏。' +
    '这样装的扩展不会自动更新。浏览器记的是目录，不是副本：每出一版，都要自己再下载，解压到同一个文件夹，然后到扩展卡片上点一下刷新。',
  en:
    'Download `keepessence-extension.zip` below and unpack it into a folder you will keep. ' +
    'Open `chrome://extensions` (`edge://extensions` in Edge, `brave://extensions` in Brave), switch on “Developer mode” at the top right, click “Load unpacked” and choose that folder. ' +
    'The browser then opens the extension’s options page by itself. Pin “Save to KeepEssence” to the toolbar from the puzzle-piece menu. ' +
    'An extension installed this way does not update itself. The browser remembers the folder, not a copy: for every new version, download it again, unpack it into the same folder, then press the reload button on the extension’s card.',
};

/** The section of a release page that says how to install: a heading and the two paragraphs. */
export function installNotes() {
  return `### 装上 · Install\n\n${INSTALL_NOTES.zh}\n\n${INSTALL_NOTES.en}\n`;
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
