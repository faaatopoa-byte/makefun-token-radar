// Peer-calibrated token radar model (Node 22, standard library only, erasable TypeScript).
//
// The board is every protocol on the snapshot watchlist plus the "early" set: protocols that
// record no token (mcap, gecko_id and symbol all null), sit below the watchlist floor, and pass
// the same cleanliness screen the watchlist rule uses (no bridge / liquid-staking / CEX category,
// no version-marker name, no wrapped/staked/staking word, no exchange-name prefix). Wrapped or
// staked products of a token that already trades are set aside, never ranked as pre-token.
//
// Implied value is calibrated from the snapshot itself, not from a list of names. Live-token
// protocols in the same file (market cap recorded, TVL at least $20M) give an mcap/TVL ratio per
// category; each category multiple is its median ratio shrunk toward the global median, then
// clamped. A board row's implied value is
//
//   TVL x peer multiple x momentum x maturity x breadth
//
// where momentum reads the 7-day TVL change, maturity rewards time tracked with no token
// recorded, and breadth rewards TVL spread over several chains. It is the model's claim about
// what a token would be worth if the record stayed as it is. It predicts no launch, and a
// protocol here records no token in the snapshot, which is not proof it has none.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  watchlist: boolean;
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  peer_multiple: number;
  momentum_mult: number;
  maturity_mult: number;
  breadth_mult: number;
  confidence: string;
  radar_score: number;
  capital_usd: number;
  hold_days: number;
}

export interface CalibrationRow {
  category: string;
  peers: number;
  median_ratio: number | null;
  multiple: number;
  board_rows: number;
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  ratio: number;
  symbol: string | null;
}

export interface Radar {
  as_of: string;
  floor_usd: number;
  formula: string;
  stats: Record<string, number>;
  calibration: { peers: number; global_median: number; rows: CalibrationRow[] };
  rows: BoardRow[];
  live: LiveRow[];
}

const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const PEER_MIN_TVL = 20_000_000;
const SHRINKAGE_WEIGHT = 4;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const round4 = (v: number): number => Math.round(v * 10_000) / 10_000;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function asNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function asString(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/** Parse and lightly validate the snapshot; unknown or missing fields degrade, never crash. */
export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot: protocols and watchlist arrays are required');
  }
  const protocols: Protocol[] = [];
  for (const item of raw.protocols as Record<string, unknown>[]) {
    const slug = asString(item.slug);
    const name = asString(item.name);
    const tvl = asNumber(item.tvl_usd);
    if (slug === null || name === null || tvl === null) continue;
    protocols.push({
      slug,
      name,
      category: asString(item.category),
      chains: Array.isArray(item.chains) ? item.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: Math.max(0, Math.trunc(tvl)),
      change_7d: asNumber(item.change_7d),
      mcap_usd: asNumber(item.mcap_usd),
      listed_at: asString(item.listed_at),
      gecko_id: asString(item.gecko_id),
      symbol: asString(item.symbol),
    });
  }
  return {
    as_of: asString(raw.as_of) ?? 'unknown date',
    source: asString(raw.source) ?? '',
    floor_usd: asNumber(raw.floor_usd) ?? 50_000_000,
    protocols,
    watchlist: (raw.watchlist as unknown[]).filter((s): s is string => typeof s === 'string'),
  };
}

/** Why the cleanliness screen sets a protocol aside, or null when it passes. */
function setAsideReason(p: Protocol): string | null {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return 'category';
  if (VERSION_SUFFIX.test(p.name)) return 'version';
  if (WRAPPED_WORD.test(p.name)) return 'wrapped';
  if (EXCHANGE_PREFIXES.some((prefix) => p.name.startsWith(prefix))) return 'exchange';
  return null;
}

const recordsNoToken = (p: Protocol): boolean => p.mcap_usd === null && p.gecko_id === null && p.symbol === null;

