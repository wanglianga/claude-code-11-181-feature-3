import { useMemo, useState } from 'react';
import {
  BAG_COUNT,
  ELIGIBILITY_TEXT,
  bagCode,
  groupIdOf,
  groupOfBag,
  isBagNo,
  type SeedEvent,
} from '../core/types';
import { checkEligibility, listOps } from '../core/engine';
import type { SeedStore } from '../state/SeedStore';
import { useEngineState } from '../state/useEngineState';
import { GARDENERS } from '../core/seeds';

interface Props {
  store: SeedStore;
  gardener: string;
  setGardener: (g: string) => void;
  /** 清单当前阅读袋，便于一键带入 */
  focusedBag: number;
  onLocate: (bagNo: number) => void;
  onToast: (msg: string) => void;
}

/**
 * 登记工作台：模拟“另一窗口不断登记、撤销和领取”。
 * 本窗口动作直接走本地提交；“以另一窗口身份”动作通过 injectRemote 走与
 * BroadcastChannel 完全相同的合并路径，单标签页也能复现并发；真实双标签页同样互通。
 */
export default function RegisterView({ store, gardener, setGardener, focusedBag, onLocate, onToast }: Props) {
  const state = useEngineState(store);
  const [bagInput, setBagInput] = useState<string>(String(focusedBag));
  const [note, setNote] = useState('交换日现场登记，种粒饱满、无霉变。');
  const [reason, setReason] = useState('复查发现标签与实物不符，现场撤销。');

  const bagNo = Number(bagInput);
  const valid = isBagNo(bagNo);
  const view = valid ? state.bags.get(bagNo) : undefined;
  const eligibility = useMemo(() => (valid ? checkEligibility(state, bagNo) : null), [state, valid, bagNo]);
  const ops = useMemo(() => listOps(state).slice(0, 30), [state]);

  const localRegister = () => {
    if (!valid) return onToast('袋号需在 1–2400 之间');
    const e = store.registerBag(bagNo, gardener, note.trim() || '交换日登记');
    onToast(`本窗口登记 ${bagCode(bagNo)}（操作 ${e.opId.slice(0, 10)}…）`);
  };

  const localRevoke = () => {
    if (!valid) return onToast('袋号需在 1–2400 之间');
    const e = store.revokeBag(bagNo, gardener, reason.trim() || '现场撤销');
    onToast(`本窗口撤销 ${bagCode(bagNo)}（操作 ${e.opId.slice(0, 10)}…）`);
  };

  const localClaim = () => {
    if (!valid) return onToast('袋号需在 1–2400 之间');
    const r = store.claimBag(bagNo, gardener);
    if (r.accepted) onToast(`本窗口领取成功，凭证 #${r.voucher!.seq}`);
    else onToast(`本窗口领取被拒：${ELIGIBILITY_TEXT[r.reason!]}`);
  };

  /** 以“另一窗口”身份执行同类动作（走真实跨窗口合并路径） */
  const remote = (kind: SeedEvent['kind']) => {
    if (!valid) return onToast('袋号需在 1–2400 之间');
    const e = store.buildRemoteEvent(
      kind,
      bagNo,
      kind === 'claim' ? '沈青' : gardener,
      kind === 'register' ? { note: note.trim() || '另一窗口登记' } : { reason: reason.trim() || '另一窗口撤销' },
    );
    store.injectRemote([e]);
    onToast(`另一窗口已${kind === 'register' ? '登记' : kind === 'revoke' ? '撤销' : '领取'} ${bagCode(bagNo)}`);
  };

  const undo = (opId: string, label: string) => {
    const ok = store.undoById(opId);
    onToast(ok ? `已撤销「${label}」：仅移除该操作事件，其余窗口记录保留` : '该操作不存在或已撤销');
  };

  return (
    <div className="panel">
      <div className="card">
        <h2>园友身份（测试账号，无需登录）</h2>
        <div className="form-grid">
          <div className="field">
            <label>当前园友</label>
            <select value={gardener} onChange={(e) => setGardener(e.target.value)} data-testid="gardener-select">
              {GARDENERS.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>本窗口 ID</label>
            <input value={store.tabId} readOnly data-testid="tab-id" />
          </div>
        </div>
      </div>

      <div className="card">
        <h2>登记 / 撤销 / 领取（另一窗口持续动作）</h2>
        <div className="form-grid">
          <div className="field">
            <label>袋号（1–{BAG_COUNT}）</label>
            <input
              value={bagInput}
              onChange={(e) => setBagInput(e.target.value.replace(/[^0-9]/g, ''))}
              data-testid="reg-bag"
            />
            <button onClick={() => setBagInput(String(focusedBag))} data-testid="use-focused-bag">
              带入清单阅读袋 D-{String(focusedBag).padStart(4, '0')}（{groupIdOf(groupOfBag(focusedBag))}）
            </button>
          </div>
          <div className="field">
            <label>登记说明</label>
            <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} data-testid="reg-note" />
          </div>
          <div className="field">
            <label>撤销原因</label>
            <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="reg-reason" />
          </div>
        </div>

        {view && (
          <div className="bag-snapshot" data-testid="bag-snapshot">
            <div>
              <b>{view.code}</b> · {view.groupId} · {view.crop} {view.variety} · {view.grams}g
            </div>
            <div className="snapshot-line">
              当前状态：<b data-testid="snapshot-status">{statusText(view.status)}</b> · 领取资格：
              <b data-testid="snapshot-eligible">{eligibility?.eligible ? '可领取' : ELIGIBILITY_TEXT[eligibility?.reason ?? 'not-registered']}</b>
              {view.claimant && <> · 实际领取人：<b data-testid="snapshot-claimant">{view.claimant}</b></>}
              {view.revokeReason && <> · 撤销原因：{view.revokeReason}</>}
            </div>
            <button className="link-btn" onClick={() => onLocate(bagNo)} data-testid="locate-bag">
              在清单中定位该袋 →
            </button>
          </div>
        )}

        <div className="action-grid">
          <div className="action-block local">
            <h3>本窗口（{store.tabId}）</h3>
            <div className="btn-row">
              <button className="primary" onClick={localRegister} data-testid="local-register">
                登记
              </button>
              <button className="danger" onClick={localRevoke} data-testid="local-revoke">
                撤销
              </button>
              <button className="primary" onClick={localClaim} data-testid="local-claim" disabled={!eligibility?.eligible}>
                领取
              </button>
            </div>
          </div>
          <div className="action-block remote-block">
            <h3>另一窗口（win-neighbor，模拟持续并发）</h3>
            <div className="btn-row">
              <button onClick={() => remote('register')} data-testid="remote-register">
                邻窗登记
              </button>
              <button className="danger" onClick={() => remote('revoke')} data-testid="remote-revoke">
                邻窗撤销
              </button>
              <button onClick={() => remote('claim')} data-testid="remote-claim">
                邻窗领取
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <h2>最近操作（操作级撤销，不影响其他窗口事件）</h2>
        <div data-testid="ops-list">
          {ops.length === 0 && <div className="empty-note">暂无叠加操作</div>}
          {ops.map((op) => {
            const isRemote = op.tabId !== store.tabId;
            return (
              <div className={`op-row ${isRemote ? 'remote' : ''}`} key={op.opId} data-testid={`op-${op.kind}`}>
                <div className="info">
                  <div>
                    <b>{op.label}</b>（{kindText(op.kind)}）
                  </div>
                  <div className="time">
                    {new Date(op.at).toLocaleTimeString()} · 来源 {op.tabId}
                    {isRemote ? '（另一窗口）' : '（本窗口）'} · {op.gardener}
                  </div>
                </div>
                <button className="danger" disabled={isRemote} onClick={() => undo(op.opId, op.label)} data-testid={`undo-${op.opId}`}>
                  {isRemote ? '远端操作' : '撤销'}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function statusText(s: string): string {
  return s === 'available' ? '待领' : s === 'claimed' ? '已领取' : '已撤销';
}

function kindText(k: SeedEvent['kind']): string {
  return k === 'register' ? '登记' : k === 'revoke' ? '撤销' : '领取';
}
