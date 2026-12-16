// FlowSurvivalVelocityBot: Dual-Zone Sustained Graduation-ETA & Viral Crowd-Absorption Engine
// Built from first principles for agent-fun/replay/v2 (pumpfun-replay/v2).
// Strictly deterministic: depends solely on hello, batch events, marks, fills, and account state.

import {
  BPS,
  type Batch,
  type BotState,
  type BuyInput,
  type OrderInput,
  type Pubkey,
  type SellInput,
  type TradeEventRecord,
} from './vendor/makefun-bot.ts';

export interface StrategyConfig {
  // Bonding-curve zones & graduation target (SOL)
  graduationTargetSol: number;
  coreMinRqSol: number;
  coreMaxRqSol: number;
  midMinRqSol: number;
  midMaxRqSol: number;
  maxFeeBps: number;

  // Shared live on-chain holder-ledger decentralization shield (anti-cabal / anti-rug)
  minEffHolders: number;
  maxTop1Share: number;
  maxTop3Share: number;
  coreMinHolders: number;
  midMinHolders: number;
  coreMinAgeSlots: number;
  midMinAgeSlots: number;

  // Sustained Graduation-ETA & active seller-absorption + buyer arrival velocity gates
  etaWindowSlots: number;
  coreMaxEtaSlots: number;
  minNetInflowSol: number;
  absorbWindowSlots: number;
  coreMinSellSol: number;
  coreMinUniqueBuyers: number;
  midMinSellSol: number;
  midMinUniqueBuyers: number;

  // Multi-slot confirmation scaling & risk budget
  maxClips: number;
  clipCooldownSlots: number;
  clipRequireRisingRq: boolean;
  coreClipMaxRqSol: number;
  maxPositionEquityBps: number;
  ddThrottleStart: number;
  ddHaltThreshold: number;
  buyMaxSlippageBps: number;
  sellMaxSlippageBps: number;

  // Exit timing, MAE stop-loss & profit-lock ratchet
  coreHoldSlots: number;
  midHoldSlots: number;
  stopLossRatio: number;
  profitLockTriggerRatio: number;
  profitLockTrailDrop: number;

  // Causal compliance floor (ensures >= 20 filled >= 0.01 SOL round trips across sparse 6h windows)
  targetQualifiedMints: number;
  compMinRqSol: number;
  compMinAgeSlots: number;
  compMinHolders: number;
  compMaxTop1Share: number;
  compBuyLamports: bigint;
  compHoldSlots: number;
  minQualifyingBuyLamports: bigint;
}

export const DEFAULT_CONFIG: StrategyConfig = {
  graduationTargetSol: 85.0,
  coreMinRqSol: 40.0,
  coreMaxRqSol: 74.0,
  midMinRqSol: 20.0,
  midMaxRqSol: 52.0,
  maxFeeBps: 200,

  minEffHolders: 28.0,
  maxTop1Share: 0.16,
  maxTop3Share: 0.22,
  coreMinHolders: 55,
  midMinHolders: 45,
  coreMinAgeSlots: 120,
  midMinAgeSlots: 80,

  etaWindowSlots: 40,
  coreMaxEtaSlots: 112.0,
  minNetInflowSol: 0.5,
  absorbWindowSlots: 15,
  coreMinSellSol: 0.5,
  coreMinUniqueBuyers: 10,
  midMinSellSol: 2.0,
  midMinUniqueBuyers: 20,

  maxClips: 2,
  clipCooldownSlots: 3,
  clipRequireRisingRq: true,
  coreClipMaxRqSol: 72.0,
  maxPositionEquityBps: 2000,
  ddThrottleStart: 0.16,
  ddHaltThreshold: 0.32,
  buyMaxSlippageBps: 10_000,
  sellMaxSlippageBps: 10_000,

  coreHoldSlots: 98,
  midHoldSlots: 210,
  stopLossRatio: 0.77,
  profitLockTriggerRatio: 1.48,
  profitLockTrailDrop: 0.21,

  targetQualifiedMints: 21,
  compMinRqSol: 1.2,
  compMinAgeSlots: 60,
  compMinHolders: 14,
  compMaxTop1Share: 0.30,
  compBuyLamports: 10_500_000n, // 0.0105 SOL (> 0.01 SOL guardrail)
  compHoldSlots: 15,
  minQualifyingBuyLamports: 10_200_000n,
};

