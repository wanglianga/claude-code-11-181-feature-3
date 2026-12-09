import { describe, expect, it } from 'vitest';
import {
  BAG_COUNT,
  BAGS_PER_GROUP,
  GROUP_COUNT,
  bagCode,
  groupOfBag,
  type ClaimVoucher,
  type SeedEvent,
} from '../src/core/types';
import { generateSeedBaseline } from '../src/core/seeds';
import {
  checkEligibility,
  checkVoucherConsistency,
  createEngineState,
  decideAndClaim,
  groupStats,
  pendingBagsOfGroup,
  replay,
  undoOp,
  type ActorCtx,
  type EngineState,
} from '../src/core/engine';

function actor(tabId = 'win-A', gardener = '林畦', t = 1_700_000_000_000): ActorCtx {
  let seq = 0;
  return {
    tabId,
    gardener,
    now: t,
    newId: () => `${tabId}-ev-${++seq}`,
  };
}

function fresh(): EngineState {
  return createEngineState(generateSeedBaseline());
}

function ev(
  kind: SeedEvent['kind'],
  bagNo: number,
  tabId: string,
  gardener: string,
  t: number,
  extra: { note?: string; reason?: string } = {},
): SeedEvent {
  const id = `${tabId}-${kind}-${bagNo}-${t}`;
  const base = { id, opId: id, bagNo, at: t, tabId, gardener };
  if (kind === 'register') return { kind, ...base, note: extra.note ?? '登记说明' };
  if (kind === 'revoke') return { kind, ...base, reason: extra.reason ?? '撤销原因' };
  return { kind, ...base };
}

describe('确定性种袋基线', () => {
  it('2400 个独立袋号、40 来源组各 60 袋，同种子结果完全一致', () => {
    const b1 = generateSeedBaseline();
    const b2 = generateSeedBaseline(99);
    const b3 = generateSeedBaseline(99);
    expect(b1.bags).toHaveLength(BAG_COUNT);
    expect(b1.groups).toHaveLength(GROUP_COUNT);
    expect(b2.bags).toEqual(b3.bags);
    expect(b1.bags[0].bagNo).toBe(1);
    expect(b1.bags[BAG_COUNT - 1].bagNo).toBe(BAG_COUNT);
    // 袋号唯一
    expect(new Set(b1.bags.map((b) => b.bagNo)).size).toBe(BAG_COUNT);
    // 每组恰好 60 袋且共享同一来源说明字符串
    for (let g = 1; g <= GROUP_COUNT; g++) {
      const members = b1.bags.filter((b) => b.groupIndex === g);
      expect(members).toHaveLength(BAGS_PER_GROUP);
      expect(new Set(members.map((m) => m.sourceNote)).size).toBe(1);
    }
    // 相邻来源组长短交替
    expect(b1.groups[0].noteSize).toBe('short');
    expect(b1.groups[1].noteSize).toBe('long');
    expect(b1.groups[1].sourceNote.length).toBeGreaterThan(b1.groups[0].sourceNote.length);
  });

  it('袋号码与来源组映射正确', () => {
    expect(bagCode(1)).toBe('D-0001');
    expect(bagCode(2400)).toBe('D-2400');
    expect(groupOfBag(1)).toBe(1);
    expect(groupOfBag(60)).toBe(1);
    expect(groupOfBag(61)).toBe(2);
    expect(groupOfBag(2400)).toBe(40);
  });
});

describe('领取资格与即时裁决', () => {
  it('未登记不可领取；登记后可领取；领取后不可重复领取', () => {
    const s = fresh();
    expect(checkEligibility(s, 10).eligible).toBe(false);
    expect(checkEligibility(s, 10)).toMatchObject({ eligible: false, reason: 'not-registered' });

    const a = actor();
    s.events.push(ev('register', 10, a.tabId, a.gardener, 1));
    const st1 = replay(s.baseline, s.events);
    Object.assign(s, st1);
    expect(checkEligibility(s, 10).eligible).toBe(true);

    const r = decideAndClaim(s, 10, actor('win-A', '林畦', 2));
    expect(r.accepted).toBe(true);
    expect(r.voucher?.claimant).toBe('林畦');
    expect(r.decideMs).toBeGreaterThanOrEqual(0);
    expect(checkEligibility(s, 10)).toMatchObject({ eligible: false, reason: 'already-claimed' });

    // 再次领取立即拒绝，不产生新凭证
    const r2 = decideAndClaim(s, 10, actor('win-A', '吴秧', 3));
    expect(r2.accepted).toBe(false);
    expect(r2.reason).toBe('already-claimed');
    expect(s.vouchers).toHaveLength(1);
  });

  it('撤销后 180ms 语义内立即拒绝领取；重新登记重新上架', () => {
    const s = fresh();
    const a = actor();
    let st = replay(s.baseline, [
      ev('register', 20, a.tabId, a.gardener, 1),
      ev('revoke', 20, a.tabId, a.gardener, 2, { reason: '标签不符' }),
    ]);
    Object.assign(s, st);
    expect(checkEligibility(s, 20)).toMatchObject({ eligible: false, reason: 'revoked' });
    const r = decideAndClaim(s, 20, actor('win-A', '林畦', 3));
    expect(r.accepted).toBe(false);
    expect(r.reason).toBe('revoked');

    st = replay(s.baseline, [...s.events, ev('register', 20, a.tabId, a.gardener, 4, { note: '重新登记' })]);
    Object.assign(s, st);
    expect(checkEligibility(s, 20).eligible).toBe(true);
    const r2 = decideAndClaim(s, 20, actor('win-A', '林畦', 5));
    expect(r2.accepted).toBe(true);
  });

  it('并发竞争：两窗口同领一袋，先领取者得，后到者被拒', () => {
    const s = fresh();
    const a = actor('win-A');
    let st = replay(s.baseline, [ev('register', 30, a.tabId, a.gardener, 1)]);
    Object.assign(s, st);
    // 两个 claim 事件进入事件流，重放只接受第一个
    st = replay(s.baseline, [
      ...s.events,
      ev('claim', 30, 'win-A', '林畦', 2),
      ev('claim', 30, 'win-B', '沈青', 3),
    ]);
    expect(st.bags.get(30)?.claimant).toBe('林畦');
    expect(st.vouchers).toHaveLength(1);
  });
});