function ageDays(listedAt: string | null, asOf: string): number | null {
  if (listedAt === null) return null;
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  const end = Date.parse(`${asOf}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, Math.floor((end - start) / 86_400_000));
}

interface Playbook {
  setup: string;
  action: string;
  weekly: string;
  watch: string;
}

// Category playbooks: the concrete on-chain action a farmer repeats. {name}, {chain} and
// {capital} are filled per protocol, so no two categories share a plan.
const PLAYBOOKS: Record<string, Playbook> = {
  Dexs: {
    setup: 'open {name} on {chain} and add liquidity to its deepest stable or blue-chip pair',
    action: 'provide LP on {name} ({chain}) and route a few real swaps through the same pool',
    weekly: 'rebalance the {name} LP position and make 3-5 organic swaps on {chain}',
    watch: 'impermanent loss if the pair drifts; prefer stable pairs when unsure',
  },
  Lending: {
    setup: 'open {name} on {chain} and supply a blue-chip asset as collateral',
    action: 'supply on {name} ({chain}), then borrow a small amount well under the liquidation line',
    weekly: 'top up collateral or repay and re-borrow a little on {name} to stay active',
    watch: 'health factor: keep it comfortably above 1.5 and never max-borrow',
  },
  'Risk Curators': {
    setup: 'open {name} on {chain} and pick its flagship curated vault',
    action: 'deposit into a {name} curated vault on {chain} and let the curator allocate',
    weekly: 'check the {name} vault allocation and add a small top-up on {chain}',
    watch: 'curator and underlying-market risk; read what the vault lends into',
  },
  'Onchain Capital Allocator': {
    setup: 'open {name} on {chain} and choose its main allocation vault',
    action: 'deposit into the {name} allocator vault on {chain} for managed yield',
    weekly: 'review the {name} allocation mix and compound any rewards on {chain}',
    watch: 'strategy changes by the allocator; exit if the mandate drifts',
  },
  Derivatives: {
    setup: 'open {name} on {chain} and fund the margin account with a stablecoin',
    action: 'post margin on {name} ({chain}) and run a small delta-neutral hedge, not a naked bet',
    weekly: 'roll the {name} hedge and place a few small real trades on {chain}',
    watch: 'funding rates and liquidation price; size so a 20% move cannot liquidate you',
  },
  'Prediction Market': {
    setup: 'open {name} on {chain} and fund the account with a stablecoin',
    action: 'take small positions in liquid {name} markets on {chain} where you have a view',
    weekly: 'settle resolved {name} markets and open one or two fresh positions',
    watch: 'resolution rules and thin books; never chase a market you cannot exit',
  },
  RWA: {
    setup: 'open {name} on {chain} and check which yield asset is open to your region',
    action: 'mint or hold the {name} yield asset on {chain} and keep it in your own wallet',
    weekly: 'claim or compound the {name} yield and verify the reserve reports',
    watch: 'issuer, custody and redemption terms; yield is not the same as safety',
  },
  CDP: {
    setup: 'open {name} on {chain} and prepare blue-chip collateral',
    action: 'mint a modest amount of the {name} stablecoin on {chain} at a conservative ratio',
    weekly: 'check the {name} collateral ratio and top up before it gets tight',
    watch: 'liquidation ratio and stablecoin peg; over-collateralise on purpose',
  },
  Yield: {
    setup: 'open {name} on {chain} and compare its vaults by underlying asset',
    action: 'deposit into a blue-chip {name} yield vault on {chain}',
    weekly: 'compound {name} rewards and rotate only if the underlying stays blue-chip',
    watch: 'where the yield comes from; leave vaults paying in illiquid points alone',
  },
  'Yield Aggregator': {
    setup: 'open {name} on {chain} and pick a vault on a blue-chip underlying',
    action: 'deposit into a {name} aggregator vault on {chain} and let it auto-compound',
    weekly: 'verify the {name} strategy still points at sound markets and top up small',
    watch: 'strategy contract risk stacks on top of the underlying protocol risk',
  },
  'Basis Trading': {
    setup: 'open {name} on {chain} and read how its basis strategy is hedged',
    action: 'deposit into the {name} basis strategy on {chain} for market-neutral yield',
    weekly: 'check {name} funding conditions and whether the hedge is still on',
    watch: 'negative funding can eat the yield; exit if the basis inverts for weeks',
  },
  Chain: {
    setup: 'bridge a small amount to {name} and set up a wallet on its native network',
    action: 'use {name} natively: hold the gas asset, swap and try its main apps',
    weekly: 'make a few genuine transactions on {name} across different apps',
    watch: 'bridge risk on the way in and out; keep the bridged amount small',
  },
  Farm: {
    setup: 'open {name} on {chain} and find its deepest farm on a blue-chip pair',
    action: 'stake LP in a {name} farm on {chain} and harvest on a schedule',
    weekly: 'harvest and re-stake {name} rewards; check emissions have not collapsed',
    watch: 'emission-driven APY decays fast; the farm token is not the prize',
  },
  'Liquidity Manager': {
    setup: 'open {name} on {chain} and choose a managed range on a major pair',
    action: 'deposit into a {name} managed LP vault on {chain} so ranges rebalance for you',
    weekly: 'confirm the {name} vault is in range and fees are accruing on {chain}',
    watch: 'out-of-range time earns nothing; check the manager actually rebalances',
  },
  'Staking Pool': {
    setup: 'open {name} on {chain} and check the staking terms and lock period',
    action: 'stake through {name} on {chain} with an amount you can leave locked',
    weekly: 'claim {name} staking rewards and re-stake a portion on {chain}',
    watch: 'lock-up and slashing terms; never stake money you may need soon',
  },
  Restaking: {
    setup: 'open {name} on {chain} and read which services your stake secures',
    action: 'restake a measured amount through {name} on {chain}',
    weekly: 'review the {name} operator set and any new slashing conditions',
    watch: 'restaking stacks slashing risk on top of staking risk; size accordingly',
  },
  'Leveraged Farming': {
    setup: 'open {name} on {chain} and study its liquidation mechanics first',
    action: 'open a low-leverage {name} farm position on {chain}, well under the max',
    weekly: 'watch the {name} position health and deleverage into strength',
    watch: 'leverage liquidates quietly in a crash; keep a wide buffer or skip it',
  },
  Launchpad: {
    setup: 'open {name} on {chain} and read its participation tiers',
    action: 'hold the required stake on {name} ({chain}) only if the tier maths works',
    weekly: 'check upcoming {name} sales and claim anything already allocated',
    watch: 'launchpad allocations can be worth less than the stake that bought them',
  },
  Privacy: {
    setup: 'open {name} on {chain} and learn its deposit and withdrawal flow',
    action: 'make a few ordinary deposits and withdrawals through {name} on {chain}',
    weekly: 'repeat a small {name} flow so the account history looks lived-in',
    watch: 'privacy tools carry regulatory risk in some regions; check yours first',
  },
};

const DEFAULT_PLAYBOOK: Playbook = {
  setup: 'open {name} on {chain} and find its main deposit or participation flow',
  action: 'deposit a measured amount into {name} on {chain} through its primary product',
  weekly: 'use the {name} product once more on {chain} and compound any rewards',
  watch: 'smart-contract risk; start small until the product proves itself',
};

function capitalFor(tvl: number): number {
  if (tvl >= 1_000_000_000) return 250;
  if (tvl >= 100_000_000) return 150;
  if (tvl >= 20_000_000) return 100;
  return 50;
}

function holdFor(age: number | null): number {
  if (age === null) return 180;
  if (age < 180) return 240;
  if (age < 365) return 180;
  if (age < 730) return 120;
  return 90;
}

const money = (v: number): string =>
  v >= 1_000_000_000 ? `$${(v / 1_000_000_000).toFixed(2)}B` : v >= 1_000_000 ? `$${(v / 1_000_000).toFixed(1)}M` : `$${Math.round(v).toLocaleString('en-US')}`;

/** Seven concrete steps: setup, core action, weekly rhythm, second chain, risk, exit, log. */
function farmSteps(p: Protocol, capital: number, holdDays: number): string[] {
  const chain = p.chains[0] ?? 'its main chain';
  const alt = p.chains.length > 1 ? p.chains[1]! : null;
  const play = PLAYBOOKS[p.category ?? ''] ?? DEFAULT_PLAYBOOK;
  const fill = (s: string): string => s.replaceAll('{name}', p.name).replaceAll('{chain}', chain).replaceAll('{capital}', `$${capital}`);
  const gas = chain === 'Ethereum' ? '$5-20 in gas if you batch actions' : '$1-5 in gas';
  const secondChain =
    alt === null
      ? `Repeat the core ${p.name} action once on ${chain} from a second session so usage is not a single day. Cost: about $10 more plus gas. Time: 15 minutes.`
      : `Repeat a smaller ${p.name} action on ${alt}, its second chain, so activity is not single-chain. Cost: about $${Math.round(capital / 3)} plus bridge fees. Time: 20 minutes.`;
  return [
    `Set up: ${fill(play.setup)}. Fund a fresh wallet on ${chain} with $${capital} plus gas, and bookmark the official ${p.name} app from its own site, never from a search ad. Cost: $${capital} working capital, ${gas}. Time: 30 minutes.`,
    `Core position: ${fill(play.action)}. ${p.name} holds ${money(p.tvl_usd)} of TVL in the snapshot, so $${capital} is a probe, not a whale move; keep the rest of your stack elsewhere. Cost: $${capital} deployed, ${gas}. Time: 20 minutes.`,
    `Weekly rhythm: ${fill(play.weekly)}. Steady real usage over ${holdDays} days reads better than one large deposit on day one. Cost: gas only, ${gas} a week. Time: 10 minutes a week.`,
    secondChain,
    `Risk check: ${fill(play.watch)}. Re-read the ${p.name} docs once a month and confirm the contracts you approved still match the official deployment on ${chain}. Cost: $0. Time: 15 minutes a month.`,
    `Exit rule: leave ${p.name} if its TVL falls more than 30% below the snapshot's ${money(p.tvl_usd)}, if a points page appears only on an unofficial domain, or if claiming ever asks you to pay first. Cost: gas to withdraw, ${gas}. Time: 15 minutes.`,
    `Log it: record the ${p.name} wallet, $${capital} in, ${chain}, and the ${holdDays}-day hold target in a tracker, and review the position against this radar monthly. Cost: $0. Time: 5 minutes.`,
  ];
}

