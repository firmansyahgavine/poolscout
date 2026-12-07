// PoolScout risk scoring — pure functions, no I/O.
//
// Every signal below comes from fields the Coingecko / GeckoTerminal pool
// and token-info payloads actually return:
//   pool:  reserve_in_usd, pool_created_at, volume_usd.h24,
//          transactions.h24 { buys, sells, unique_traders }, fdv_usd
//   token: gt_score, websites[], twitter_handle (token info endpoint)
//
// The score is a relative heuristic for brand-new pools: even the top band
// is high-risk in absolute terms. The brief says so, and so does this file.

export function poolAgeHours(pool, nowMs) {
  if (!pool.pool_created_at) return null;
  const t = Date.parse(pool.pool_created_at);
  if (Number.isNaN(t)) return null;
  return Math.max(0, (nowMs - t) / 3_600_000);
}

function liquidityPoints(reserve) {
  if (reserve == null) return 0;
  if (reserve >= 250_000) return 30;
  if (reserve >= 100_000) return 26;
  if (reserve >= 50_000) return 21;
  if (reserve >= 25_000) return 16;
  if (reserve >= 10_000) return 11;
  if (reserve >= 5_000) return 7;
  if (reserve >= 1_000) return 3;
  return 0;
}

function agePoints(ageH) {
  if (ageH == null) return 0;
  if (ageH >= 72) return 20;
  if (ageH >= 24) return 17;
  if (ageH >= 6) return 12;
  if (ageH >= 1) return 7;
  if (ageH >= 0.25) return 3;
  return 0;
}

function traderPoints(uniqueTraders) {
  if (uniqueTraders == null) return 0;
  if (uniqueTraders >= 100) return 15;
  if (uniqueTraders >= 50) return 12;
  if (uniqueTraders >= 25) return 9;
  if (uniqueTraders >= 10) return 6;
  if (uniqueTraders >= 5) return 3;
  if (uniqueTraders >= 1) return 1;
  return 0;
}

function volumePoints(vol24) {
  if (vol24 == null) return 0;
  if (vol24 >= 100_000) return 10;
  if (vol24 >= 25_000) return 8;
  if (vol24 >= 5_000) return 6;
  if (vol24 >= 1_000) return 4;
  if (vol24 >= 100) return 2;
  if (vol24 > 0) return 1;
  return 0;
}

// Balanced two-way flow scores best. Extreme one-way flow in either
// direction (a dump, or buys with essentially no sells) scores worst.
function flowPoints(buys, sells) {
  const total = (buys || 0) + (sells || 0);
  if (!total) return 0;
  const buyRatio = buys / total;
  if (buyRatio >= 0.45 && buyRatio <= 0.75) return 10;
  if ((buyRatio >= 0.35 && buyRatio < 0.45) || (buyRatio > 0.75 && buyRatio <= 0.85)) return 6;
  if ((buyRatio >= 0.2 && buyRatio < 0.35) || (buyRatio > 0.85 && buyRatio <= 0.9)) return 3;
  return 0;
}

function tokenInfoPoints(info) {
  if (!info) return { points: 0, scored: false };
  let pts = 0;
  const gt = info.gt_score;
  if (typeof gt === "number") {
    if (gt >= 75) pts += 10;
    else if (gt >= 60) pts += 8;
    else if (gt >= 45) pts += 6;
    else if (gt >= 30) pts += 3;
    else if (gt > 0) pts += 1;
  }
  if (Array.isArray(info.websites) && info.websites.length > 0) pts += 3;
  if (info.twitter_handle) pts += 2;
  return { points: pts, scored: true };
}

export function bandFor(score) {
  if (score >= 65) return "Lower (relative)";
  if (score >= 45) return "Elevated";
  if (score >= 28) return "High";
  return "Extreme";
}

// Trap rules: a pool is dropped from the watchlist when any rule fires.
// Reasons are written into the brief verbatim, with the numbers behind them.
export function trapReasons(pool, nowMs) {
  const reasons = [];
  const tx = pool.txns_24h || {};
  const totalTx = (tx.buys || 0) + (tx.sells || 0);
  if (pool.reserve_usd != null && pool.reserve_usd < 1_000) {
    reasons.push(`liquidity $${fmt(pool.reserve_usd)} is under the $1,000 floor`);
  }
  if (totalTx === 0 || ((tx.unique_traders ?? 0) <= 2 && (pool.volume_24h_usd ?? 0) < 50)) {
    reasons.push("no meaningful trading activity in the data returned");
  }
  if (totalTx >= 20 && tx.sells / totalTx >= 0.92) {
    reasons.push(`${Math.round((tx.sells / totalTx) * 100)}% of transactions are sells (one-way flow)`);
  }
  return reasons;
}

export function scorePool(pool, tokenInfo, nowMs) {
  const ageH = poolAgeHours(pool, nowMs);
  const tx = pool.txns_24h || {};
  const parts = {
    liquidity: liquidityPoints(pool.reserve_usd),
    age: agePoints(ageH),
    traders: traderPoints(tx.unique_traders),
    volume: volumePoints(pool.volume_24h_usd),
    flow: flowPoints(tx.buys, tx.sells),
  };
  const ti = tokenInfoPoints(tokenInfo);
  parts.token_info = ti.points;
  const score = Object.values(parts).reduce((a, b) => a + b, 0);
  return {
    score,
    band: bandFor(score),
    parts,
    age_hours: ageH,
    token_info_scored: ti.scored,
  };
}

export function fmt(n) {
  if (n == null || Number.isNaN(Number(n))) return "n/a";
  const v = Number(n);
  if (v >= 1_000_000) return (v / 1_000_000).toFixed(2) + "M";
  if (v >= 1_000) return (v / 1_000).toFixed(1) + "K";
  return v.toFixed(v < 10 ? 2 : 0);
}