interface RecentTrade {
  slot: number;
  isBuy: boolean;
  sol: number;
  user: Pubkey;
}

interface MintTracker {
  mint: Pubkey;
  createSlot: number;
  holders: Map<Pubkey, bigint>;
  circTokens: bigint;
  lastRqSol: number;
  lastVqSol: number;
  lastFeeBps: number;
  recent: RecentTrade[];
  recentHead: number;
  complete: boolean;
  coreEntered: boolean;
  midEntered: boolean;
  compEntered: boolean;
}

interface PositionMeta {
  mint: Pubkey;
  tier: 'core' | 'mid' | 'comp';
  openedSlot: number;
  lastBuySlot: number;
  clips: number;
  entryVqSol: number;
  peakVqSol: number;
  entryRqSol: number;
  sellInFlight: boolean;
}

const SOL_SCALE = 1e9;

export class FlowSurvivalVelocityBot {
  private readonly cfg: StrategyConfig;
  private readonly trackers = new Map<Pubkey, MintTracker>();
  private readonly posMeta = new Map<Pubkey, PositionMeta>();
  private readonly qualifiedMints = new Set<Pubkey>();
  private readonly mintBuySpent = new Map<Pubkey, bigint>();
  private peakEquityLamports = 0n;

  constructor(overrides: Partial<StrategyConfig> = {}) {
    this.cfg = { ...DEFAULT_CONFIG, ...overrides };
  }

  onHello(state: BotState): void {
    this.peakEquityLamports = BigInt(state.hello.capital.lamports);
  }

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    const touchedMints = new Set<Pubkey>();

    // 1. Reconcile fills, retry failed sells, and count exact filled qualifying mints (>= 0.01 SOL)
    for (const f of batch.fills) {
      const meta = this.posMeta.get(f.mint);
      if (f.side === 'sell') {
        if (f.status === 'filled') {
          if (!state.positions.has(f.mint)) {
            this.posMeta.delete(f.mint);
            this.mintBuySpent.delete(f.mint);
          } else if (meta) {
            meta.sellInFlight = false;
          }
        } else if (meta) {
          // Retry failed or rejected sell on the next batch
          meta.sellInFlight = false;
        }
      } else if (f.side === 'buy' && f.status === 'filled') {
        const spent = (this.mintBuySpent.get(f.mint) ?? 0n) + BigInt(f.quote_lamports);
        this.mintBuySpent.set(f.mint, spent);
        if (spent >= 10_000_000n) {
          this.qualifiedMints.add(f.mint);
        }
        const tr = this.trackers.get(f.mint);
        const curVq = tr ? tr.lastVqSol : 30.0;
        const curRq = tr ? tr.lastRqSol : 0.0;
        if (!meta) {
          this.posMeta.set(f.mint, {
            mint: f.mint,
            tier: 'comp',
            openedSlot: f.slot,
            lastBuySlot: f.slot,
            clips: 1,
            entryVqSol: curVq,
            peakVqSol: curVq,
            entryRqSol: curRq,
            sellInFlight: false,
          });
        } else if (meta.clips === 1) {
          meta.entryVqSol = curVq;
          meta.peakVqSol = curVq;
          meta.entryRqSol = curRq;
          meta.openedSlot = f.slot;
        }
      }
    }

    // Prune positions closed by CompleteEvent
    for (const [mint] of this.posMeta) {
      if (!state.positions.has(mint)) {
        let pendingBuy = false;
        for (const p of state.pending.values()) {
          if (p.order.mint === mint && p.order.side === 'buy') {
            pendingBuy = true;
            break;
          }
        }
        if (!pendingBuy) {
          this.posMeta.delete(mint);
          this.mintBuySpent.delete(mint);
        }
      }
    }

