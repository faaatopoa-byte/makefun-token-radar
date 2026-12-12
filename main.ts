// Token radar entrypoint (Node 22, standard library only, no build step).
//
// Reads the sealed snapshot (/input/snapshot.json, or --input <file|dir>), scores the board with
// the peer-calibrated model in lib/model.ts, and writes to the output directory
// (MAKEFUN_OUTPUT_DIR, --output, or /output):
//   board.json    ranked rows with farm plans and the full model breakdown per row
//   data.js       window.RADAR, the same data for the dashboard page
//   dashboard/    this repository's static page (index.html, app.css, app.js)
//   screenshots/  board, detail and filtered views of that page
//   dossier.json  written last with the vendored buildDossier, byte for byte what the scorer rebuilds
//
// The board is validated against the gate's rules before anything is written, and the run is
// deterministic: the same snapshot always produces the same bytes.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const repoRoot = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const PLAIN_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function fail(message: string, code = 1): never {
  process.stderr.write(`token radar: ${message}\n`);
  process.exit(code);
}

/** Value of --name <value> or --name=<value>, else the fallback. */
function argValue(name: string, fallback: string): string {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === `--${name}` && i + 1 < args.length) return args[i + 1]!;
    if (args[i]!.startsWith(`--${name}=`)) return args[i]!.slice(name.length + 3);
  }
  return fallback;
}

const inputArg = argValue('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  fail(`no snapshot at ${inputFile}; pass --input <snapshot.json|directory> or mount the sealed /input`, 2);
}
const outDir = argValue('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const radar = buildRadar(snapshot);
const issue = boardIssue(radar.rows, snapshot);
if (issue !== null) fail(`the model produced a board the gate refuses: ${issue}`);

/** Copy one directory's regular files, skipping dot names; returns the copied names. */
function copyDirectory(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: radar.rows })}\n`);
writeFileSync(join(outDir, 'data.js'), dataScript(radar));
const pageFiles = copyDirectory(join(repoRoot, 'dashboard'), join(outDir, 'dashboard'));
const shots = copyDirectory(join(repoRoot, 'screenshots'), join(outDir, 'screenshots'));
if (pageFiles.length === 0) fail('dashboard/ is empty: the page is what the judge reads');
if (shots.length < 3) fail(`screenshots/ holds ${shots.length} image(s): hand in 3, board, detail and filtered views`);
for (const name of shots) {
  if (!PLAIN_NAME.test(name)) fail(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters`);
}

// Last, so the dossier describes exactly the dashboard and screenshots just written.
writeFileSync(
  join(outDir, 'dossier.json'),
  buildDossier(outDir, {
    text_max_bytes: TEXT_MAX_BYTES,
    screenshots: SCREENSHOT_CAPS,
    dashboard: { max_files: 400, max_bytes: 4_194_304 },
  }),
);

const s = radar.stats;
process.stdout.write(
  `token radar: snapshot ${radar.as_of}, ${s.total} protocols, ${s.watchlist} watchlist + ${s.early} early = ${s.board} board rows, ${s.live} live set aside\n` +
    `token radar: peer calibration from ${radar.calibration.peers} live protocols, global median mcap/TVL ${radar.calibration.global_median}\n` +
    `token radar: wrote board.json, data.js, dashboard (${pageFiles.length} files), screenshots (${shots.length} images), dossier.json to ${outDir}\n`,
);
