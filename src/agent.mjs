// PoolScout agent — screens the newest Solana pools and writes a risk brief.
//
// Pipeline:
//   1. Fetch newest Solana pools: Coingecko Onchain Megafilter (Analyst plan,
//      needs COINGECKO_API_KEY) — fallback: GeckoTerminal new_pools.
//   2. Score every pool on pool-level signals; fetch Coingecko token info for
//      the top candidates and re-score with token-info signals included.
//   3. Apply trap rules, then write brief.md + index.html and keep the raw
//      capture under data/captures/.
//
// The API key is read from .env (project root) or from the file passed with
// --env-file. It is never printed, logged, or written to any output file.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scorePool, trapReasons } from "./score.mjs";
import { renderMarkdown, renderHtml } from "./render.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const CG_PRO = "https://pro-api.coingecko.com/api/v3";
const GT = "https://api.geckoterminal.com/api/v2";
const MAX_CANDIDATES = 60;
const TOKEN_INFO_TOP_N = 15;

function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

async function loadKey() {
  if (process.env.COINGECKO_API_KEY) return process.env.COINGECKO_API_KEY;
  const argIdx = process.argv.indexOf("--env-file");
  const files = argIdx >= 0 ? [process.argv[argIdx + 1]] : [join(root, ".env")];
  for (const f of files) {
    try {
      const env = parseEnv(await readFile(f, "utf8"));
      if (env.COINGECKO_API_KEY) return env.COINGECKO_API_KEY;
    } catch { /* file absent — fall through */ }
  }
  return "";
}

