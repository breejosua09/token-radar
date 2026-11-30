# PERISCOPE — Implied-value-first token launch radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/breejosua09/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/breejosua09/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)


Entry for make.fun bounty `token-radar-01` (Build the best token launch radar).

## What it is

A Node 22 program (`main.ts`, standard library only) that reads the sealed
DefiLlama snapshot, ranks every pre-token protocol by what its launch would
be worth, and writes a static dashboard:

- `board.json` — 250 ranked rows: the 40-protocol watchlist plus 210
  pre-token protocols below the floor and 40 traded benchmarks. Each row
  carries an implied value and a 5-step farm plan with costs and times.
- `data.js` — the same board as `window.PERISCOPE_DATA` for the dashboard.
- `dashboard/` — board view (search, category/status/watchlist filters,
  sortable columns), detail view per protocol (snapshot facts, model
  breakdown, farm plan), no network.
- `screenshots/` — the board, a protocol detail view, and a filtered view.
- `dossier.json` — built with the kit's `vendor/makefun-board.ts`.

## The model

`lib/model.ts` (periscope-v1) derives each implied value from the snapshot's
own figures only: TVL × a base multiple (the category's median
market-cap-per-TVL among traded peers, shrunk toward the global median
0.246 and clamped to 0.10–0.55) × a momentum multiplier (7-day TVL change)
× a tenure multiplier (days listed, capped at 3 years). No protocol name is
hardcoded. A protocol is said to *record* no token — never that it has none.

## Run it

```sh
MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json
```

Reads `/input/snapshot.json` and writes `/output` by default. The output
directory itself is never removed, only its contents, and copied files are
left writable, so repeated runs overwrite byte for byte.

## Files

| Path | What it is |
| --- | --- |
| `main.ts` | Entry program: snapshot → board → output + dossier |
| `lib/model.ts` | Valuation model (periscope-v1) |
| `vendor/makefun-board.ts` | Kit's dossier library, byte for byte |
| `dashboard/` | Static page: `index.html`, `app.css`, `app.js` |
| `screenshots/` | `1-board.png`, `2-detail.png`, `3-filtered.png` |
| `LICENSE` | MIT |

Suggested entry title: *Implied-value-first radar — 250 protocols ranked,
every watchlist protocol covered, 5-step farm plan each*.
