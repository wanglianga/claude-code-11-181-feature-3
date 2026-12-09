import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  BAG_COUNT,
  BAGS_PER_GROUP,
  GROUP_COUNT,
  GROUP_READY_BUDGET_MS,
  MAX_FIRST_ROW_SHIFT_PX,
  REJECT_BUDGET_MS,
  groupOfBag,
  type ClaimEligibility,
} from '../core/types';
import { checkEligibility, pendingBagsOfGroup, type EngineState } from '../core/engine';
import type { SeedStore } from '../state/SeedStore';
import SeedRow, { ROW_H } from './SeedRow';

const OVERSCAN = 4;
/** 说明测高完成前的保守默认高度（短档一行 / 长档约六行） */
const FALLBACK_NOTE_H: Record<'short' | 'long', number> = { short: 38, long: 176 };

export interface LocateBag {
  bagNo: number;
  nonce: number;
}

interface Props {
  store: SeedStore;
  state: EngineState;
  gardener: string;
  locate: LocateBag | null;
  /** 受控阅读袋（App 持有，登记页“带入阅读袋”与顶部提示共用） */
  focusedBag: number;
  onFocusChange: (bagNo: number) => void;
  /** 场景编排的自动展开信号（nonce 变化时展开指定袋） */
  expandSignal: { bags: number[]; nonce: number } | null;
  onToast: (msg: string) => void;
}

interface Anchor {
  bagNo: number;
  /** 锚定行的内容偏移（视口顶 + scrollTop），布局后据此恢复 */
  contentOffset: number;
}

interface GroupReadySample {
  groupIndex: number;
  ms: number;
  pending: number;
}

declare global {
  interface Window {
    __seedMetrics?: {
      keyLatencies: number[];
      rejectLatencies: number[];
      groupReady: GroupReadySample[];
      rowShifts: number[];
      markKey: (t0: number) => void;
    };
  }
}