async function getJson(url, headers) {
  const r = await fetch(url, { headers: { Accept: "application/json", ...headers } });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url.split("?")[0]}`);
  return r.json();
}

function normalizePool(p) {
  const a = p.attributes || {};
  const rel = p.relationships || {};
  const baseId = rel.base_token?.data?.id || "";
  return {
    name: a.name ?? null,
    address: a.address ?? null,
    base_token_address: baseId.startsWith("solana_") ? baseId.slice("solana_".length) : null,
    price_usd: a.base_token_price_usd != null ? Number(a.base_token_price_usd) : null,
    reserve_usd: a.reserve_in_usd != null ? Number(a.reserve_in_usd) : null,
    volume_24h_usd: a.volume_usd?.h24 != null ? Number(a.volume_usd.h24) : null,
    fdv_usd: a.fdv_usd != null ? Number(a.fdv_usd) : null,
    pool_created_at: a.pool_created_at ?? null,
    txns_24h: a.transactions?.h24
      ? { buys: a.transactions.h24.buys, sells: a.transactions.h24.sells, unique_traders: a.transactions.h24.unique_traders }
      : null,
  };
}

async function fetchMegafilter(key, notes) {
  const pools = [];
  for (const page of [1, 2]) {
    const j = await getJson(
      `${CG_PRO}/onchain/pools/megafilter?page=${page}&networks=solana`,
      { "x-cg-pro-api-key": key }
    );
    pools.push(...(j.data || []).map(normalizePool));
    if (!(j.data || []).length) break;
  }
  notes.push(`Megafilter returned ${pools.length} Solana pools across pages 1–2.`);
  return pools;
}

async function fetchGeckoTerminalNewPools(notes) {
  const pools = [];
  for (const page of [1, 2]) {
    const j = await getJson(`${GT}/networks/solana/new_pools?page=${page}`, {});
    pools.push(...(j.data || []).map(normalizePool));
    if (!(j.data || []).length) break;
  }
  notes.push(`GeckoTerminal new_pools returned ${pools.length} Solana pools across pages 1–2.`);
  return pools;
}

async function fetchTokenInfo(key, tokenAddress) {
  const path = `/onchain/networks/solana/tokens/${tokenAddress}/info`;
  try {
    if (key) {
      const j = await getJson(CG_PRO + path, { "x-cg-pro-api-key": key });
      return pickTokenInfo(j);
    }
    throw new Error("no key");
  } catch {
    const j = await getJson(GT + path.replace("/onchain", ""), {});
    return pickTokenInfo(j);
  }
}

function pickTokenInfo(j) {
  const a = j?.data?.attributes;
  if (!a) return null;
  return {
    name: a.name ?? null,
    symbol: a.symbol ?? null,
    gt_score: typeof a.gt_score === "number" ? a.gt_score : (a.gt_score != null ? Number(a.gt_score) : null),
    websites: Array.isArray(a.websites) ? a.websites : [],
    twitter_handle: a.twitter_handle ?? null,
  };
}

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

async function main() {
  const nowMs = Date.now();
  const capturedAt = new Date(nowMs).toISOString();
  const notes = [];
  const key = await loadKey();

  // 1. Pools — BOTH sources, merged. The megafilter (Analyst) returns a
  // quality-leaning set; GeckoTerminal new_pools is the raw newest-first
  // firehose where the traps actually live. Screening only one of them
  // would misrepresent the other, so the brief covers the union.
  const pools = [];
  const sourcesUsed = [];
  if (key) {
    try {
      const mf = await fetchMegafilter(key, notes);
      for (const p of mf) { p.sources = ["megafilter"]; pools.push(p); }
      sourcesUsed.push("Coingecko Onchain Megafilter (Analyst plan)");
    } catch (e) {
      notes.push(`Megafilter failed (${e.message}); continuing with GeckoTerminal only.`);
    }
  } else {
    notes.push("No COINGECKO_API_KEY configured; megafilter skipped, GeckoTerminal only.");
  }
  try {
    const gt = await fetchGeckoTerminalNewPools(notes);
    for (const p of gt) { p.sources = ["geckoterminal_new_pools"]; pools.push(p); }
    sourcesUsed.push("GeckoTerminal networks/solana/new_pools");
  } catch (e) {
    if (!pools.length) throw e;
    notes.push(`GeckoTerminal new_pools failed (${e.message}); continuing with megafilter only.`);
  }
  const poolSource = sourcesUsed.join(" + ");

  // Dedupe by pool address (merging source tags), newest first, cap the set.
  const byAddress = new Map();
  for (const p of pools) {
    if (!p.address) continue;
    const prev = byAddress.get(p.address);
    if (prev) prev.sources = [...new Set([...prev.sources, ...p.sources])];
    else byAddress.set(p.address, p);
  }
  const deduped = [...byAddress.values()]
    .sort((a, b) => String(b.pool_created_at || "").localeCompare(String(a.pool_created_at || "")))
    .slice(0, MAX_CANDIDATES);
  notes.push(`Candidate set after dedupe/newest-first cap: ${deduped.length} pools.`);
  pools.length = 0;
  pools.push(...deduped);

  // 2. Preliminary score (pool signals only), then token info for the top N.
  for (const p of pools) p.score_detail = scorePool(p, null, nowMs);
  const ranked = [...pools].sort((a, b) => b.score_detail.score - a.score_detail.score);
  let infoOk = 0;
  for (const p of ranked.slice(0, TOKEN_INFO_TOP_N)) {
    if (!p.base_token_address) continue;
    try {
      p.token_info = await fetchTokenInfo(key, p.base_token_address);
      if (p.token_info) infoOk++;
    } catch (e) {
      notes.push(`Token info failed for ${p.name || p.address} (${e.message}); scored without it.`);
    }
    await sleep(150);
  }
  notes.push(`Token info retrieved for ${infoOk} of the top ${TOKEN_INFO_TOP_N} candidates.`);

  // Final score with token info, then trap filter.
  for (const p of pools) {
    p.score_detail = scorePool(p, p.token_info || null, nowMs);
    p.trap_reasons = trapReasons(p, nowMs);
    p.trap = p.trap_reasons.length > 0;
  }
  pools.sort((a, b) => (a.trap - b.trap) || (b.score_detail.score - a.score_detail.score));

  const run = { captured_at: capturedAt, pool_source: poolSource, pools, notes };

  // 3. Outputs: raw capture + brief.md + index.html.
  const stamp = capturedAt.replace(/[:.]/g, "-");
  await mkdir(join(root, "data", "captures"), { recursive: true });
  await writeFile(join(root, "data", "captures", `run-${stamp}.json`), JSON.stringify(run, null, 2));
  await writeFile(join(root, "brief.md"), renderMarkdown(run));
  await writeFile(join(root, "index.html"), renderHtml(run));

  const kept = pools.filter((p) => !p.trap).length;
  console.log(`PoolScout run complete: source=${poolSource}`);
  console.log(`screened=${pools.length} kept=${kept} dropped=${pools.length - kept} token_info=${infoOk}`);
  console.log(`captured_at=${capturedAt}`);
  console.log("Wrote brief.md, index.html, and data/captures/ snapshot.");
}

main().catch((e) => {
  console.error("PoolScout run FAILED:", e.message);
  process.exit(1);
});
