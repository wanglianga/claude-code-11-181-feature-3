import { useEffect, useMemo, useRef, useState } from 'react';
import { StoreContext } from './state/context';
import { SeedStore } from './state/SeedStore';
import { useEngineState } from './state/useEngineState';
import SeedList, { type LocateBag } from './components/SeedList';
import RegisterView from './views/RegisterView';
import VoucherView from './views/VoucherView';
import { BAG_COUNT, GROUP_COUNT, bagCode, groupOfBag, type SeedEvent } from './core/types';

type Tab = 'list' | 'register' | 'vouchers';

declare global {
  interface Window {
    __seedStore?: SeedStore;
  }
}

export default function App() {
  const storeRef = useRef<SeedStore | null>(null);
  if (!storeRef.current) storeRef.current = new SeedStore();
  const store = storeRef.current;
  const state = useEngineState(store);

  const [hydrated, setHydrated] = useState(false);
  const [tab, setTab] = useState<Tab>('list');
  const [gardener, setGardener] = useState(() => {
    try {
      return localStorage.getItem('seed-gardener') ?? '林畦';
    } catch {
      return '林畦';
    }
  });
  const [focusedBag, setFocusedBag] = useState(2);
  const [locate, setLocate] = useState<LocateBag | null>(null);
  const [expandSignal, setExpandSignal] = useState<{ bags: number[]; nonce: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    void store.hydrate().then(() => setHydrated(true));
  }, [store]);

  useEffect(() => {
    window.__seedStore = store;
    return () => {
      delete window.__seedStore;
    };
  }, [store]);

  useEffect(() => {
    try {
      localStorage.setItem('seed-gardener', gardener);
    } catch {
      /* 忽略 */
    }
  }, [gardener]);

  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  };

  const goBag = (bagNo: number) => {
    setLocate({ bagNo, nonce: Date.now() });
    setFocusedBag(bagNo);
    setTab('list');
  };

  // ---------- 题目场景一键编排 ----------

  /** 场景①：展开两条长短来源；上方新袋登记、同批他袋被领取、正在看的袋被撤销 */
  const scenarioConcurrent = () => {
    // 选在 S01/S02 组边界：袋 60 为短档（S01）、袋 61 为长档（S02），相邻且长短不同
    const reading = 61;
    const above = 60;
    const sibling = 62;
    const events: SeedEvent[] = [
      store.buildRemoteEvent('register', above, '沈青', { note: '邻窗登记：上方新袋，批号 S01 自留种。' }),
      store.buildRemoteEvent('register', reading, '沈青', { note: '邻窗登记：管理员正在复查的袋。' }),
      store.buildRemoteEvent('register', sibling, '沈青', { note: '邻窗登记：同批号另一袋。' }),
      store.buildRemoteEvent('claim', sibling, '沈青'),
      store.buildRemoteEvent('revoke', reading, '沈青', { reason: '复查发现分装克重与标签不符，现场撤销。' }),
    ];
    store.injectRemote(events);
    setLocate({ bagNo: reading, nonce: Date.now() });
    setFocusedBag(reading);
    // 自动展开袋 60（S01 短档）与袋 61（S02 长档）：两条长短不同的来源说明
    setExpandSignal({ bags: [above, reading], nonce: Date.now() });
    setTab('list');
    showToast('场景①：邻窗已登记上方 D-0060、领取同批 D-0062、撤销你正在看的 D-0061；阅读袋保持不变');
  };

  /** 场景②：邻窗跨来源组批量登记/撤销/领取，制造待领记录与并发标记 */
  const scenarioBatch = () => {
    const events: SeedEvent[] = [];
    // 每组首袋登记（S02..S06），进入新组即可查到待领
    for (const g of [2, 3, 4, 5, 6]) {
      const first = (g - 1) * 60 + 1;
      events.push(store.buildRemoteEvent('register', first, '赵圃', { note: `邻窗批量登记：${bagCode(first)} 入库待领。` }));
    }
    // 组内再登记两袋，随后撤销其一、领取其一
    events.push(store.buildRemoteEvent('register', 4, '赵圃', { note: '邻窗登记：待领样袋。' }));
    events.push(store.buildRemoteEvent('register', 5, '赵圃', { note: '邻窗登记：稍后撤销。' }));
    events.push(store.buildRemoteEvent('register', 6, '赵圃', { note: '邻窗登记：稍后领取。' }));
    events.push(store.buildRemoteEvent('revoke', 5, '赵圃', { reason: '邻窗抽检发芽率不达标。' }));
    events.push(store.buildRemoteEvent('claim', 6, '赵圃'));
    store.injectRemote(events);
    showToast('场景②：邻窗跨 5 个来源组登记 8 袋、撤销 1 袋、领取 1 袋；可用 n 键跳到未浏览组查看待领');
  };

  const stats = useMemo(
    () => ({ events: state.events.length, ops: state.ops.size, vouchers: state.vouchers.length }),
    [state],
  );

  if (!hydrated) {
    return <div className="empty-note">正在从 IndexedDB 恢复事件、重放 2400 袋确定性基线…</div>;
  }

  return (
    <StoreContext.Provider value={store}>
      <div className="app">
        <div className="topbar">
          <h1>🌱 种袋交换台 · 来源复查与领取凭证</h1>
          <div className="tabs">
            {([
              ['list', '种袋清单'],
              ['register', '登记工作台'],
              ['vouchers', '凭证复查'],
            ] as Array<[Tab, string]>).map(([k, label]) => (
              <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)} data-testid={`tab-${k}`}>
                {label}
              </button>
            ))}
          </div>
          <div className="spacer" />
          <span className="pill">{BAG_COUNT} 独立袋号 · {GROUP_COUNT} 来源组</span>
          <span className="pill" data-testid="event-counter">
            事件 {stats.events} · 凭证 {stats.vouchers}
          </span>
        </div>

        <div className="scenario-bar">
          <b>验证场景：</b>
          <button className="primary" onClick={scenarioConcurrent} data-testid="scenario-concurrent">
            ① 长短来源展开 + 上方登记/同批领取/阅读袋撤销
          </button>
          <button onClick={scenarioBatch} data-testid="scenario-batch">
            ② 邻窗跨组批量登记/撤销/领取
          </button>
          <button
            className="danger"
            onClick={() => {
              void store.resetAll();
              showToast('叠加事件已清空，2400 袋基线保留');
            }}
            data-testid="reset-all"
          >
            复位
          </button>
          <span className="hint">
            当前园友：{gardener} · 窗口 {store.tabId} · 阅读袋 {bagCode(focusedBag)}（{state.baseline.groups[groupOfBag(focusedBag) - 1].groupId}）
          </span>
        </div>

        <div className="content">
          {tab === 'list' && (
            <SeedList
              store={store}
              state={state}
              gardener={gardener}
              locate={locate}
              focusedBag={focusedBag}
              onFocusChange={setFocusedBag}
              expandSignal={expandSignal}
              onToast={showToast}
            />
          )}
          {tab === 'register' && (
            <RegisterView
              store={store}
              gardener={gardener}
              setGardener={setGardener}
              focusedBag={focusedBag}
              onLocate={goBag}
              onToast={showToast}
            />
          )}
          {tab === 'vouchers' && <VoucherView store={store} onLocate={goBag} />}
        </div>

        {toast && (
          <div className="toast" data-testid="toast">
            {toast}
          </div>
        )}
      </div>
    </StoreContext.Provider>
  );
}
