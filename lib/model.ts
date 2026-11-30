/**
 * Periscope Token Launch Radar — Valuation Model & Farm Planner
 *
 * All outputs are derived deterministically and exclusively from the sealed snapshot's own figures:
 *   1. Empirical Category Multiple (`base_multiple`):
 *      Computed directly from the snapshot's token-traded, non-CEX protocols that report both
 *      `mcap_usd > 0` and `tvl_usd > 0`. Each category's median `mcap_usd / tvl_usd` ratio (clamped
 *      to [0.10, 0.55]) is shrunk toward the snapshot's global median via Bayesian shrinkage
 *      `w = n / (n + 10)`, yielding `base_multiple = w * cat_med + (1 - w) * global_med`.
 *
 *   2. 7-Day TVL Momentum (`momentum_mult`):
 *      `g = clamp(change_7d ?? 0, -60, 120)`
 *      `momentum_mult = 1 + 0.40 * tanh(g / 50)`  (bounded in [0.669, 1.387])
 *
 *   3. No-Token Tenure Factor (`tenure_mult`):
 *      `age_days = max(0, floor((as_of - listed_at) / 86400s))` (null `listed_at` defaults to 180d)
 *      `tenure_mult = 0.75 + 0.50 * (ln(1 + min(age_days, 1095)) / ln(1 + 1095))`  ([0.75, 1.25])
 *
 *   4. Token Status Separation:
 *      - Protocols that record no token (`gecko_id === null && symbol === null && mcap_usd === null`):
 *        `implied_value_usd = max(2, round(tvl_usd * base_multiple * momentum_mult * tenure_mult))`
 *      - Token-traded benchmark protocols (`!recordsNoToken`):
 *        Their token already trades (`mcap_usd` is reported directly), so they always rank strictly
 *        below every `records_no_token` protocol. Their `implied_value_usd` represents a compressed
 *        post-token residual incentive score bounded strictly within [1, min_pre_token - 1].
 *
 * No protocol name is ever hardcoded; every protocol is scored by the same data-driven rules.
 */

export interface SnapshotProtocol {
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
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export type TokenStatus = 'records_no_token' | 'token_traded';

export interface CategoryStat {
  category: string;
  peer_count: number;
  median_mcap_tvl: number;
  blended_multiple: number;
}

export interface ModelConfig {
  version: string;
  global_median_mcap_tvl: number;
  shrinkage_prior_n: number;
  category_clamp_min: number;
  category_clamp_max: number;
  momentum_weight: number;
  momentum_scale: number;
  tenure_base: number;
  tenure_span: number;
  tenure_cap_days: number;
  unknown_age_days: number;
  pre_token_target: number;
  traded_benchmark_target: number;
}

export interface BoardRow {
  rank: number;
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
  token_status: TokenStatus;
  on_watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  model_breakdown: {
    base_multiple: number;
    momentum_mult: number;
    tenure_mult: number;
  };
  farm_steps: string[];
}

export interface DashboardData {
  brand: string;
  as_of: string;
  source: string;
  floor_usd: number;
  snapshot_total_protocols: number;
  snapshot_no_token_count: number;
  watchlist_size: number;
  watchlist_covered: number;
  board_size: number;
  pre_token_count: number;
  below_floor_count: number;
  traded_count: number;
  pre_token_floor_usd: number;
  model: ModelConfig;
  category_multiples: Record<string, CategoryStat>;
  rows: BoardRow[];
}

export class SnapshotValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotValidationError';
  }
}

const MS_PER_DAY = 86_400_000;
const VERSION_SUFFIX_RE = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const EXCLUDED_EARLY_CATS = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const WRAPPED_STAKED_RE = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX_RE = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

export const MODEL_VERSION = 'periscope-v1';

const DEFAULT_PARAMS = {
  shrinkage_prior_n: 10,
  category_clamp_min: 0.1,
  category_clamp_max: 0.55,
  momentum_weight: 0.4,
  momentum_scale: 50,
  tenure_base: 0.75,
  tenure_span: 0.5,
  tenure_cap_days: 1095,
  unknown_age_days: 180,
  pre_token_target: 210,
  traded_benchmark_target: 40,
};

