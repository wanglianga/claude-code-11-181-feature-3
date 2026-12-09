import { generateSeedBaseline } from '../core/seeds';
import {
  buildEvent,
  commitEvent,
  createEngineState,
  decideAndClaim,
  replay,
  undoOp,
  type ActorCtx,
  type EngineState,
} from '../core/engine';
import type { ClaimResult, SeedEvent } from '../core/types';
import { clearEvents, loadEvents, saveEvents } from '../core/idb';

type SyncMessage =
  | { type: 'events'; from: string; events: SeedEvent[] }
  | { type: 'snapshot'; from: string; events: SeedEvent[] };

const CHANNEL = 'seed-exchange-sync-v1';
const LS_FALLBACK = 'seed-exchange-sync-msg-v1';

function makeTabId(): string {
  try {
    const existing = sessionStorage.getItem('seed-tab-id');
    if (existing) return existing;
    const id = `win-${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem('seed-tab-id', id);
    return id;
  } catch {
    return `win-${Math.random().toString(36).slice(2, 10)}`;
  }
}

export class SeedStore {
  readonly tabId = makeTabId();
  private state: EngineState;
  private listeners = new Set<() => void>();
  private channel: BroadcastChannel | null = null;
  private seq = 0;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private hydrated = false;

  constructor() {
    const baseline = generateSeedBaseline();
    this.state = createEngineState(baseline);
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(CHANNEL);
      this.channel.onmessage = (ev: MessageEvent<SyncMessage>) => this.onRemote(ev.data);
    } else {
      window.addEventListener('storage', (ev) => {
        if (ev.key === LS_FALLBACK && ev.newValue) {
          try {
            this.onRemote(JSON.parse(ev.newValue) as SyncMessage);
          } catch {
            /* 忽略无法解析的消息 */
          }
        }
      });
    }
  }

  async hydrate(): Promise<void> {
    if (this.hydrated) return;
    const events = await loadEvents();
    this.state = replay(this.state.baseline, events);
    this.hydrated = true;
    this.emit();
  }

  getState = (): EngineState => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  actor(gardener: string): ActorCtx {
    return {
      tabId: this.tabId,
      gardener,
      now: Date.now(),
      newId: () => `${this.tabId}-${++this.seq}-${Date.now().toString(36)}`,
    };
  }

  /** useSyncExternalStore 依赖快照引用变化：原地 mutation 后给出新的顶层引用 */
  private bump(): void {
    this.state = { ...this.state };
  }

  /** 本地提交一批事件，落盘并广播到其他窗口 */
  applyLocal(events: SeedEvent[]): void {
    if (events.length === 0) return;
    for (const e of events) commitEvent(this.state, e);
    this.bump();
    this.persist();
    this.post({ type: 'events', from: this.tabId, events });
    this.emit();
  }

  /** 登记一袋（重新登记会把已撤销袋重新上架） */
  registerBag(bagNo: number, gardener: string, note: string): SeedEvent {
    const e = buildEvent('register', bagNo, this.actor(gardener), { note });
    this.applyLocal([e]);
    return e;
  }

  /** 撤销一袋 */
  revokeBag(bagNo: number, gardener: string, reason: string): SeedEvent {
    const e = buildEvent('revoke', bagNo, this.actor(gardener), { reason });
    this.applyLocal([e]);
    return e;
  }

  /**
   * 领取一袋：引擎内同步裁决。失去资格立即拒绝（accepted=false），
   * 调用方据此在 180ms 预算内给出拒绝反馈；成功则广播并返回凭证。
   */
  claimBag(bagNo: number, gardener: string): ClaimResult {
    const result = decideAndClaim(this.state, bagNo, this.actor(gardener));
    if (result.accepted && result.event) {
      this.bump();
      this.persist();
      this.post({ type: 'events', from: this.tabId, events: [result.event] });
      this.emit();
    }
    return result;
  }

  /** 操作级撤销：过滤本 op 事件后整体重放，广播快照让其他窗口对齐 */
  undoById(opId: string): boolean {
    const next = undoOp(this.state, opId);
    if (next === this.state) return false;
    this.state = next;
    this.persist();
    this.post({ type: 'snapshot', from: this.tabId, events: this.state.events });
    this.emit();
    return true;
  }

  /** 测试/演示：以“另一窗口”身份注入事件，走与真实广播完全相同的合并路径 */
  injectRemote(events: SeedEvent[]): void {
    const from = events[0]?.tabId ?? 'win-neighbor';
    this.onRemote({ type: 'events', from, events });
  }

  /** 构造一条来源为“另一窗口”的事件（不直接落盘，由 injectRemote 走统一合并路径） */
  buildRemoteEvent(
    kind: SeedEvent['kind'],
    bagNo: number,
    gardener: string,
    extra: { note?: string; reason?: string } = {},
  ): SeedEvent {
    const ctx: ActorCtx = {
      tabId: 'win-neighbor',
      gardener,
      now: Date.now(),
      newId: () => `win-neighbor-${++this.seq}-${Date.now().toString(36)}`,
    };
    return buildEvent(kind, bagNo, ctx, extra);
  }

  async resetAll(): Promise<void> {
    this.state = createEngineState(this.state.baseline);
    await clearEvents();
    this.post({ type: 'snapshot', from: this.tabId, events: [] });
    this.emit();
  }

  private onRemote(msg: SyncMessage): void {
    if (!msg || msg.from === this.tabId) return;
    const known = new Set(this.state.events.map((e) => e.id));
    if (msg.type === 'events') {
      const fresh = msg.events.filter((e) => !known.has(e.id));
      if (fresh.length === 0) return;
      // 整体重放，保证多窗口事件顺序最终一致
      const merged = [...this.state.events, ...fresh].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
      this.state = replay(this.state.baseline, merged);
    } else {
      const incomingIds = new Set(msg.events.map((e) => e.id));
      const mine = this.state.events.filter((e) => !incomingIds.has(e.id) && e.tabId === this.tabId);
      const merged = [...msg.events, ...mine].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
      this.state = replay(this.state.baseline, merged);
    }
    this.persist();
    this.emit();
  }

  private post(msg: SyncMessage): void {
    if (this.channel) {
      this.channel.postMessage(msg);
    } else {
      try {
        localStorage.setItem(LS_FALLBACK, JSON.stringify({ ...msg, _nonce: Math.random() }));
      } catch {
        /* 配额不足时放弃兜底通道，主通道仍可用 */
      }
    }
  }

  private persist(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    const snapshot = this.state.events;
    this.saveTimer = setTimeout(() => {
      void saveEvents(snapshot);
    }, 120);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}
