import {
  BAG_COUNT,
  BAGS_PER_GROUP,
  type BagView,
  type ClaimEligibility,
  type ClaimResult,
  type ClaimVoucher,
  type OpSummary,
  type SeedBag,
  type SeedEvent,
} from './types';
import type { SeedBaseline } from './seeds';

export interface EngineState {
  baseline: SeedBaseline;
  events: SeedEvent[];
  /** bagNo -> 动态视图（基线档案 + 事件投影） */
  bags: Map<number, BagView>;
  /** 全部历史领取凭证（含已失效），按领取顺序保存 */
  vouchers: ClaimVoucher[];
  voucherIndex: Map<string, ClaimVoucher>;
  ops: Map<string, OpSummary>;
  /** 单调版本号，每次变更递增，供 React/同步层使用 */
  version: number;
}

export interface ActorCtx {
  tabId: string;
  gardener: string;
  now: number;
  newId: () => string;
}

const OP_LABEL: Record<SeedEvent['kind'], string> = {
  register: '登记',
  revoke: '撤销',
  claim: '领取',
};

function blankView(bag: SeedBag): BagView {
  return {
    ...bag,
    status: 'available',
    registerNote: '',
    revokeReason: '',
    claimant: '',
    claimAt: 0,
    claimTabId: '',
    registerAt: 0,
    registerTabId: '',
    revokeAt: 0,
    revokeTabId: '',
    voucherId: '',
    lastOpId: '',
  };
}

export function createEngineState(baseline: SeedBaseline): EngineState {
  const bags = new Map<number, BagView>();
  for (const bag of baseline.bags) bags.set(bag.bagNo, blankView(bag));
  return {
    baseline,
    events: [],
    bags,
    vouchers: [],
    voucherIndex: new Map(),
    ops: new Map(),
    version: 0,
  };
}

function touchOp(state: EngineState, e: SeedEvent): void {
  const existing = state.ops.get(e.opId);
  if (existing) {
    existing.eventCount += 1;
  } else {
    state.ops.set(e.opId, {
      opId: e.opId,
      label: `${OP_LABEL[e.kind]} ${state.baseline.bags[e.bagNo - 1]?.code ?? `#${e.bagNo}`}`,
      at: e.at,
      eventCount: 1,
      kind: e.kind,
      tabId: e.tabId,
      gardener: e.gardener,
    });
  }
}

function deactivateVoucher(state: EngineState, voucherId: string, reason: string): void {
  const v = state.voucherIndex.get(voucherId);
  if (v && v.active) {
    v.active = false;
    v.inactiveReason = reason;
  }
}

/** 单条事件投影；claim 在资格不满足时跳过（跨窗口并发竞争由重放顺序裁决，先领取者得） */
function applyEvent(state: EngineState, e: SeedEvent): void {
  const view = state.bags.get(e.bagNo);
  if (!view) return;
  state.events.push(e);
  touchOp(state, e);

  if (e.kind === 'register') {
    view.registerNote = e.note;
    view.registerAt = e.at;
    view.registerTabId = e.tabId;
    view.lastOpId = e.opId;
    // 撤销后重新登记 = 重新上架：回到可领取（若未被领取）
    if (view.status === 'revoked') {
      view.status = 'available';
      view.revokeReason = '';
      view.revokeAt = 0;
      view.revokeTabId = '';
    }
  } else if (e.kind === 'revoke') {
    if (view.status === 'claimed' && view.voucherId) {
      deactivateVoucher(state, view.voucherId, '该袋在领取后被撤销，凭证随之失效');
      view.voucherId = '';
    }
    view.status = 'revoked';
    view.revokeReason = e.reason;
    view.revokeAt = e.at;
    view.revokeTabId = e.tabId;
    view.lastOpId = e.opId;
  } else {
    // claim：重放时再次核对资格，保证任何窗口重放结论一致
    const verdict = eligibilityOf(view);
    if (!verdict.eligible) return;
    const voucherId = `voucher-${e.id}`;
    const voucher: ClaimVoucher = {
      voucherId,
      seq: state.vouchers.length + 1,
      bagNo: view.bagNo,
      code: view.code,
      groupId: view.groupId,
      crop: view.crop,
      variety: view.variety,
      sourceSnapshot: view.sourceNote,
      claimant: e.gardener,
      claimAt: e.at,
      claimTabId: e.tabId,
      active: true,
      inactiveReason: '',
    };
    state.vouchers.push(voucher);
    state.voucherIndex.set(voucherId, voucher);
    view.status = 'claimed';
    view.claimant = e.gardener;
    view.claimAt = e.at;
    view.claimTabId = e.tabId;
    view.voucherId = voucherId;
    view.lastOpId = e.opId;
  }
}