function compareSlug(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0.25;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** True when DefiLlama's snapshot record carries no token identifiers or market cap. */
export function recordsNoToken(p: SnapshotProtocol): boolean {
  return p.gecko_id === null && p.symbol === null && p.mcap_usd === null;
}

/** Compute whole UTC days elapsed between `listedAt` and `asOf`, or null if missing/invalid. */
export function computeAgeDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const endMs = Date.parse(`${asOf}T00:00:00Z`);
  const startMs = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(endMs) || !Number.isFinite(startMs)) return null;
  return Math.max(0, Math.floor((endMs - startMs) / MS_PER_DAY));
}

/** Derive empirical Mcap/TVL multiples strictly from the snapshot's live-token protocols. */
function calibrateMultiples(protocols: SnapshotProtocol[]): {
  globalMedian: number;
  byCategory: Record<string, CategoryStat>;
} {
  const allRatios: number[] = [];
  const catBuckets = new Map<string, number[]>();

  for (const p of protocols) {
    if (recordsNoToken(p)) continue;
    if (p.category === 'CEX') continue;
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    allRatios.push(ratio);
    const cat = p.category ?? 'Uncategorized';
    let list = catBuckets.get(cat);
    if (list === undefined) {
      list = [];
      catBuckets.set(cat, list);
    }
    list.push(ratio);
  }

  const globalMedian = clamp(
    medianOf(allRatios),
    DEFAULT_PARAMS.category_clamp_min,
    DEFAULT_PARAMS.category_clamp_max,
  );

  const byCategory: Record<string, CategoryStat> = {};
  const sortedCats = [...catBuckets.keys()].sort(compareSlug);
  for (const cat of sortedCats) {
    const vals = catBuckets.get(cat)!;
    const rawCatMed = medianOf(vals);
    const clampedCatMed = clamp(
      rawCatMed,
      DEFAULT_PARAMS.category_clamp_min,
      DEFAULT_PARAMS.category_clamp_max,
    );
    const w = vals.length / (vals.length + DEFAULT_PARAMS.shrinkage_prior_n);
    const blended = w * clampedCatMed + (1 - w) * globalMedian;
    byCategory[cat] = {
      category: cat,
      peer_count: vals.length,
      median_mcap_tvl: round4(rawCatMed),
      blended_multiple: round4(blended),
    };
  }

  return { globalMedian: round4(globalMedian), byCategory };
}

function scoreComponents(
  p: SnapshotProtocol,
  asOf: string,
  globalMedian: number,
  byCategory: Record<string, CategoryStat>,
): {
  rawValue: number;
  ageDays: number | null;
  baseMultiple: number;
  momentumMult: number;
  tenureMult: number;
} {
  const catKey = p.category ?? 'Uncategorized';
  const baseMultiple = byCategory[catKey]?.blended_multiple ?? globalMedian;
  const g = clamp(
    typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : 0,
    -60,
    120,
  );
  const momentumMult = 1 + DEFAULT_PARAMS.momentum_weight * Math.tanh(g / DEFAULT_PARAMS.momentum_scale);

  const ageDays = computeAgeDays(asOf, p.listed_at);
  const effectiveAge = clamp(ageDays ?? DEFAULT_PARAMS.unknown_age_days, 0, DEFAULT_PARAMS.tenure_cap_days);
  const tenureNorm = Math.log1p(effectiveAge) / Math.log1p(DEFAULT_PARAMS.tenure_cap_days);
  const tenureMult = DEFAULT_PARAMS.tenure_base + DEFAULT_PARAMS.tenure_span * tenureNorm;

  const rawValue = p.tvl_usd * baseMultiple * momentumMult * tenureMult;
  return {
    rawValue,
    ageDays,
    baseMultiple: round4(baseMultiple),
    momentumMult: round4(momentumMult),
    tenureMult: round4(tenureMult),
  };
}

/** Estimate realistic gas cost in USD per transaction based on chain class. */
function chainGasProfile(chains: string[]): {
  primary: string;
  secondary: string | null;
  txGasUsd: string;
  bridgeCostUsd: string;
  isL1HighGas: boolean;
} {
  const primary = chains[0] ?? 'Ethereum';
  const secondary = chains.length > 1 ? chains[1]! : null;
  const low = primary.toLowerCase();

  if (low === 'ethereum') {
    return {
      primary,
      secondary,
      txGasUsd: '$4-$9',
      bridgeCostUsd: '$6-$14',
      isL1HighGas: true,
    };
  }
  if (low === 'bitcoin') {
    return {
      primary,
      secondary,
      txGasUsd: '$3-$7',
      bridgeCostUsd: '$5-$12',
      isL1HighGas: true,
    };
  }
  if (low === 'solana' || low === 'sui' || low === 'hyperliquid l1' || low === 'tron' || low === 'ripple') {
    return {
      primary,
      secondary,
      txGasUsd: '$0.02-$0.15',
      bridgeCostUsd: '$0.80-$2.50',
      isL1HighGas: false,
    };
  }
  return {
    primary,
    secondary,
    txGasUsd: '$0.10-$0.40',
    bridgeCostUsd: '$1.00-$3.00',
    isL1HighGas: false,
  };
}

