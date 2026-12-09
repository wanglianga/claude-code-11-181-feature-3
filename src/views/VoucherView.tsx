import { useMemo, useState } from 'react';
import { BAG_COUNT, groupIdOf, isBagNo, type ClaimVoucher } from '../core/types';
import {
  checkVoucherConsistency,
  groupStats,
  vouchersOfBag,
} from '../core/engine';
import type { SeedStore } from '../state/SeedStore';
import { useEngineState } from '../state/useEngineState';
import { GROUP_COUNT } from '../core/types';

interface Props {
  store: SeedStore;
  onLocate: (bagNo: number) => void;
}

export default function VoucherView({ store, onLocate }: Props) {
  const state = useEngineState(store);
  const [bagInput, setBagInput] = useState('1');
  const bagNo = Number(bagInput);
  const valid = isBagNo(bagNo);

  const consistency = useMemo(() => checkVoucherConsistency(state), [state]);
  const stats = useMemo(() => Array.from({ length: GROUP_COUNT }, (_, i) => groupStats(state, i + 1)), [state]);
  const totals = useMemo(
    () =>
      stats.reduce(
        (acc, s) => ({
          pending: acc.pending + s.pending,
          claimed: acc.claimed + s.claimed,
          revoked: acc.revoked + s.revoked,
          unregistered: acc.unregistered + s.unregistered,
        }),
        { pending: 0, claimed: 0, revoked: 0, unregistered: 0 },
      ),
    [stats],
  );

  const bagVouchers = useMemo(() => (valid ? vouchersOfBag(state, bagNo) : []), [state, valid, bagNo]);
  const view = valid ? state.bags.get(bagNo) : undefined;

  const recent = state.vouchers.slice(-40).reverse();

  return (
    <div className="panel">
      <div className="card">
        <h2>领取凭证双路复算（事件投影 vs 独立折叠）</h2>
        <p className={consistency.ok ? 'check-ok' : 'check-bad'} data-testid="voucher-check">
          {consistency.ok
            ? `✓ 两条路径逐条一致：共 ${consistency.count} 张凭证（含已失效）`
            : `✗ 复算不一致：${consistency.mismatch.slice(0, 3).join('；')}`}
        </p>
        <div className="stat-row" data-testid="global-stats">
          <span>待领 <b>{totals.pending}</b></span>
          <span>已领取 <b>{totals.claimed}</b></span>
          <span>已撤销 <b>{totals.revoked}</b></span>
          <span>未登记 <b>{totals.unregistered}</b></span>
          <span>合计 <b>{BAG_COUNT}</b></span>
        </div>
      </div>

      <div className="card">
        <h2>单袋复查：旧凭证 · 当前来源 · 实际领取人</h2>
        <div className="field" style={{ maxWidth: 240 }}>
          <label>输入袋号核对（1–{BAG_COUNT}）</label>
          <input value={bagInput} onChange={(e) => setBagInput(e.target.value.replace(/[^0-9]/g, ''))} data-testid="voucher-bag" />
        </div>
        {view && (
          <div className="verify-box" data-testid="verify-box">
            <div className="verify-head">
              <b>{view.code}</b> · {view.groupId} · {view.crop} {view.variety}
              <button onClick={() => onLocate(bagNo)} data-testid="voucher-locate">
                在清单中定位
              </button>
            </div>
            <div className="verify-line">
              当前状态：<b data-testid="verify-status">{statusText(view.status)}</b> · 实际领取人：
              <b data-testid="verify-claimant">{view.claimant || '—'}</b> · 登记来源窗口：{view.registerTabId || '—'}
              {view.revokeReason && (
                <>
                  {' '}· 撤销原因：<b data-testid="verify-revoke-reason">{view.revokeReason}</b>
                </>
              )}
            </div>
            <div className="verify-source" data-testid="verify-source">
              <div className="source-title">当前来源说明（{view.noteSize === 'long' ? '长档' : '短档'}）：</div>
              {view.sourceNote}
            </div>
            {bagVouchers.length === 0 && <div className="empty-note">该袋暂无领取凭证</div>}
            {bagVouchers.map((v) => (
              <VoucherCard key={v.voucherId} v={v} currentSource={view.sourceNote} />
            ))}
          </div>
        )}
      </div>

      <div className="card">
        <h2>来源组待领记录（进入新组 700ms 内可查）</h2>
        <div className="group-table-wrap">
          <table className="group-table" data-testid="group-table">
            <thead>
              <tr>
                <th>来源组</th>
                <th>待领</th>
                <th>已领取</th>
                <th>已撤销</th>
                <th>未登记</th>
                <th>定位</th>
              </tr>
            </thead>
            <tbody>
              {stats.map((s) => (
                <tr key={s.groupIndex} data-testid={`group-row-${s.groupIndex}`}>
                  <td>{groupIdOf(s.groupIndex)}</td>
                  <td data-testid={`group-pending-${s.groupIndex}`}>{s.pending}</td>
                  <td>{s.claimed}</td>
                  <td>{s.revoked}</td>
                  <td>{s.unregistered}</td>
                  <td>
                    <button onClick={() => onLocate((s.groupIndex - 1) * 60 + 1)} data-testid={`group-go-${s.groupIndex}`}>
                      进入组
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <h2>最近凭证（最新 40 张，含失效留痕）</h2>
        <div data-testid="voucher-list">
          {recent.length === 0 && <div className="empty-note">暂无领取凭证</div>}
          {recent.map((v) => (
            <div className={`voucher-row ${v.active ? '' : 'inactive'}`} key={v.voucherId} data-testid={`voucher-${v.seq}`}>
              <div className="info">
                <div>
                  <b>#{v.seq}</b> {v.code} · {v.groupId} · {v.crop} {v.variety}
                </div>
                <div className="time">
                  领取人 {v.claimant} · {new Date(v.claimAt).toLocaleTimeString()} · 窗口 {v.claimTabId}
                </div>
                {!v.active && <div className="inactive-reason">已失效：{v.inactiveReason}</div>}
              </div>
              <span className={`badge ${v.active ? 'badge-claimed' : 'badge-revoked'}`}>{v.active ? '有效' : '失效'}</span>
              <button onClick={() => onLocate(v.bagNo)}>定位袋</button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function VoucherCard({ v, currentSource }: { v: ClaimVoucher; currentSource: string }) {
  const sourceMatch = v.sourceSnapshot === currentSource;
  return (
    <div className={`voucher-card ${v.active ? 'active' : 'inactive'}`} data-testid={`voucher-card-${v.seq}`}>
      <div className="vc-head">
        凭证号 <b>#{v.seq}</b> · {v.code} · 领取人 <b>{v.claimant}</b> · {new Date(v.claimAt).toLocaleString()}
        <span className={`badge ${v.active ? 'badge-claimed' : 'badge-revoked'}`}>{v.active ? '当前有效' : '已失效'}</span>
      </div>
      <div className="vc-source" data-testid={`vc-source-match-${v.seq}`} data-match={sourceMatch ? '1' : '0'}>
        来源快照核对：{sourceMatch ? '✓ 与当前来源说明完全一致' : '✗ 与当前来源说明存在差异'}
        <blockquote>{v.sourceSnapshot}</blockquote>
      </div>
      {!v.active && <div className="inactive-reason">失效原因：{v.inactiveReason}</div>}
    </div>
  );
}

function statusText(s: string): string {
  return s === 'available' ? '待领' : s === 'claimed' ? '已领取' : '已撤销';
}