/** Confidence from data completeness: age, breadth, reported momentum, watchlist size. A >= 3 signals, B = 2, C <= 1. */
function confidence(p: Protocol, age: number | null, floor: number): string {
  let points = 0;
  if (age !== null && age >= 365) points++;
  if (p.chains.length >= 3) points++;
  if (p.change_7d !== null) points++;
  if (p.tvl_usd >= floor) points++;
  return points >= 3 ? 'A' : points === 2 ? 'B' : 'C';
}

/** Build the board, calibration table, live set-aside list and universe statistics. */
export function buildRadar(snapshot: Snapshot): Radar {
  const watchlist = new Set(snapshot.watchlist);

  // Peer calibration from live-token protocols in the same snapshot.
  const peerRatios = new Map<string, number[]>();
  const allRatios: number[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd < PEER_MIN_TVL) continue;
    const ratio = clamp(p.mcap_usd / p.tvl_usd, 0.01, 2.0);
    allRatios.push(ratio);
    const key = p.category ?? 'Uncategorised';
    peerRatios.set(key, [...(peerRatios.get(key) ?? []), ratio]);
  }
  const globalMedian = allRatios.length > 0 ? median(allRatios) : 0.15;
  const multipleFor = (category: string): { peers: number; medianRatio: number | null; multiple: number } => {
    const ratios = peerRatios.get(category) ?? [];
    if (ratios.length === 0) return { peers: 0, medianRatio: null, multiple: round4(clamp(globalMedian, 0.02, 0.85)) };
    const med = median(ratios);
    const shrunk = (ratios.length * med + SHRINKAGE_WEIGHT * globalMedian) / (ratios.length + SHRINKAGE_WEIGHT);
    return { peers: ratios.length, medianRatio: round4(med), multiple: round4(clamp(shrunk, 0.02, 0.85)) };
  };

  // Universe: watchlist plus clean pre-token protocols below the floor.
  const stats: Record<string, number> = {
    total: snapshot.protocols.length,
    watchlist: 0,
    early: 0,
    board: 0,
    live: 0,
    pre_token: 0,
    set_aside_category: 0,
    set_aside_version: 0,
    set_aside_wrapped: 0,
    set_aside_exchange: 0,
    above_floor_not_watchlist: 0,
  };
  const boardProtocols: Protocol[] = [];
  for (const p of snapshot.protocols) {
    if (!recordsNoToken(p)) {
      stats.live = stats.live! + 1;
      continue;
    }
    stats.pre_token = stats.pre_token! + 1;
    if (watchlist.has(p.slug)) {
      stats.watchlist = stats.watchlist! + 1;
      boardProtocols.push(p);
    } else if (p.tvl_usd >= snapshot.floor_usd) {
      stats.above_floor_not_watchlist = stats.above_floor_not_watchlist! + 1;
    } else {
      const reason = setAsideReason(p);
      if (reason === null) {
        stats.early = stats.early! + 1;
        boardProtocols.push(p);
      } else {
        const key = `set_aside_${reason}`;
        stats[key] = (stats[key] ?? 0) + 1;
      }
    }
  }
  // A watchlist slug missing from protocols would break coverage; surface it via boardIssue.
  stats.board = boardProtocols.length;

  const scored = boardProtocols.map((p) => {
    const category = p.category ?? 'Uncategorised';
    const peer = multipleFor(category);
    const age = ageDays(p.listed_at, snapshot.as_of);
    const momentum = round4(1 + 0.004 * clamp(p.change_7d ?? 0, -40, 60));
    const maturity = round4(age === null ? 0.86 : 0.72 + 0.28 * (1 - Math.exp(-age / 540)));
    const breadth = round4(1 + 0.03 * Math.log2(clamp(p.chains.length, 1, 16)));
    const implied = Math.max(1, Math.round(p.tvl_usd * peer.multiple * momentum * maturity * breadth));
    const capital = capitalFor(p.tvl_usd);
    const hold = holdFor(age);
    return { p, category, peer, age, momentum, maturity, breadth, implied, capital, hold };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : 1));

  const logs = scored.map((s) => Math.log10(Math.max(1, s.implied)));
  const lo = Math.min(...logs);
  const hi = Math.max(...logs);
  const rows: BoardRow[] = scored.map((s, i) => ({
    slug: s.p.slug,
    name: s.p.name,
    rank: i + 1,
    implied_value_usd: s.implied,
    farm_steps: farmSteps(s.p, s.capital, s.hold),
    watchlist: watchlist.has(s.p.slug),
    category: s.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    age_days: s.age,
    peer_multiple: s.peer.multiple,
    momentum_mult: s.momentum,
    maturity_mult: s.maturity,
    breadth_mult: s.breadth,
    confidence: confidence(s.p, s.age, snapshot.floor_usd),
    radar_score: hi > lo ? Math.round((100 * (logs[i]! - lo)) / (hi - lo)) : 50,
    capital_usd: s.capital,
    hold_days: s.hold,
  }));

  const boardByCategory = new Map<string, number>();
  for (const row of rows) boardByCategory.set(row.category, (boardByCategory.get(row.category) ?? 0) + 1);
  const calibrationRows: CalibrationRow[] = [...boardByCategory.entries()]
    .map(([category, boardRows]) => {
      const peer = multipleFor(category);
      return { category, peers: peer.peers, median_ratio: peer.medianRatio, multiple: peer.multiple, board_rows: boardRows };
    })
    .sort((a, b) => b.multiple - a.multiple || (a.category < b.category ? -1 : 1));

  const live: LiveRow[] = snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.category !== 'CEX')
    .sort((a, b) => b.mcap_usd! - a.mcap_usd! || (a.slug < b.slug ? -1 : 1))
    .slice(0, 24)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category ?? 'Uncategorised',
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      ratio: round4(p.mcap_usd! / Math.max(1, p.tvl_usd)),
      symbol: p.symbol,
    }));

  return {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    formula: 'implied = TVL x peer multiple x momentum x maturity x breadth',
    stats,
    calibration: { peers: allRatios.length, global_median: round4(globalMedian), rows: calibrationRows },
    rows,
    live,
  };
}