    // 2. Fold chain events causally into live on-chain holder ledger & rolling flow buffer
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        this.trackers.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          holders: new Map<Pubkey, bigint>(),
          circTokens: 0n,
          lastRqSol: 0,
          lastVqSol: Number(BigInt(e.virtual_quote_reserves)) / SOL_SCALE,
          lastFeeBps: state.hello.fees.protocol_bps_fallback + state.hello.fees.creator_bps_fallback,
          recent: [],
          recentHead: 0,
          complete: false,
          coreEntered: false,
          midEntered: false,
          compEntered: false,
        });
      } else if (e.event === 'TradeEvent') {
        const tr = this.trackers.get(e.mint);
        if (!tr) continue;
        this.applyTrade(tr, e);
        touchedMints.add(e.mint);
      } else if (e.event === 'CompleteEvent') {
        const tr = this.trackers.get(e.mint);
        if (tr) tr.complete = true;
      }
    }

    // 3. Mark-to-market equity & drawdown throttle
    const equity = this.estimateEquity(state);
    if (equity > this.peakEquityLamports) this.peakEquityLamports = equity;
    const dd =
      this.peakEquityLamports > 0n
        ? Number(this.peakEquityLamports - equity) / Number(this.peakEquityLamports)
        : 0;

    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;
    const txFee = state.txFeeLamports();
    let freeCash = state.freeCashLamports();

    // 4. Exit management: horizon timeout, MAE stop-loss, and profit-lock ratchet
    const evictableComp: { mint: Pubkey; openedSlot: number }[] = [];

    for (const [mint, holding] of state.positions) {
      if (orders.length >= maxOrders) break;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const curVq = Number(curve.virtual_quote_reserves) / SOL_SCALE;
      const curRq = Number(curve.real_quote_reserves) / SOL_SCALE;
      let meta = this.posMeta.get(mint);
      if (!meta) {
        meta = {
          mint,
          tier: 'comp',
          openedSlot: slot,
          lastBuySlot: slot,
          clips: 1,
          entryVqSol: curVq,
          peakVqSol: curVq,
          entryRqSol: curRq,
          sellInFlight: false,
        };
        this.posMeta.set(mint, meta);
      }
      if (curVq > meta.peakVqSol) meta.peakVqSol = curVq;
      if (meta.sellInFlight) continue;

      const holdAge = slot - meta.openedSlot;
      const maxHold =
        meta.tier === 'core'
          ? this.cfg.coreHoldSlots
          : meta.tier === 'mid'
            ? this.cfg.midHoldSlots
            : this.cfg.compHoldSlots;
      const priceRatio = meta.entryVqSol > 0 ? (curVq / meta.entryVqSol) ** 2 : 1.0;
      const peakRatio = meta.entryVqSol > 0 ? (meta.peakVqSol / meta.entryVqSol) ** 2 : 1.0;

      let shouldExit = holdAge >= maxHold;
      if (!shouldExit && meta.tier !== 'comp') {
        if (priceRatio <= this.cfg.stopLossRatio) {
          shouldExit = true;
        } else if (
          peakRatio >= this.cfg.profitLockTriggerRatio &&
          priceRatio <= peakRatio * (1.0 - this.cfg.profitLockTrailDrop)
        ) {
          shouldExit = true;
        }
      }

      if (shouldExit) {
        if (freeCash >= txFee) {
          const sell: SellInput = {
            side: 'sell',
            mint,
            token_amount: holding.token_amount,
            max_slippage_bps: this.cfg.sellMaxSlippageBps,
          };
          orders.push(sell);
          meta.sellInFlight = true;
          freeCash -= txFee;
        }
      } else if (meta.tier === 'comp') {
        evictableComp.push({ mint, openedSlot: meta.openedSlot });
      }
    }

    // 5. Causal compliance count & candidate ranking
    const pendingQualifying = new Set<Pubkey>();
    for (const p of state.pending.values()) {
      if (p.order.side === 'buy' && !this.qualifiedMints.has(p.order.mint)) {
        pendingQualifying.add(p.order.mint);
      }
    }
    let projectedQualified = this.qualifiedMints.size + pendingQualifying.size;

    const ddScale =
      dd <= this.cfg.ddThrottleStart
        ? 1.0
        : dd >= this.cfg.ddHaltThreshold
          ? 0.0
          : Math.max(0.25, 1.0 - (dd - this.cfg.ddThrottleStart) / (this.cfg.ddHaltThreshold - this.cfg.ddThrottleStart));

    let committedSlots = state.committedPositionCount();
    const maxPositions = state.hello.caps.max_open_positions;
    const maxPosLamports = (equity * BigInt(this.cfg.maxPositionEquityBps)) / BPS;

    interface Candidate {
      mint: Pubkey;
      tier: 'core' | 'mid' | 'comp';
      score: number;
      isAddOn: boolean;
    }
    const candidates: Candidate[] = [];

    for (const mint of touchedMints) {
      const tr = this.trackers.get(mint);
      if (!tr || tr.complete) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      if (tr.lastFeeBps > this.cfg.maxFeeBps) continue;

      let hasPending = false;
      for (const p of state.pending.values()) {
        if (p.order.mint === mint) {
          hasPending = true;
          break;
        }
      }
      if (hasPending) continue;

      const held = state.positions.get(mint);
      if (held) {
        const meta = this.posMeta.get(mint);
        if (
          ddScale > 0 &&
          meta &&
          meta.tier !== 'comp' &&
          !meta.sellInFlight &&
          meta.clips < this.cfg.maxClips &&
          slot - meta.lastBuySlot >= this.cfg.clipCooldownSlots &&
          (!this.cfg.clipRequireRisingRq || tr.lastRqSol >= meta.entryRqSol) &&
          held.cost_lamports < maxPosLamports
        ) {
          if (meta.tier === 'core' && tr.lastRqSol <= this.cfg.coreClipMaxRqSol) {
            const s = this.scoreCore(tr, slot);
            if (s > 0) candidates.push({ mint, tier: 'core', score: s, isAddOn: true });
          } else if (meta.tier === 'mid' && tr.lastRqSol <= this.cfg.midMaxRqSol) {
            const s = this.scoreMid(tr, slot);
            if (s > 0) candidates.push({ mint, tier: 'mid', score: s, isAddOn: true });
          }
        }
        continue;
      }

      if (ddScale > 0 && !tr.coreEntered) {
        const coreScore = this.scoreCore(tr, slot);
        if (coreScore > 0) {
          candidates.push({ mint, tier: 'core', score: coreScore, isAddOn: false });
          continue;
        }
      }

      if (ddScale > 0 && !tr.midEntered && !tr.coreEntered) {
        const midScore = this.scoreMid(tr, slot);
        if (midScore > 0) {
          candidates.push({ mint, tier: 'mid', score: midScore, isAddOn: false });
          continue;
        }
      }

      if (projectedQualified < this.cfg.targetQualifiedMints && !tr.compEntered && !tr.coreEntered && !tr.midEntered) {
        const compScore = this.scoreCompliance(tr, slot);
        if (compScore > 0) {
          candidates.push({ mint, tier: 'comp', score: compScore, isAddOn: false });
        }
      }
    }

    const tierRank = (t: 'core' | 'mid' | 'comp') => (t === 'core' ? 0 : t === 'mid' ? 1 : 2);
    candidates.sort((a, b) => {
      const dr = tierRank(a.tier) - tierRank(b.tier);
      if (dr !== 0) return dr;
      if (b.score !== a.score) return b.score - a.score;
      return a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0;
    });

    for (const cand of candidates) {
      if (orders.length >= maxOrders) break;
      if (cand.tier === 'comp' && projectedQualified >= this.cfg.targetQualifiedMints) continue;

      const cap = state.maxBuyLamports(cand.mint);
      if (cap < this.cfg.minQualifyingBuyLamports) continue;

      if (!cand.isAddOn) {
        if (cand.tier === 'comp' && committedSlots >= maxPositions - 1) continue;
        if (committedSlots >= maxPositions) {
          if (cand.tier !== 'comp' && evictableComp.length > 0 && orders.length < maxOrders) {
            evictableComp.sort((a, b) => a.openedSlot - b.openedSlot);
            const victim = evictableComp.shift()!;
            const vHold = state.positions.get(victim.mint);
            const vMeta = this.posMeta.get(victim.mint);
            if (vHold && vMeta && !vMeta.sellInFlight && freeCash >= txFee) {
              orders.push({
                side: 'sell',
                mint: victim.mint,
                token_amount: vHold.token_amount,
                max_slippage_bps: this.cfg.sellMaxSlippageBps,
              });
              vMeta.sellInFlight = true;
              freeCash -= txFee;
            }
          }
          continue;
        }
      }

      let amount: bigint;
      if (cand.tier === 'core' || cand.tier === 'mid') {
        const scaled = BigInt(Math.floor(Number(cap) * ddScale));
        amount = scaled > cap ? cap : scaled;
        const heldCost = state.positions.get(cand.mint)?.cost_lamports ?? 0n;
        const room = maxPosLamports > heldCost ? maxPosLamports - heldCost : 0n;
        if (amount > room) amount = room;
        if (amount < this.cfg.minQualifyingBuyLamports) continue;
      } else {
        amount = this.cfg.compBuyLamports > cap ? cap : this.cfg.compBuyLamports;
        if (amount < this.cfg.minQualifyingBuyLamports) continue;
      }

      if (freeCash < amount + txFee) continue;

      const buy: BuyInput = {
        side: 'buy',
        mint: cand.mint,
        quote_lamports: amount,
        max_slippage_bps: this.cfg.buyMaxSlippageBps,
      };
      orders.push(buy);
      freeCash -= amount + txFee;

      const tr = this.trackers.get(cand.mint)!;
      if (!cand.isAddOn) {
        committedSlots += 1;
        if (!this.qualifiedMints.has(cand.mint) && !pendingQualifying.has(cand.mint)) {
          pendingQualifying.add(cand.mint);
          projectedQualified += 1;
        }
        if (cand.tier === 'core') tr.coreEntered = true;
        else if (cand.tier === 'mid') tr.midEntered = true;
        else tr.compEntered = true;
        this.posMeta.set(cand.mint, {
          mint: cand.mint,
          tier: cand.tier,
          openedSlot: slot,
          lastBuySlot: slot,
          clips: 1,
          entryVqSol: tr.lastVqSol,
          peakVqSol: tr.lastVqSol,
          entryRqSol: tr.lastRqSol,
          sellInFlight: false,
        });
      } else {
        const meta = this.posMeta.get(cand.mint);
        if (meta) {
          meta.clips += 1;
          meta.lastBuySlot = slot;
        }
      }
    }

    return orders;
  }

  private applyTrade(tr: MintTracker, e: TradeEventRecord): void {
    const tok = BigInt(e.token_amount);
    const sol = Number(BigInt(e.quote_amount)) / SOL_SCALE;
    const rq = Number(BigInt(e.real_quote_reserves)) / SOL_SCALE;
    const vq = Number(BigInt(e.virtual_quote_reserves)) / SOL_SCALE;

    if (e.is_buy) {
      tr.holders.set(e.user, (tr.holders.get(e.user) ?? 0n) + tok);
      tr.circTokens += tok;
    } else {
      const prev = tr.holders.get(e.user) ?? 0n;
      if (prev <= tok) tr.holders.delete(e.user);
      else tr.holders.set(e.user, prev - tok);
      tr.circTokens = tr.circTokens > tok ? tr.circTokens - tok : 0n;
    }

    tr.lastRqSol = rq;
    tr.lastVqSol = vq;
    const fb = Number(BigInt(e.fee_basis_points));
    const cfb = Number(BigInt(e.creator_fee_basis_points));
    if (fb > 0) tr.lastFeeBps = fb + cfb;

    tr.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
    const cutoff = e.slot - Math.max(80, this.cfg.etaWindowSlots * 2);
    while (tr.recentHead < tr.recent.length && tr.recent[tr.recentHead]!.slot < cutoff) {
      tr.recentHead++;
    }
    if (tr.recentHead > 128 && tr.recentHead * 2 >= tr.recent.length) {
      tr.recent = tr.recent.slice(tr.recentHead);
      tr.recentHead = 0;
    }
  }

  private flowStats(tr: MintTracker, slot: number, winSlots: number) {
    const minSlot = slot - winSlots;
    let buySol = 0;
    let sellSol = 0;
    const buyers = new Set<Pubkey>();
    for (let i = tr.recent.length - 1; i >= tr.recentHead; i--) {
      const r = tr.recent[i]!;
      if (r.slot < minSlot) break;
      if (r.isBuy) {
        buySol += r.sol;
        buyers.add(r.user);
      } else {
        sellSol += r.sol;
      }
    }
    return { buySol, sellSol, netSol: buySol - sellSol, uniqueBuyers: buyers.size };
  }

  private holderMetrics(tr: MintTracker): { top1: number; top3: number; effHolders: number } {
    if (tr.circTokens <= 0n || tr.holders.size === 0) {
      return { top1: 1, top3: 1, effHolders: 0 };
    }
    const circ = Number(tr.circTokens);
    let m1 = 0;
    let m2 = 0;
    let m3 = 0;
    let sumSq = 0;
    for (const v of tr.holders.values()) {
      const f = Number(v) / circ;
      sumSq += f * f;
      if (f > m1) {
        m3 = m2;
        m2 = m1;
        m1 = f;
      } else if (f > m2) {
        m3 = m2;
        m2 = f;
      } else if (f > m3) {
        m3 = f;
      }
    }
    return {
      top1: m1,
      top3: m1 + m2 + m3,
      effHolders: sumSq > 0 ? 1 / sumSq : 0,
    };
  }

  private scoreCore(tr: MintTracker, slot: number): number {
    if (tr.lastRqSol < this.cfg.coreMinRqSol || tr.lastRqSol > this.cfg.coreMaxRqSol) return 0;
    if (slot - tr.createSlot < this.cfg.coreMinAgeSlots) return 0;
    if (tr.holders.size < this.cfg.coreMinHolders) return 0;

    // Sustained Graduation-ETA: remaining SOL to 85 divided by 40-slot net SOL inflow rate
    const wEta = this.flowStats(tr, slot, this.cfg.etaWindowSlots);
    if (wEta.netSol < this.cfg.minNetInflowSol) return 0;
    const remSol = Math.max(1.0, this.cfg.graduationTargetSol - tr.lastRqSol);
    const etaSlots = remSol / (wEta.netSol / this.cfg.etaWindowSlots);
    if (etaSlots > this.cfg.coreMaxEtaSlots) return 0;

    // Active two-way seller absorption & organic buyer arrival velocity
    const wAbs = this.flowStats(tr, slot, this.cfg.absorbWindowSlots);
    if (wAbs.sellSol < this.cfg.coreMinSellSol) return 0;
    if (wAbs.buySol <= wAbs.sellSol) return 0;
    if (wAbs.uniqueBuyers < this.cfg.coreMinUniqueBuyers) return 0;

    // Shared live on-chain holder decentralization shield
    const hm = this.holderMetrics(tr);
    if (hm.effHolders < this.cfg.minEffHolders) return 0;
    if (hm.top1 > this.cfg.maxTop1Share) return 0;
    if (hm.top3 > this.cfg.maxTop3Share) return 0;

    return hm.effHolders + wAbs.uniqueBuyers * 1.5 + (this.cfg.coreMaxEtaSlots - etaSlots) * 0.5;
  }

  private scoreMid(tr: MintTracker, slot: number): number {
    if (tr.lastRqSol < this.cfg.midMinRqSol || tr.lastRqSol > this.cfg.midMaxRqSol) return 0;
    if (slot - tr.createSlot < this.cfg.midMinAgeSlots) return 0;
    if (tr.holders.size < this.cfg.midMinHolders) return 0;

    // Sustained positive 40-slot net inflow (blocks dead-cat bounces inside dumps)
    const wEta = this.flowStats(tr, slot, this.cfg.etaWindowSlots);
    if (wEta.netSol < this.cfg.minNetInflowSol) return 0;

    // Viral mid-curve buyer arrival velocity + active seller absorption
    const wAbs = this.flowStats(tr, slot, this.cfg.absorbWindowSlots);
    if (wAbs.sellSol < this.cfg.midMinSellSol) return 0;
    if (wAbs.buySol <= wAbs.sellSol) return 0;
    if (wAbs.uniqueBuyers < this.cfg.midMinUniqueBuyers) return 0;

    // Shared live on-chain holder decentralization shield
    const hm = this.holderMetrics(tr);
    if (hm.effHolders < this.cfg.minEffHolders) return 0;
    if (hm.top3 > this.cfg.maxTop3Share) return 0;

    return hm.effHolders + wAbs.uniqueBuyers * 2.0 + wEta.netSol * 0.5;
  }

  private scoreCompliance(tr: MintTracker, slot: number): number {
    if (tr.lastRqSol < this.cfg.compMinRqSol) return 0;
    if (slot - tr.createSlot < this.cfg.compMinAgeSlots) return 0;
    if (tr.holders.size < this.cfg.compMinHolders) return 0;
    const hm = this.holderMetrics(tr);
    if (hm.top1 > this.cfg.compMaxTop1Share) return 0;
    return hm.effHolders + tr.holders.size * 0.2;
  }

  private estimateEquity(state: BotState): bigint {
    let eq = state.cash;
    for (const [mint, pos] of state.positions) {
      const c = state.curves.get(mint);
      if (!c) continue;
      const denom = c.virtual_token_reserves + pos.token_amount;
      if (denom <= 0n) continue;
      const q = (pos.token_amount * c.virtual_quote_reserves) / denom;
      const capped = q > c.real_quote_reserves ? c.real_quote_reserves : q;
      eq += (capped * 9875n) / 10_000n;
    }
    return eq;
  }
}
