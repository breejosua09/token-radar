// PERISCOPE — token-radar-01 entry program (Node 22+, standard library only).
//
// Reads the sealed DefiLlama snapshot, ranks every pre-token protocol by the
// implied value the model in lib/model.ts derives from the snapshot's own
// figures (TVL, seven-day change, days listed, and the traded peers' market
// cap per TVL), and writes the entry's output directory:
//
//   board.json     the ranked board, {"rows": [...]}
//   data.js        the same board as window.PERISCOPE_DATA, for the dashboard
//   dashboard/     a copy of this repository's dashboard/
//   screenshots/   a copy of this repository's screenshots/
//   dossier.json   buildDossier's dossier of dashboard/ + screenshots/
//
// Run it anywhere; the grader runs it with a read-only repository, CWD=/ and
// MAKEFUN_OUTPUT_DIR pointing at a fresh volume:
//
//   MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json
//
// The output directory itself is never removed: only its contents are
// cleared, one entry at a time. Every file copied into it is left writable,
// so a second run overwrites the first byte for byte.

import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRadarBoard, parseSnapshot, serializeDashboardScript, validateBoard } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const REPO = fileURLToPath(new URL('.', import.meta.url));

// --- arguments ---------------------------------------------------------------

function flagValue(name: string): string | undefined {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === `--${name}` && i + 1 < argv.length) return argv[i + 1];
    if (a.startsWith(`--${name}=`)) return a.slice(name.length + 3);
  }
  return undefined;
}

function fail(message: string): never {
  process.stderr.write(`periscope: ${message}\n`);
  process.exit(2);
}

// --- locations ---------------------------------------------------------------

const inputArg = flagValue('input') ?? '/input';
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) fail(`no snapshot at ${inputFile} (pass --input <snapshot.json|directory>)`);

const outDir = flagValue('output') ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// --- the board ---------------------------------------------------------------

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, dashboardData } = buildRadarBoard(snapshot);
const boardProblem = validateBoard(board, snapshot);
if (boardProblem !== null) fail(`model board refused: ${boardProblem}`);

// --- output directory: clear its contents, never the directory itself ------

function clearContents(dir: string): void {
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) {
    rmSync(join(dir, name), { recursive: true, force: true });
  }
}

clearContents(outDir);

// --- the board and the dashboard's data --------------------------------------

writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(outDir, 'data.js'), serializeDashboardScript(dashboardData));

// --- dashboard/ and screenshots/ in, copies left writable -------------------

const SHOT_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function copyPlainFiles(fromDir: string, toDir: string): string[] {
  if (!existsSync(fromDir)) return [];
  mkdirSync(toDir, { recursive: true });
  const names: string[] = [];
  for (const name of readdirSync(fromDir)) {
    if (name.startsWith('.')) continue;
    const src = join(fromDir, name);
    if (!statSync(src).isFile()) continue;
    const dst = join(toDir, name);
    copyFileSync(src, dst);
    chmodSync(dst, 0o666);
    names.push(name);
  }
  return names.sort();
}

const dashFiles = copyPlainFiles(join(REPO, 'dashboard'), join(outDir, 'dashboard'));
if (dashFiles.length === 0) fail('dashboard/ is empty: nothing to hand in');
const shots = copyPlainFiles(join(REPO, 'screenshots'), join(outDir, 'screenshots'));
if (shots.length < 3) fail(`screenshots/ holds ${shots.length}: hand in 3 (board, detail, filtered)`);
for (const name of shots) {
  if (!SHOT_NAME.test(name)) fail(`screenshots/${name}: bad image name`);
}

// --- the dossier, written last -----------------------------------------------

const TEXT_MAX_BYTES = 65_536;
try {
  writeFileSync(
    join(outDir, 'dossier.json'),
    buildDossier(outDir, {
      text_max_bytes: TEXT_MAX_BYTES,
      screenshots: { max: 4, max_bytes: 524_288 },
      dashboard: { max_files: 400, max_bytes: 4_194_304 },
    }),
  );
} catch (err) {
  fail(`dossier refused: ${err instanceof Error ? err.message : String(err)}`);
}

process.stdout.write(
  `periscope: ${snapshot.protocols.length} protocols in snapshot, ${snapshot.watchlist.length} on watchlist, ${board.length} rows ranked\n` +
    `periscope: wrote board.json (${board.length} rows), data.js, dashboard/ (${dashFiles.length} files), screenshots/ (${shots.length} images), dossier.json\n`,
);