/** 从基线 + 全部叠加事件整体重放（撤销后的唯一事实来源） */
export function replay(baseline: SeedBaseline, events: SeedEvent[]): EngineState {
  const state = createEngineState(baseline);
  for (const e of events) applyEvent(state, e);
  state.version = events.length;
  return state;
}

export function commitEvent(state: EngineState, e: SeedEvent): void {
  applyEvent(state, e);
  state.version += 1;
}

function eligibilityOf(view: BagView): ClaimEligibility {
  if (view.status === 'revoked') return { eligible: false, reason: 'revoked' };
  if (view.status === 'claimed') return { eligible: false, reason: 'already-claimed' };
  if (!view.registerNote) return { eligible: false, reason: 'not-registered' };
  return { eligible: true, reason: null };
}

/** 领取资格预演：UI 领取按钮据此立即反映当前资格 */
export function checkEligibility(state: EngineState, bagNo: number): ClaimEligibility {
  const view = state.bags.get(bagNo);
  if (!view) return { eligible: false, reason: 'not-registered' };
  return eligibilityOf(view);
}

export function buildEvent(
  kind: SeedEvent['kind'],
  bagNo: number,
  ctx: ActorCtx,
  extra: { note?: string; reason?: string } = {},
): SeedEvent {
  const id = ctx.newId();
  const base = { id, opId: id, bagNo, at: ctx.now, tabId: ctx.tabId, gardener: ctx.gardener };
  if (kind === 'register') return { kind, ...base, note: extra.note ?? '' };
  if (kind === 'revoke') return { kind, ...base, reason: extra.reason ?? '交换日现场撤销' };
  return { kind, ...base };
}

/**
 * 领取裁决 + 落盘：资格判定与事件提交在同一同步调用内完成，
 * 返回 decideMs（引擎内裁决耗时），供 180ms 预算自检。
 * 失去资格（被撤销/已被他窗领取/未登记）时不产生事件，accepted=false。
 */
export function decideAndClaim(state: EngineState, bagNo: number, ctx: ActorCtx): ClaimResult {
  const t0 = performance.now();
  const verdict = checkEligibility(state, bagNo);
  if (!verdict.eligible) {
    return {
      accepted: false,
      reason: verdict.reason,
      voucher: null,
      event: null,
      decideMs: performance.now() - t0,
    };
  }
  const e = buildEvent('claim', bagNo, ctx);
  commitEvent(state, e);
  const voucher = state.voucherIndex.get(`voucher-${e.id}`) ?? null;
  return { accepted: true, reason: null, voucher, event: e, decideMs: performance.now() - t0 };
}

/**
 * 操作级撤销：只移除属于该 op 的事件，然后从基线整体重放。
 * 其他窗口的事件原样保留；被撤销的领取若其前置登记仍在，凭证会随重放重新生效。
 */
export function undoOp(state: EngineState, opId: string): EngineState {
  if (!state.ops.has(opId)) return state;
  const remaining = state.events.filter((e) => e.opId !== opId);
  return replay(state.baseline, remaining);
}

export function listOps(state: EngineState): OpSummary[] {
  return [...state.ops.values()].sort((a, b) => b.at - a.at || a.opId.localeCompare(b.opId));
}

// ---------- 来源组统计与待领记录 ----------

export interface GroupStats {
  groupIndex: number;
  groupId: string;
  total: number;
  /** 已登记且仍可领取（待领） */
  pending: number;
  claimed: number;
  revoked: number;
  unregistered: number;
}

export function groupStats(state: EngineState, groupIndex: number): GroupStats {
  const start = (groupIndex - 1) * BAGS_PER_GROUP;
  const stats: GroupStats = {
    groupIndex,
    groupId: state.baseline.groups[groupIndex - 1].groupId,
    total: BAGS_PER_GROUP,
    pending: 0,
    claimed: 0,
    revoked: 0,
    unregistered: 0,
  };
  for (let i = 0; i < BAGS_PER_GROUP; i++) {
    const v = state.bags.get(start + i + 1)!;
    if (v.status === 'revoked') stats.revoked += 1;
    else if (v.status === 'claimed') stats.claimed += 1;
    else if (v.registerNote) stats.pending += 1;
    else stats.unregistered += 1;
  }
  return stats;
}

