// Deterministic paper-trading bot for the pump.fun 6h replay (agent-fun/replay/v2).
// Idea: most new coins bleed fees; only join coins where many distinct buyers are
// still pushing SOL in, price is rising but not yet parabolic, and the curve is
// deep enough that a >=0.01 SOL ticket fits under the 1%-of-real-reserve cap.
// Exits are mechanical: take-profit, trailing stop, hard stop, flow reversal and
// a time stop, because a 6h window rewards realised scalps, not hope.
// No clock, no randomness, no network: decisions depend only on batch data.
import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000n;
const WINDOW_SLOTS = 54_000; // ~6h at ~0.4s/slot, only used for pacing

interface Flow { slot: number; buy: boolean; sol: number; user: string }
interface Coin {
  firstSlot: number;
  trades: number;
  buyers: Set<string>;
  flow: Flow[];              // recent trades, pruned by slot
  prices: { slot: number; p: number }[];
  lastPrice: number;
  entered: boolean;
  exitedSlot: number;
}
interface Held { entrySlot: number; peakPnl: number; cost: number }

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const sellPending = new Set<string>();
let firstSlot = -1;
let enteredCount = 0;

function priceOf(vq: bigint, vt: bigint): number {
  if (vt <= 0n) return 0;
  // scale to keep float precision: price in lamports per token unit
  return Number((vq * 1_000_000_000n) / vt) / 1e9;
}

function coinOf(mint: string, slot: number): Coin {
  let c = coins.get(mint);
  if (!c) {
    c = { firstSlot: slot, trades: 0, buyers: new Set(), flow: [], prices: [], lastPrice: 0, entered: false, exitedSlot: -1 };
    coins.set(mint, c);
  }
  return c;
}

function recent(c: Coin, slot: number, span: number) {
  let buySol = 0, sellSol = 0, buys = 0, sells = 0;
  const users = new Set<string>();
  for (const f of c.flow) {
    if (slot - f.slot > span) continue;
    if (f.buy) { buySol += f.sol; buys++; users.add(f.user); }
    else { sellSol += f.sol; sells++; }
  }
  return { buySol, sellSol, buys, sells, users: users.size };
}