export default function SeedList({
  store,
  state,
  gardener,
  locate,
  focusedBag,
  onFocusChange,
  expandSignal,
  onToast,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  /** 每个来源组实测说明高度（组内同文同宽，测一次即可） */
  const [noteH, setNoteH] = useState<Record<number, number>>({});
  const [visitedGroups, setVisitedGroups] = useState<Set<number>>(() => new Set([1]));
  const backStack = useRef<number[]>([]);
  const rafPending = useRef<number | null>(null);
  const anchorRef = useRef<Anchor | null>(null);
  const noteMeasureRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  // 性能度量探针：供 E2E 断言 180ms 拒绝 / 700ms 组就绪 / 8px 位移
  useEffect(() => {
    window.__seedMetrics = {
      keyLatencies: [],
      rejectLatencies: [],
      groupReady: [],
      rowShifts: [],
      markKey: (t0: number) => {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            window.__seedMetrics!.keyLatencies.push(performance.now() - t0);
            if (window.__seedMetrics!.keyLatencies.length > 500) window.__seedMetrics!.keyLatencies.shift();
          }),
        );
      },
    };
  }, []);

  const groups = state.baseline.groups;
  const noteHeightOf = useCallback(
    (bagNo: number): number => noteH[groupOfBag(bagNo)] ?? FALLBACK_NOTE_H[groups[groupOfBag(bagNo) - 1].noteSize],
    [noteH, groups],
  );

  // 展开行的有序索引（二分定位用）
  const expandedIndex = useMemo(() => [...expanded].map((bagNo) => bagNo - 1).sort((a, b) => a - b), [expanded]);

  /** 第 zeroIndex 行之前所有展开说明的累计高度（二分 + 前缀求和） */
  const noteSumBefore = useCallback(
    (zeroIndex: number): number => {
      let lo = 0;
      let hi = expandedIndex.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (expandedIndex[mid] < zeroIndex) lo = mid + 1;
        else hi = mid;
      }
      let sum = 0;
      for (let i = 0; i < lo; i++) sum += noteHeightOf(expandedIndex[i] + 1);
      return sum;
    },
    [expandedIndex, noteHeightOf],
  );

  const blockTop = useCallback((zeroIndex: number) => zeroIndex * ROW_H + noteSumBefore(zeroIndex), [noteSumBefore]);
  const blockHeight = useCallback(
    (zeroIndex: number) => ROW_H + (expanded.has(zeroIndex + 1) ? noteHeightOf(zeroIndex + 1) : 0),
    [expanded, noteHeightOf],
  );

  const onScroll = useCallback(() => {
    const el = wrapRef.current;
    if (!el || rafPending.current != null) return;
    rafPending.current = requestAnimationFrame(() => {
      rafPending.current = null;
      setScrollTop(el.scrollTop);
    });
  }, []);

  const vh = wrapRef.current?.clientHeight ?? 700;
  const vw = wrapRef.current?.clientWidth ?? 1000;
  /** 手机窄屏时保留完整列内容，横向滚动而非挤压列 */
  const contentWidth = Math.max(vw, 980);

  // 二分找可视首行（blockTop 单调递增）
  const firstVisible = useMemo(() => {
    let lo = 0;
    let hi = BAG_COUNT - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (blockTop(mid) + blockHeight(mid) < scrollTop) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(0, lo - OVERSCAN);
  }, [scrollTop, blockTop, blockHeight]);

  const visibleRows = useMemo(() => {
    const out: number[] = [];
    const bottom = scrollTop + vh;
    for (let i = firstVisible; i < BAG_COUNT; i++) {
      if (blockTop(i) - OVERSCAN * ROW_H > bottom) break;
      out.push(i);
    }
    return out;
  }, [firstVisible, scrollTop, vh, blockTop]);

  const totalHeight = useMemo(
    () => BAG_COUNT * ROW_H + expandedIndex.reduce((acc, idx) => acc + noteHeightOf(idx + 1), 0),
    [expandedIndex, noteHeightOf],
  );

  /** 展开/收起前锚定当前阅读袋，布局后用 useLayoutEffect 把它搬回原视口位置 */
  const toggleExpand = useCallback((bagNo: number) => {
    const el = wrapRef.current;
    if (el) {
      const rowEl = el.querySelector<HTMLElement>(`[data-testid="row-${bagNo}"]`);
      const contentOffset = rowEl
        ? rowEl.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
        : el.scrollTop;
      anchorRef.current = { bagNo, contentOffset };
    }
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(bagNo)) next.delete(bagNo);
      else next.add(bagNo);
      return next;
    });
  }, []);

  // 说明实测高度（隐藏测高层，每组同文同宽只测一次）
  useLayoutEffect(() => {
    const changed: Record<number, number> = {};
    for (const [g, el] of noteMeasureRefs.current) {
      const h = el.getBoundingClientRect().height;
      if (h > 0 && Math.abs((noteH[g] ?? 0) - h) > 1) changed[g] = h;
    }
    if (Object.keys(changed).length) setNoteH((prev) => ({ ...prev, ...changed }));
  }, [expanded, noteH]);

  // 锚点补偿：在浏览器绘制前恢复阅读袋位置；兜底高度→实测高度会触发二次布局，
  // 因此保留锚点并在连续两帧残差收敛到 0.5px 内后才清除（首行位移预算 8px）
  const settleCount = useRef(0);
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const el = wrapRef.current;
    if (!anchor || !el) return;
    const rowEl = el.querySelector<HTMLElement>(`[data-testid="row-${anchor.bagNo}"]`);
    if (rowEl) {
      const viewTop = el.getBoundingClientRect().top;
      const nowContent = rowEl.getBoundingClientRect().top - viewTop + el.scrollTop;
      const delta = nowContent - anchor.contentOffset;
      if (Math.abs(delta) > 0.5) {
        el.scrollTop = el.scrollTop + delta;
        setScrollTop(el.scrollTop);
        settleCount.current = 0;
      } else {
        settleCount.current += 1;
      }
      const residual = Math.abs(
        rowEl.getBoundingClientRect().top - viewTop - (anchor.contentOffset - el.scrollTop),
      );
      window.__seedMetrics?.rowShifts.push(residual);
      if (settleCount.current >= 2) {
        anchorRef.current = null;
        settleCount.current = 0;
      }
    } else {
      anchorRef.current = null;
    }
  });

  const focusBag = useCallback(
    (bagNo: number, opts: { markVisited?: boolean } = {}) => {
      const clamped = Math.min(BAG_COUNT, Math.max(1, bagNo));
      onFocusChange(clamped);
      if (opts.markVisited !== false) {
        const g = groupOfBag(clamped);
        setVisitedGroups((prev) => (prev.has(g) ? prev : new Set(prev).add(g)));
      }
      // 同步把焦点行搬入视口（不依赖 rAF），连续快速按键下滚动也能逐键对齐
      const el = wrapRef.current;
      if (el) {
        const z = clamped - 1;
        const top = blockTop(z);
        const h = blockHeight(z);
        const viewH = el.clientHeight;
        if (top < el.scrollTop) el.scrollTop = top;
        else if (top + h > el.scrollTop + viewH) el.scrollTop = top + h - viewH;
        setScrollTop(el.scrollTop);
      }
    },
    [onFocusChange, blockTop, blockHeight],
  );

  // 场景编排：自动展开指定袋（两条长短不同的来源说明）
  useEffect(() => {
    if (!expandSignal) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      expandSignal.bags.forEach((b) => next.add(b));
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandSignal?.nonce]);

  // 外部定位（登记页/凭证页跳转）
  useEffect(() => {
    if (!locate) return;
    const el = wrapRef.current;
    if (el) el.scrollTop = Math.max(0, blockTop(locate.bagNo - 1) - 8);
    setScrollTop(el?.scrollTop ?? 0);
    focusBag(locate.bagNo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locate?.nonce]);

  const claim = useCallback(
    (bagNo: number) => {
      const t0 = performance.now();
      const result = store.claimBag(bagNo, gardener);
      const cost = performance.now() - t0;
      if (result.accepted) {
        onToast(`领取成功：${result.voucher!.code} → 凭证号 #${result.voucher!.seq}，领取人 ${gardener}`);
      } else {
        window.__seedMetrics?.rejectLatencies.push(cost);
        onToast(`领取被拒：${reasonText(result.reason)}（端到端 ${cost.toFixed(1)}ms，预算 ${REJECT_BUDGET_MS}ms）`);
      }
    },
    [store, gardener, onToast],
  );

  /** 跳到此前未浏览的下一个来源组，并记录 700ms 组就绪耗时 */
  const jumpNextUnvisitedGroup = useCallback(() => {
    const cur = groupOfBag(focusedBag);
    let target = -1;
    for (let g = cur + 1; g <= GROUP_COUNT; g++) {
      if (!visitedGroups.has(g)) {
        target = g;
        break;
      }
    }
    if (target === -1) {
      for (let g = 1; g < cur; g++) {
        if (!visitedGroups.has(g)) {
          target = g;
          break;
        }
      }
    }
    if (target === -1) {
      onToast('全部来源组都已浏览过');
      return;
    }
    backStack.current.push(focusedBag);
    const t0 = performance.now();
    const firstBag = (target - 1) * BAGS_PER_GROUP + 1;
    const el = wrapRef.current;
    if (el) el.scrollTop = blockTop(firstBag - 1);
    setScrollTop(el?.scrollTop ?? 0);
    focusBag(firstBag);
    // 待领记录在引擎内同步可查（60 袋折叠），进入新组立即可断言
    const pending = pendingBagsOfGroup(store.getState(), target).length;
    const ms = performance.now() - t0;
    window.__seedMetrics?.groupReady.push({ groupIndex: target, ms, pending });
    onToast(
      `进入来源组 S${String(target).padStart(2, '0')}：待领 ${pending} 袋（${ms.toFixed(1)}ms，预算 ${GROUP_READY_BUDGET_MS}ms）`,
    );
  }, [focusedBag, visitedGroups, store, blockTop, focusBag, onToast]);

  const back = useCallback(() => {
    const prev = backStack.current.pop();
    if (prev == null) {
      onToast('没有可返回的上一组');
      return;
    }
    const el = wrapRef.current;
    if (el) el.scrollTop = blockTop(prev - 1);
    setScrollTop(el?.scrollTop ?? 0);
    focusBag(prev);
    onToast(`已返回袋 D-${String(prev).padStart(4, '0')} 所在组`);
  }, [blockTop, focusBag, onToast]);

  const onKeyDown = useCallback(
    (ev: React.KeyboardEvent) => {
      const t0 = performance.now();
      let handled = true;
      switch (ev.key) {
        case 'ArrowDown':
          focusBag(focusedBag + 1);
          break;
        case 'ArrowUp':
          focusBag(focusedBag - 1);
          break;
        case 'ArrowRight':
        case 'e':
        case 'E':
          toggleExpand(focusedBag);
          break;
        case 'ArrowLeft':
          if (expanded.has(focusedBag)) toggleExpand(focusedBag);
          else handled = false;
          break;
        case 'Enter':
          claim(focusedBag);
          break;
        case 'n':
        case 'N':
          jumpNextUnvisitedGroup();
          break;
        case 'b':
        case 'B':
        case 'Escape':
          back();
          break;
        case 'Home':
          focusBag(1);
          break;
        case 'End':
          focusBag(BAG_COUNT);
          break;
        default:
          handled = false;
      }
      if (handled) {
        ev.preventDefault();
        window.__seedMetrics?.markKey(t0);
      }
    },
    [focusedBag, expanded, focusBag, toggleExpand, claim, jumpNextUnvisitedGroup, back],
  );

  // 当前展开行涉及的来源组（测高层每组一个元素）
  const expandedGroups = useMemo(() => {
    const gs = new Set<number>();
    expanded.forEach((bagNo) => gs.add(groupOfBag(bagNo)));
    return [...gs].sort((a, b) => a - b);
  }, [expanded]);

  return (
    <div className="seed-list-wrap">
      <div className="list-help" data-testid="list-help">
        键盘：<b>↓/↑</b> 同组下一袋 · <b>→/e</b> 展开来源 · <b>Enter</b> 领取 · <b>n</b> 跳到未浏览来源组 ·{' '}
        <b>b/Esc</b> 返回 · <b>Home/End</b> 首袋/末袋
        <span className="help-metrics">
          位移预算 {MAX_FIRST_ROW_SHIFT_PX}px · 拒绝预算 {REJECT_BUDGET_MS}ms · 组就绪预算 {GROUP_READY_BUDGET_MS}ms
        </span>
      </div>

      {/* 隐藏测高层：与真实行同宽，测量各来源组说明的自然高度 */}
      <div className="measure-layer" aria-hidden style={{ width: contentWidth }}>
        {expandedGroups.map((g) => {
          const meta = groups[g - 1];
          return (
            <div
              key={g}
              ref={(el) => {
                if (el) noteMeasureRefs.current.set(g, el);
                else noteMeasureRefs.current.delete(g);
              }}
              className="source-note-measure"
            >
              <span className="note-tag">{meta.noteSize === 'long' ? '长档' : '短档'}</span>
              <span className="note-body">{meta.sourceNote}</span>
            </div>
          );
        })}
      </div>

      <div
        ref={wrapRef}
        className="seed-scroll"
        tabIndex={0}
        onKeyDown={onKeyDown}
        onScroll={onScroll}
        data-testid="seed-scroll"
        role="listbox"
        aria-activedescendant={`row-${focusedBag}`}
      >
        <div className="list-header" aria-hidden>
          <span className="col col-code">袋号 / 批号</span>
          <span className="col col-crop">作物 / 品种</span>
          <span className="col col-grams">克重</span>
          <span className="col col-status">状态 / 领取人</span>
          <span className="col col-note">登记说明</span>
          <span className="col col-actions">操作</span>
        </div>
        <div className="list-canvas" style={{ height: totalHeight, width: contentWidth, position: 'relative' }}>
          {visibleRows.map((zero) => {
            const bagNo = zero + 1;
            const view = state.bags.get(bagNo)!;
            const eligibility: ClaimEligibility = checkEligibility(state, bagNo);
            const isExpanded = expanded.has(bagNo);
            const remote =
              (view.status === 'claimed' && view.claimTabId !== store.tabId) ||
              (view.status === 'revoked' && view.revokeTabId !== store.tabId) ||
              (view.status === 'available' && !!view.registerNote && view.registerTabId !== store.tabId);
            return (
              <SeedRow
                key={bagNo}
                bagNo={bagNo}
                code={view.code}
                groupId={view.groupId}
                crop={view.crop}
                variety={view.variety}
                grams={view.grams}
                status={view.status}
                claimant={view.claimant}
                registerNote={view.registerNote}
                revokeReason={view.revokeReason}
                eligibility={eligibility}
                sourceNote={view.sourceNote}
                expanded={isExpanded}
                focused={focusedBag === bagNo}
                remote={remote}
                noteSize={view.noteSize}
                blockHeight={blockHeight(zero)}
                top={blockTop(zero)}
                width={contentWidth}
                onToggleExpand={toggleExpand}
                onClaim={claim}
                onFocusRow={focusBag}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

function reasonText(reason: ClaimEligibility['reason']): string {
  switch (reason) {
    case 'revoked':
      return '该袋已被撤销';
    case 'already-claimed':
      return '该袋已被领取';
    case 'not-registered':
      return '该袋尚未登记';
    default:
      return '资格不满足';
  }
}