/** 全量待领袋号（进入新来源组时 700ms 内可查的“待领记录”数据源） */
export function pendingBagsOfGroup(state: EngineState, groupIndex: number): BagView[] {
  const start = (groupIndex - 1) * BAGS_PER_GROUP;
  const out: BagView[] = [];
  for (let i = 0; i < BAGS_PER_GROUP; i++) {
    const v = state.bags.get(start + i + 1)!;
    if (v.status === 'available' && v.registerNote) out.push(v);
  }
  return out;
}

// ---------- 凭证独立复算（第二条事实路径） ----------

/**
 * 独立复算：不依赖 EngineState 的投影结果，仅按事件流重新折叠出凭证清单，
 * UI 实时比对两条路径的凭证序号/领取人/有效标记是否逐条一致。
 */
export function recomputeVouchers(baseline: SeedBaseline, events: SeedEvent[]): ClaimVoucher[] {
  const status = new Map<number, { status: BagView['status']; note: boolean; voucherId: string }>();
  const vouchers: ClaimVoucher[] = [];
  const index = new Map<string, ClaimVoucher>();
  for (const bag of baseline.bags) status.set(bag.bagNo, { status: 'available', note: false, voucherId: '' });

  for (const e of events) {
    const cur = status.get(e.bagNo);
    if (!cur) continue;
    if (e.kind === 'register') {
      cur.note = true;
      if (cur.status === 'revoked') cur.status = 'available';
    } else if (e.kind === 'revoke') {
      if (cur.status === 'claimed' && cur.voucherId) {
        const v = index.get(cur.voucherId);
        if (v) {
          v.active = false;
          v.inactiveReason = '该袋在领取后被撤销，凭证随之失效';
        }
        cur.voucherId = '';
      }
      cur.status = 'revoked';
    } else {
      if (cur.status !== 'available' || !cur.note) continue;
      const bag = baseline.bags[e.bagNo - 1];
      const voucherId = `voucher-${e.id}`;
      const v: ClaimVoucher = {
        voucherId,
        seq: vouchers.length + 1,
        bagNo: e.bagNo,
        code: bag.code,
        groupId: bag.groupId,
        crop: bag.crop,
        variety: bag.variety,
        sourceSnapshot: bag.sourceNote,
        claimant: e.gardener,
        claimAt: e.at,
        claimTabId: e.tabId,
        active: true,
        inactiveReason: '',
      };
      vouchers.push(v);
      index.set(voucherId, v);
      cur.status = 'claimed';
      cur.voucherId = voucherId;
    }
  }
  return vouchers;
}

export interface VoucherConsistency {
  ok: boolean;
  count: number;
  mismatch: string[];
}

/** 两条路径逐条核对凭证（序号、袋号、领取人、有效状态、失效原因） */
export function checkVoucherConsistency(state: EngineState): VoucherConsistency {
  const other = recomputeVouchers(state.baseline, state.events);
  const mismatch: string[] = [];
  if (other.length !== state.vouchers.length) {
    mismatch.push(`凭证数量 ${state.vouchers.length} vs 复算 ${other.length}`);
  }
  const n = Math.min(other.length, state.vouchers.length);
  for (let i = 0; i < n; i++) {
    const a = state.vouchers[i];
    const b = other[i];
    const fields: Array<[keyof ClaimVoucher, unknown, unknown]> = [
      ['seq', a.seq, b.seq],
      ['bagNo', a.bagNo, b.bagNo],
      ['claimant', a.claimant, b.claimant],
      ['active', a.active, b.active],
      ['voucherId', a.voucherId, b.voucherId],
      ['inactiveReason', a.inactiveReason, b.inactiveReason],
      ['sourceSnapshot', a.sourceSnapshot, b.sourceSnapshot],
    ];
    for (const [field, x, y] of fields) {
      if (x !== y) mismatch.push(`#${i + 1} 字段 ${field}: ${String(x)} vs ${String(y)}`);
    }
  }
  return { ok: mismatch.length === 0, count: state.vouchers.length, mismatch };
}

export function vouchersOfBag(state: EngineState, bagNo: number): ClaimVoucher[] {
  return state.vouchers.filter((v) => v.bagNo === bagNo);
}

export { BAG_COUNT, BAGS_PER_GROUP };