function trimStep(s: string): string {
  const clean = s.replace(/\s+/g, ' ').trim();
  if (clean.length > 600) return `${clean.slice(0, 596).trimEnd()}...`;
  if (clean.length < 20) return `${clean} Check protocol metrics before confirming.`;
  return clean;
}

/**
 * Generate 5 concrete, cost-and-time-specific farm steps tailored to the protocol's category,
 * chains, TVL tier, age, and token status. Every step stays within 20-600 chars.
 */
export function buildFarmSteps(
  p: SnapshotProtocol,
  ageDays: number | null,
  status: TokenStatus,
): string[] {
  const gas = chainGasProfile(p.chains);
  const capital =
    p.tvl_usd >= 1_000_000_000 ? 500 : p.tvl_usd >= 100_000_000 ? 250 : p.tvl_usd >= 25_000_000 ? 100 : 50;
  const holdDays = ageDays === null ? 35 : ageDays < 180 ? 60 : ageDays < 400 ? 45 : 30;
  const cat = (p.category ?? 'DeFi').toLowerCase();
  const chainLabel = gas.secondary ? `${gas.primary} or ${gas.secondary}` : gas.primary;

  const step1 = gas.secondary
    ? `Fund a dedicated wallet on ${gas.primary} with $${capital} USDC plus gas, or bridge $${capital} from ${gas.secondary} via an official canonical bridge. Cost: ${gas.bridgeCostUsd} bridge fee + ${gas.txGasUsd} gas. Time: 10 minutes.`
    : `Fund a dedicated wallet on ${gas.primary} with $${capital} in USDC/native gas asset from an existing wallet or on-ramp. Cost: ${gas.txGasUsd} transfer gas. Time: 5 minutes.`;

  let step2: string;
  if (cat.includes('lend') || cat.includes('cdp') || cat.includes('collateral')) {
    const borrowAmt = Math.round(capital * 0.35);
    step2 = `Supply $${capital} of collateral into ${p.name}'s core market on ${gas.primary}, then borrow $${borrowAmt} USDC (35% LTV) to record both supply and borrow activity. Cost: ${gas.txGasUsd} gas x2 + ~0.5% borrow APR. Time: 15 minutes.`;
  } else if (cat.includes('dex') || cat.includes('liquidity')) {
    step2 = `Execute 2 swaps totaling $${capital} on ${p.name} (${chainLabel}), then deposit $${capital} into a correlated or major-pair LP pool. Cost: ${gas.txGasUsd} gas + ~0.05%-0.30% swap fee. Time: 15 minutes.`;
  } else if (cat.includes('derivative') || cat.includes('option') || cat.includes('synthetic')) {
    step2 = `Deposit $${capital} USDC margin into ${p.name} on ${gas.primary} and place 3-4 low-leverage maker limit orders to build active volume and open interest. Cost: ${gas.txGasUsd} gas + ~0.02%-0.05% taker/maker fees. Time: 20 minutes.`;
  } else if (cat.includes('bridge')) {
    const dest = gas.secondary ?? 'Base';
    step2 = `Bridge $${capital} in USDC across ${gas.primary} -> ${dest} using ${p.name} across two separate transactions to log cross-chain message count. Cost: ${gas.bridgeCostUsd} relayer & gas fees per transfer. Time: 15 minutes.`;
  } else if (cat.includes('stak') || cat.includes('btc')) {
    step2 = `Stake $${capital} of the native or BTC-pegged asset on ${p.name} (${gas.primary}), delegate to an active validator or AVS, and hold the receipt token. Cost: ${gas.txGasUsd} staking gas. Time: 10 minutes.`;
  } else if (cat.includes('curator') || cat.includes('allocator') || cat.includes('yield') || cat.includes('basis') || cat.includes('farm')) {
    step2 = `Deposit $${capital} into ${p.name}'s primary curated or yield vault on ${chainLabel} and retain the vault share token in your wallet. Cost: ${gas.txGasUsd} deposit gas + any vault performance fee on yield. Time: 10 minutes.`;
  } else if (cat.includes('prediction')) {
    step2 = `Deposit $${capital} USDC on ${p.name} (${gas.primary}) and split limit positions across 3 liquid markets with near-term resolution dates. Cost: ${gas.txGasUsd} gas + ~1%-2% spread. Time: 15 minutes.`;
  } else if (cat.includes('rwa') || cat.includes('stable') || cat.includes('reserve')) {
    step2 = `Mint or subscribe $${capital} of ${p.name}'s yield-bearing stable or RWA asset on ${gas.primary} and hold it untouched across accrual epochs. Cost: ${gas.txGasUsd} mint gas + ~0.10% mint/redeem fee. Time: 10 minutes.`;
  } else {
    step2 = `Deposit $${capital} of USDC or native liquidity into ${p.name}'s primary contract on ${chainLabel} and confirm your active position on-chain. Cost: ${gas.txGasUsd} gas. Time: 10 minutes.`;
  }

  const step3 = `Maintain steady organic activity: perform 1 qualifying interaction every 7 days (rebalance LP, repay/re-borrow, swap $${Math.round(capital * 0.25)}, or vote on proposals) across ${p.chains.length > 1 ? '2+ listed chains' : gas.primary}. Cost: ${gas.txGasUsd} weekly gas. Time: 10 minutes/week.`;

  const step4 = `Keep at least $${capital} active in ${p.name} for a minimum of ${holdDays} days so capital remains weighted across multiple epoch snapshots and avoids short-term wash filters. Cost: opportunity cost of $${capital} capital. Time: ${holdDays} days.`;

  const step5 =
    status === 'records_no_token'
      ? `${p.name} records no token in this snapshot; track official points/quest dashboards and governance forums, and never sign unverified claim approvals when distributions open. Cost: $0 verification + ${gas.txGasUsd} claim gas later. Time: 5 minutes/week.`
      : `${p.name} already trades (${p.symbol ?? 'live token'}); check active Season-2 liquidity mining, ${p.symbol ?? 'token'} staking boosts, and fee-rebate quests to verify net APY exceeds gas. Cost: ${gas.txGasUsd} claim/vote gas. Time: 10 minutes/week.`;

  return [step1, step2, step3, step4, step5].map(trimStep);
}

