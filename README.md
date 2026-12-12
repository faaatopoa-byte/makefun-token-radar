# Token Radar

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/faaatopoa-byte/makefun-token-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/faaatopoa-byte/makefun-token-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

A token launch radar for the make.fun `token-radar-01` bounty. It ranks protocols that
record no token yet by an implied value calibrated from the snapshot itself, and gives every
protocol a concrete farm plan with costs and time.

## The model

```
implied value = TVL × peer multiple × momentum × maturity × breadth
```

- **Universe.** All 40 watchlist protocols (TVL at or above the $50M floor, records no token)
  plus 138 "early" protocols below the floor that record no token and pass the same
  cleanliness screen as the watchlist rule: no Bridge / Canonical Bridge / Liquid Staking /
  Liquid Restaking / Restaked BTC / CEX category, no version-marker name, no whole word
  wrapped/staked/staking, no exchange-name prefix. 178 board rows on the sealed snapshot.
  Wrapped or staked products of a token that already trades are set aside, never ranked.
- **Peer multiple.** Live-token protocols in the same snapshot (market cap recorded,
  TVL ≥ $20M; 74 of them) give an mcap/TVL ratio per category, winsorised to 0.01–2.0.
  Each category multiple is its median ratio shrunk toward the global median
  (0.154× on the sealed snapshot) with weight 4, then clamped to 0.02–0.85×. Categories
  with no live peer use the global median. Examples: Dexs 0.85× (7 peers, median 1.44×),
  RWA 0.187×, Lending 0.138×, Onchain Capital Allocator 0.108×. No protocol is boosted
  by name; change the snapshot and the board re-ranks itself.
- **Momentum** = 1 + 0.004 × clamp(7-day TVL change %, −40, 60), so 0.84–1.24×.
- **Maturity** = 0.72 + 0.28 × (1 − exp(−age days / 540)), so time tracked with no token
  recorded counts, saturating near 1.0×; unknown listing date gets 0.86×.
- **Breadth** = 1 + 0.03 × log2(chains, capped at 16), so 1.00–1.12×.
- **Confidence** grades data completeness (age ≥ 1 year, ≥ 3 chains, reported 7-day change,
  TVL at the floor): A = 3–4 signals, B = 2, C = 0–1.
- **Radar score** is a 0–100 log-scale rescaling of implied value for display; rank is by
  implied value, ties broken by slug.

Implied value is the model's claim about what a token would be worth if the record stayed
as it is. It does not predict whether or when a token launches, and a board protocol
*records no token* in the snapshot, which is not proof it has none. Live-token protocols
are shown separately as the calibration peers, never as ranking candidates.

## Farm plans

Seven steps per protocol: setup, core position, weekly rhythm, second-chain activity,
risk check, exit rule, and a log step. The core action is category-specific (LP + swaps
for Dexs, supply + small borrow for Lending, vault deposit for Risk Curators, hedged
margin for Derivatives, and so on), capital is tiered by TVL ($50–$250), hold time is
longer for younger protocols, and every step states its cost and time. The exit rule
triggers if TVL falls more than 30% below the snapshot or a claim ever asks for payment.

## The dashboard

`dashboard/` is a static page with no network and no framework: sortable columns, search,
category and chain filters, a watchlist-only toggle, a minimum-TVL filter, a detail view
per protocol (`#p/<slug>`) with the factor breakdown and farm plan, the full peer
calibration table, and the live-token set kept apart. `#f/<category>` opens the board
pre-filtered.

## Run it

Node 22, standard library only, no install:

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

In the grader, `main.ts` reads `/input/snapshot.json` and writes `/output/board.json`,
`/output/data.js`, copies `dashboard/` and `screenshots/`, and writes
`/output/dossier.json` last with the vendored `buildDossier`. The board is validated
against the gate's rules before anything is written, and runs are deterministic.

## Layout

- `main.ts` — entrypoint: read snapshot, score, validate, write outputs, dossier last.
- `lib/model.ts` — universe screen, peer calibration, scoring, farm plans, board checks.
- `dashboard/` — `index.html`, `app.css`, `app.js` (reads `../data.js`).
- `screenshots/` — board, detail and filtered views of the dashboard.
- `vendor/makefun-board.ts` — make.fun's dossier library, byte-identical to the kit's.
- `.makefun/owner.json` — wallet claim file.