/** The gate's board rules, checked before anything is written. Returns the first issue or null. */
export function boardIssue(rows: BoardRow[], snapshot: Snapshot): string | null {
  if (rows.length < 100 || rows.length > 4000) return `board holds ${rows.length} rows, outside 100-4000`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  const byRank = [...rows].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < byRank.length; i++) {
    const row = byRank[i]!;
    if (row.rank !== i + 1) return `rank ${row.rank} breaks the 1..N sequence at position ${i + 1}`;
    if (!known.has(row.slug)) return `slug ${row.slug} is not in the snapshot`;
    if (seen.has(row.slug)) return `slug ${row.slug} appears twice`;
    seen.add(row.slug);
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd < 1) return `${row.slug}: implied value is not a positive whole number`;
    if (i > 0 && row.implied_value_usd > byRank[i - 1]!.implied_value_usd) return `implied value rises at rank ${row.rank}`;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `${row.slug}: ${row.farm_steps.length} farm steps, outside 3-12`;
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `${row.slug}: a farm step is ${len} characters, outside 20-600`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist protocol ${slug} is missing from the board`;
  }
  return null;
}

/** The dashboard data script: one deterministic assignment, angle brackets escaped. */
export function dataScript(radar: Radar): string {
  return `window.RADAR = ${JSON.stringify(radar).replaceAll('<', '\\u003c')};\n`;
}