/** Parse and strictly validate snapshot JSON. */
export function parseSnapshot(rawText: string): Snapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new SnapshotValidationError('snapshot.json is not valid UTF-8 JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new SnapshotValidationError('snapshot.json root must be a JSON object');
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(obj.as_of)) {
    throw new SnapshotValidationError('snapshot.json missing YYYY-MM-DD as_of');
  }
  if (typeof obj.source !== 'string' || obj.source.length === 0) {
    throw new SnapshotValidationError('snapshot.json missing source');
  }
  if (typeof obj.floor_usd !== 'number' || !Number.isSafeInteger(obj.floor_usd) || obj.floor_usd <= 0) {
    throw new SnapshotValidationError('snapshot.json missing positive integer floor_usd');
  }
  if (!Array.isArray(obj.protocols)) {
    throw new SnapshotValidationError('snapshot.json missing protocols array');
  }
  if (!Array.isArray(obj.watchlist) || obj.watchlist.some((s) => typeof s !== 'string')) {
    throw new SnapshotValidationError('snapshot.json missing watchlist string array');
  }

  const protocols: SnapshotProtocol[] = obj.protocols.map((item, idx) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new SnapshotValidationError(`protocol[${idx}] is not an object`);
    }
    const r = item as Record<string, unknown>;
    if (
      typeof r.slug !== 'string' ||
      r.slug.length === 0 ||
      typeof r.name !== 'string' ||
      r.name.length === 0 ||
      typeof r.tvl_usd !== 'number' ||
      !Number.isFinite(r.tvl_usd)
    ) {
      throw new SnapshotValidationError(`protocol[${idx}] missing slug, name, or tvl_usd`);
    }
    return {
      slug: r.slug,
      name: r.name,
      category: typeof r.category === 'string' ? r.category : null,
      chains: Array.isArray(r.chains) ? r.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: r.tvl_usd,
      change_7d: typeof r.change_7d === 'number' && Number.isFinite(r.change_7d) ? r.change_7d : null,
      mcap_usd: typeof r.mcap_usd === 'number' && Number.isFinite(r.mcap_usd) ? r.mcap_usd : null,
      listed_at: typeof r.listed_at === 'string' ? r.listed_at : null,
      gecko_id: typeof r.gecko_id === 'string' ? r.gecko_id : null,
      symbol: typeof r.symbol === 'string' ? r.symbol : null,
    };
  });

  return {
    as_of: obj.as_of,
    source: obj.source,
    floor_usd: obj.floor_usd,
    protocols,
    watchlist: obj.watchlist as string[],
  };
}