describe('凭证留痕与来源快照', () => {
  it('领取后撤销会使旧凭证失效并留痕，重新领取生成新凭证', () => {
    const s = fresh();
    const a = actor();
    let st = replay(s.baseline, [
      ev('register', 40, a.tabId, a.gardener, 1),
      ev('claim', 40, 'win-A', '林畦', 2),
      ev('revoke', 40, 'win-A', '林畦', 3, { reason: '现场撤销' }),
    ]);
    expect(st.vouchers).toHaveLength(1);
    const old = st.vouchers[0];
    expect(old.active).toBe(false);
    expect(old.inactiveReason).toContain('撤销');
    expect(old.sourceSnapshot).toBe(st.baseline.bags[39].sourceNote);

    st = replay(st.baseline, [...st.events, ev('register', 40, a.tabId, a.gardener, 4), ev('claim', 40, 'win-B', '沈青', 5)]);
    expect(st.vouchers).toHaveLength(2);
    expect(st.vouchers[0].active).toBe(false);
    expect(st.vouchers[1].active).toBe(true);
    expect(st.vouchers[1].claimant).toBe('沈青');
    expect(st.bags.get(40)?.claimant).toBe('沈青');
  });

  it('两条独立复算路径的凭证逐条一致', () => {
    const s = fresh();
    const events: SeedEvent[] = [];
    let t = 1;
    for (const bagNo of [5, 6, 7, 8]) {
      events.push(ev('register', bagNo, 'win-A', '林畦', t++));
    }
    events.push(ev('claim', 5, 'win-A', '林畦', t++));
    events.push(ev('claim', 6, 'win-B', '沈青', t++));
    events.push(ev('revoke', 6, 'win-A', '林畦', t++, { reason: '抽检不合格' }));
    events.push(ev('register', 9, 'win-A', '林畦', t++));
    events.push(ev('revoke', 9, 'win-A', '林畦', t++));
    const st = replay(s.baseline, events);
    const c = checkVoucherConsistency(st);
    expect(c.ok).toBe(true);
    expect(c.count).toBe(2);
  });
});

describe('操作级撤销边界', () => {
  it('撤销领取后袋回到待领、凭证失效；撤销登记不影响他窗事件', () => {
    const s = fresh();
    const events = [
      ev('register', 50, 'win-A', '林畦', 1),
      ev('claim', 50, 'win-A', '林畦', 2),
      ev('register', 51, 'win-B', '沈青', 3),
    ];
    let st = replay(s.baseline, events);
    const claimOp = st.events.find((e) => e.kind === 'claim')!.opId;
    st = undoOp(st, claimOp);
    expect(st.bags.get(50)?.status).toBe('available');
    expect(st.vouchers.every((v) => !v.active || v.bagNo !== 50)).toBe(true);
    // 他窗登记原样保留
    expect(st.bags.get(51)?.registerNote).toBe('登记说明');
    expect(st.events.map((e) => e.id)).toContain(events[2].id);
  });

  it('撤销不存在的 op 返回同一状态引用', () => {
    const s = fresh();
    expect(undoOp(s, 'nope')).toBe(s);
  });
});

describe('来源组待领统计', () => {
  it('组内待领/已领/撤销/未登记四类计数自洽且总和为 60', () => {
    const s = fresh();
    const g = 3;
    const start = (g - 1) * BAGS_PER_GROUP;
    const events: SeedEvent[] = [
      ev('register', start + 1, 'win-A', '林畦', 1),
      ev('register', start + 2, 'win-A', '林畦', 2),
      ev('register', start + 3, 'win-A', '林畦', 3),
      ev('claim', start + 1, 'win-A', '林畦', 4),
      ev('revoke', start + 2, 'win-A', '林畦', 5),
    ];
    const st = replay(s.baseline, events);
    const stats = groupStats(st, g);
    expect(stats.pending).toBe(1); // 仅 start+3 登记待领
    expect(stats.claimed).toBe(1);
    expect(stats.revoked).toBe(1);
    expect(stats.pending + stats.claimed + stats.revoked + stats.unregistered).toBe(BAGS_PER_GROUP);
    expect(pendingBagsOfGroup(st, g).map((b) => b.bagNo)).toEqual([start + 3]);
  });

  it('凭证快照类型字段完整', () => {
    const s = fresh();
    const st = replay(s.baseline, [
      ev('register', 70, 'win-A', '林畦', 1),
      ev('claim', 70, 'win-A', '林畦', 2),
    ]);
    const v: ClaimVoucher = st.vouchers[0];
    expect(v.seq).toBe(1);
    expect(v.code).toBe(bagCode(70));
    expect(v.sourceSnapshot.length).toBeGreaterThan(0);
    expect(v.active).toBe(true);
  });
});