function momentum(c: Coin, slot: number, span: number): number | null {
  // price change vs the oldest sample at least `span` slots back (within 3x span)
  let ref: number | null = null;
  for (const s of c.prices) {
    if (slot - s.slot >= span && slot - s.slot <= span * 4) { ref = s.p; break; }
  }
  if (ref === null || ref <= 0 || c.lastPrice <= 0) return null;
  return c.lastPrice / ref - 1;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    if (firstSlot < 0) firstSlot = slot;
    const elapsed = slot - firstSlot;
    const orders: OrderInput[] = [];
    const touched = new Set<string>();
    // a rejected buy never entered: free the coin for a later retry
    for (const f of batch.fills) {
      if (f.side === 'sell') sellPending.delete(f.mint);
      if (f.side === 'buy' && f.status !== 'filled') {
        const c = coins.get(f.mint);
        if (c && c.entered && !state.positions.has(f.mint)) {
          c.entered = false;
          enteredCount = Math.max(0, enteredCount - 1);
          held.delete(f.mint);
        }
      }
    }

    for (const e of batch.events) {
      const c = coinOf(e.mint, slot);
      touched.add(e.mint);
      if (e.event === 'TradeEvent') {
        c.trades++;
        const sol = Number(BigInt(e.sol_amount)) / 1e9;
        c.flow.push({ slot, buy: e.is_buy, sol, user: e.user });
        if (e.is_buy && c.buyers.size < 400) c.buyers.add(e.user);
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (p > 0) {
          c.lastPrice = p;
          if (c.prices.length === 0 || slot - c.prices[c.prices.length - 1].slot >= 15) {
            c.prices.push({ slot, p });
            if (c.prices.length > 240) c.prices.splice(0, c.prices.length - 240);
          }
        }
        while (c.flow.length > 0 && slot - c.flow[0].slot > 900) c.flow.shift();
        if (c.flow.length > 300) c.flow.splice(0, c.flow.length - 300);
      }
    }
    // refresh lastPrice for held coins from marks via state curves
    for (const mint of held.keys()) {
      const curve = state.curves.get(mint);
      const c = coins.get(mint);
      if (curve && c) {
        const p = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (p > 0) c.lastPrice = p;
      }
    }

    // ---- exits first -------------------------------------------------------
    for (const [mint, pos] of [...state.positions]) {
      const c = coins.get(mint);
      if (!c || c.lastPrice <= 0) continue;
      let h = held.get(mint);
      if (!h) { h = { entrySlot: slot, peakPnl: 0, cost: Number(pos.cost_lamports) / 1e9 }; held.set(mint, h); }
      // estimated value: tokens * price, less ~1.6% round-trip curve fees still to pay on exit
      const estValue = (Number(pos.token_amount) * c.lastPrice) / 1e9 * 0.984;
      const pnl = h.cost > 0 ? estValue / h.cost - 1 : 0;
      if (pnl > h.peakPnl) h.peakPnl = pnl;
      const age = slot - h.entrySlot;
      const flow = recent(c, slot, 120);
      const flowBad = flow.sellSol > flow.buySol * 1.6 && flow.sellSol > 0.25;
      const curve = state.curves.get(mint);
      let reason = '';
      if (curve?.complete) reason = 'complete';
      else if (pnl >= 0.14) reason = 'take-profit';
      else if (h.peakPnl >= 0.07 && pnl <= h.peakPnl - 0.045) reason = 'trailing';
      else if (pnl <= -0.075) reason = 'stop-loss';
      else if (flowBad && pnl < 0.02 && age > 60) reason = 'flow-reversal';
      else if (age > 520 && pnl < 0.025) reason = 'time-stop';
      else if (age > 1800) reason = 'hard-time-stop';
      else if (elapsed > WINDOW_SLOTS - 600) reason = 'window-end';
      if (reason && orders.length < 14 && !sellPending.has(mint)) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 900 });
        sellPending.add(mint);
        c.exitedSlot = slot;
      }
    }

    // ---- entries -----------------------------------------------------------
    // pacing for the >=20 distinct round-trip guardrail: loosen late if behind
    const frac = Math.min(1, elapsed / WINDOW_SLOTS);
    const behind = enteredCount < 26 * frac; // want ~26 entries spread over window
    const late = elapsed > WINDOW_SLOTS - 3500;
    if (!late && state.committedPositionCount() < 5) {
      interface Cand { mint: string; score: number; ticket: bigint }
      const cands: Cand[] = [];
      const cash = state.freeCashLamports();
      for (const mint of touched) {
        const c = coins.get(mint)!;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete || c.entered) continue;
        if (state.positions.has(mint)) continue;
        const age = slot - c.firstSlot;
        const reserve = Number(curve.real_quote_reserves) / 1e9;
        const maxBuy = state.maxBuyLamports(mint);
        if (maxBuy < 13_000_000n) continue;              // ticket must clear 0.01 SOL round-trip bar
        if (reserve < 1.3 || reserve > 90) continue;
        if (age < 25 || age > 9000) continue;
        const flow = recent(c, slot, 180);
        const mom = momentum(c, slot, 120);
        const momFast = momentum(c, slot, 45);
        if (mom === null) continue;
        const minTrades = behind && frac > 0.35 ? 7 : 9;
        const minBuyers = behind && frac > 0.35 ? 4 : 5;
        if (c.trades < minTrades || flow.users < minBuyers) continue;
        const buyShare = flow.buySol / Math.max(1e-9, flow.buySol + flow.sellSol);
        if (buyShare < (behind && frac > 0.35 ? 0.54 : 0.58)) continue;
        if (flow.buySol < 0.22) continue;                 // real inflow, not dust
        if (mom < 0.02 || mom > 0.65) continue;           // rising, not parabolic
        if (momFast !== null && momFast < -0.04) continue; // not already rolling over
        if (c.buyers.size < 6) continue;                  // breadth over the coin's life
        const score =
          Math.min(2, flow.buySol) * 1.2 +
          buyShare * 2 +
          Math.min(0.4, mom) * 3 +
          Math.min(1, flow.users / 14) +
          (reserve >= 3 && reserve <= 35 ? 0.5 : 0);
        // ticket: scale with score, capped by the reserve cap and 2.2% of bankroll
        const wantSol = 0.04 + Math.max(0, score - 2.2) * 0.055;
        let ticket = BigInt(Math.floor(wantSol * 1e9));
        const capTicket = (maxBuy * 92n) / 100n;
        if (ticket > capTicket) ticket = capTicket;
        const bankrollCap = (SOL * 22n) / 100n;           // 0.22 SOL max per coin
        if (ticket > bankrollCap) ticket = bankrollCap;
        if (ticket < 12_000_000n) continue;
        if (ticket > cash / 4n) continue;
        cands.push({ mint, score, ticket });
      }
      cands.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
      let slotsFree = 5 - state.committedPositionCount();
      // normally one new entry per batch (decided on 2-slot-old data); two
      // when pacing says the 20-coin guardrail is at risk
      let maxNew = behind && frac > 0.3 ? 2 : 1;
      for (const cand of cands) {
        if (slotsFree <= 0 || orders.length >= 15 || maxNew <= 0) break;
        orders.push({ side: 'buy', mint: cand.mint, quote_lamports: cand.ticket, max_slippage_bps: 650 });
        const c = coins.get(cand.mint)!;
        c.entered = true;
        enteredCount++;
        held.set(cand.mint, { entrySlot: slot, peakPnl: 0, cost: Number(cand.ticket) / 1e9 });
        slotsFree--;
        maxNew--;
      }
    }

    // prune dead coins occasionally to bound memory on a 6h tape
    if (coins.size > 6000 && batch.seq % 200 === 0) {
      for (const [mint, c] of coins) {
        if (!state.positions.has(mint) && slot - c.firstSlot > 12000) coins.delete(mint);
        if (coins.size <= 4500) break;
      }
    }
    return orders;
  },
});