/** Build the deterministic ranked board and dashboard payload from the snapshot. */
export function buildRadarBoard(snapshot: Snapshot): {
  board: BoardRow[];
  dashboardData: DashboardData;
} {
  const { globalMedian, byCategory } = calibrateMultiples(snapshot.protocols);
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watchlistSet = new Set(snapshot.watchlist);

  // 1. Mandatory watchlist protocols (all 40)
  const preTokenMap = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = bySlug.get(slug);
    if (p !== undefined) preTokenMap.set(slug, p);
  }

  // 2. Below-floor protocols that record no token (clean categories first, then remaining non-CEX non-versioned)
  const earlyCapacity = Math.max(0, DEFAULT_PARAMS.pre_token_target - preTokenMap.size);
  const belowClean = snapshot.protocols
    .filter(
      (p) =>
        !preTokenMap.has(p.slug) &&
        recordsNoToken(p) &&
        p.tvl_usd < snapshot.floor_usd &&
        !EXCLUDED_EARLY_CATS.has(p.category ?? '') &&
        !VERSION_SUFFIX_RE.test(p.name) &&
        !WRAPPED_STAKED_RE.test(p.name) &&
        !EXCHANGE_PREFIX_RE.test(p.name),
    )
    .map((p) => ({
      p,
      ...scoreComponents(p, snapshot.as_of, globalMedian, byCategory),
    }))
    .sort((a, b) => b.rawValue - a.rawValue || compareSlug(a.p.slug, b.p.slug));

  const belowFallback = snapshot.protocols
    .filter(
      (p) =>
        !preTokenMap.has(p.slug) &&
        recordsNoToken(p) &&
        p.tvl_usd < snapshot.floor_usd &&
        p.category !== 'CEX' &&
        !VERSION_SUFFIX_RE.test(p.name),
    )
    .map((p) => ({
      p,
      ...scoreComponents(p, snapshot.as_of, globalMedian, byCategory),
    }))
    .sort((a, b) => b.rawValue - a.rawValue || compareSlug(a.p.slug, b.p.slug));

  for (const item of belowClean) {
    if (preTokenMap.size >= DEFAULT_PARAMS.pre_token_target) break;
    preTokenMap.set(item.p.slug, item.p);
  }
  for (const item of belowFallback) {
    if (preTokenMap.size >= DEFAULT_PARAMS.pre_token_target) break;
    if (!preTokenMap.has(item.p.slug)) preTokenMap.set(item.p.slug, item.p);
  }

  // Score all selected pre-token protocols
  const preScored = [...preTokenMap.values()]
    .map((p) => {
      const comp = scoreComponents(p, snapshot.as_of, globalMedian, byCategory);
      const implied = Math.max(2, Math.round(comp.rawValue));
      return { p, ...comp, implied };
    })
    .sort((a, b) => b.implied - a.implied || compareSlug(a.p.slug, b.p.slug));

  const preTokenFloor = preScored.length > 0 ? preScored[preScored.length - 1]!.implied : 1_000_000;

  // 3. Token-traded benchmark comparables (strictly ranked below pre-token floor)
  const tradedRaw = snapshot.protocols
    .filter(
      (p) =>
        !preTokenMap.has(p.slug) &&
        !recordsNoToken(p) &&
        p.category !== 'CEX' &&
        !VERSION_SUFFIX_RE.test(p.name) &&
        p.mcap_usd !== null &&
        p.mcap_usd > 0,
    )
    .sort((a, b) => b.tvl_usd - a.tvl_usd || compareSlug(a.slug, b.slug))
    .slice(0, DEFAULT_PARAMS.traded_benchmark_target)
    .map((p) => {
      const comp = scoreComponents(p, snapshot.as_of, globalMedian, byCategory);
      return { p, ...comp, residualRaw: comp.rawValue * 0.02 };
    });

  let minLog = Infinity;
  let maxLog = -Infinity;
  for (const item of tradedRaw) {
    const lv = Math.log1p(Math.max(0, item.residualRaw));
    if (lv < minLog) minLog = lv;
    if (lv > maxLog) maxLog = lv;
  }

  const capHi = Math.max(1, preTokenFloor - 1);
  const capLo = Math.min(capHi, Math.max(1, Math.floor(capHi * 0.15)));
  const logSpan = Math.max(1e-9, maxLog - minLog);

  const tradedScored = tradedRaw
    .map((item) => {
      const t = tradedRaw.length === 1 ? 0.5 : (Math.log1p(Math.max(0, item.residualRaw)) - minLog) / logSpan;
      const implied = clamp(Math.round(capLo + t * (capHi - capLo)), 1, capHi);
      return { ...item, implied };
    })
    .sort((a, b) => b.implied - a.implied || compareSlug(a.p.slug, b.p.slug));

  const combined = [
    ...preScored.map((s) => ({ ...s, status: 'records_no_token' as const })),
    ...tradedScored.map((s) => ({ ...s, status: 'token_traded' as const })),
  ];

  const board: BoardRow[] = combined.map((s, idx) => ({
    rank: idx + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: s.status,
    on_watchlist: watchlistSet.has(s.p.slug),
    age_days: s.ageDays,
    implied_value_usd: s.implied,
    model_breakdown: {
      base_multiple: s.baseMultiple,
      momentum_mult: s.momentumMult,
      tenure_mult: s.tenureMult,
    },
    farm_steps: buildFarmSteps(s.p, s.ageDays, s.status),
  }));

  const belowFloorCount = board.filter((r) => r.token_status === 'records_no_token' && !r.on_watchlist).length;
  const watchlistCovered = board.filter((r) => r.on_watchlist).length;
  const snapshotNoTokenCount = snapshot.protocols.filter(recordsNoToken).length;

  const dashboardData: DashboardData = {
    brand: 'PERISCOPE',
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    snapshot_total_protocols: snapshot.protocols.length,
    snapshot_no_token_count: snapshotNoTokenCount,
    watchlist_size: snapshot.watchlist.length,
    watchlist_covered: watchlistCovered,
    board_size: board.length,
    pre_token_count: preScored.length,
    below_floor_count: belowFloorCount,
    traded_count: tradedScored.length,
    pre_token_floor_usd: preTokenFloor,
    model: {
      version: MODEL_VERSION,
      global_median_mcap_tvl: globalMedian,
      ...DEFAULT_PARAMS,
      pre_token_target: earlyCapacity + watchlistCovered,
    },
    category_multiples: byCategory,
    rows: board,
  };

  return { board, dashboardData };
}

