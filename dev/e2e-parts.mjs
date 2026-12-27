/* Which browser case files one part of the CI job `browser-part` runs (extension#88).

   node dev/e2e-parts.mjs <part> <parts>    print the case files of that part, one on a line
                                            (parts: how many parts there are; part: 1 … parts)

   It only prints. It starts no case and no browser: the step of .github/workflows/ci.yml that runs a part
   hands these names to `node --test` itself.

   A rule, not a list. The case files are the files of tests/e2e/ whose name ends in `.test.mjs` (what
   `npm run test:e2e` runs), sorted by name; the file at place i of that list (counted from 0) goes to
   part (i mod parts) + 1. So every case file is in exactly one part, however many parts there are, and a
   case file that is added later is run without anybody adding its name anywhere. The job `browser` of the
   workflow checks in every run, from what the parts say they ran, that this held. */
import { readdirSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Where the case files are, from the root of the repository. */
export const E2E_DIR = 'tests/e2e';

/** The case files as `tests/e2e/<name>`, sorted by name. The order is by code unit (what `sort()` does
    without a comparer), so it is the same on every machine whatever its language is set to. */
export function caseFiles(root = repo) {
  return readdirSync(join(root, E2E_DIR), { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && entry.name.endsWith('.test.mjs'))
    .map((entry) => `${E2E_DIR}/${entry.name}`)
    .sort();
}

/** The files of one part: those whose place in `files` (from 0), taken mod `parts`, is `part - 1`.
    Throws when the two numbers are not whole numbers with 1 ≤ part ≤ parts. */
export function partOf(files, part, parts) {
  if (!Number.isInteger(parts) || parts < 1) throw new Error(`the number of parts must be a whole number from 1 up, not ${parts}`);
  if (!Number.isInteger(part) || part < 1 || part > parts) throw new Error(`the part must be a whole number from 1 to ${parts}, not ${part}`);
  return files.filter((_, place) => place % parts === part - 1);
}

/** What the command prints: the case files of one part. Throws when the part has no file (more parts than
    case files): `node --test` that is handed no file looks for test files by itself and would run them all. */
export function listPart(part, parts, root = repo) {
  const files = partOf(caseFiles(root), part, parts);
  if (files.length === 0) throw new Error(`part ${part} of ${parts} has no case file: there are fewer case files than parts`);
  return files;
}

const USAGE = 'usage: node dev/e2e-parts.mjs <part> <parts>   (whole numbers, 1 ≤ part ≤ parts; prints the case files of that part)';

/** A whole number from 1 up written in digits and nothing else; anything else is not a number here. */
const whole = (text) => (/^[1-9][0-9]*$/.test(text) ? Number(text) : NaN);

/** Am I the script that was started? Both sides as real paths, as dev/release-zip.mjs does it: import.meta.url
    is one, process.argv[1] is whatever the caller typed (on a Mac /tmp is a symlink). */
function started() {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (started()) {
  const args = process.argv.slice(2);
  try {
    if (args.length !== 2) throw new Error(USAGE);
    const [part, parts] = args.map(whole);
    if (Number.isNaN(part) || Number.isNaN(parts)) throw new Error(USAGE);
    process.stdout.write(listPart(part, parts).map((file) => `${file}\n`).join(''));
  } catch (e) {
    console.error(`FAIL: ${e.message}`);
    process.exit(1);
  }
}