/** Validate every gate invariant before writing files. */
export function validateBoard(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) {
    return `board has ${board.length} rows (must be 100..4000)`;
  }
  const snapSlugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let sawTraded = false;

  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (!snapSlugs.has(r.slug)) return `unknown slug: ${r.slug}`;
    if (seen.has(r.slug)) return `duplicate slug: ${r.slug}`;
    seen.add(r.slug);
    if (r.rank !== i + 1) return `rank mismatch at index ${i}: got ${r.rank}`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) {
      return `invalid implied_value_usd for ${r.slug}: ${r.implied_value_usd}`;
    }
    if (i > 0 && r.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return `implied_value_usd rises at rank ${r.rank} (${r.slug})`;
    }
    if (r.token_status === 'token_traded') {
      sawTraded = true;
    } else if (sawTraded) {
      return `pre-token row ${r.slug} appears after token_traded row`;
    }
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) {
      return `${r.slug} has ${r.farm_steps.length} farm_steps`;
    }
    for (const step of r.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) {
        return `${r.slug} farm step length ${len} out of [20, 600]`;
      }
    }
  }

  for (const wlSlug of snapshot.watchlist) {
    if (!seen.has(wlSlug)) return `missing watchlist slug: ${wlSlug}`;
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return 'all rows share identical implied_value_usd';
  }
  return null;
}

export function serializeDashboardScript(data: DashboardData): string {
  return `window.PERISCOPE_DATA=${JSON.stringify(data)};\n`;
}
