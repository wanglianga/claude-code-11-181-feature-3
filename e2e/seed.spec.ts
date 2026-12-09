import { expect, test, chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { findChromeRootPid, MemorySampler, sampleBrowserTreeRss } from './memory';

const sampleTree = sampleBrowserTreeRss;

let browser: Browser;
let sampler: MemorySampler;
let baselineRss = 0;
let mainRootPid = 0;
let currentName = 'unknown';
const contexts: BrowserContext[] = [];

test.beforeEach(async ({}, testInfo) => {
  currentName = testInfo.title;
});

test.beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  mainRootPid = findChromeRootPid();
  sampler = new MemorySampler(mainRootPid, 200);
  sampler.start();
  const blank = await browser.newPage();
  await blank.goto('about:blank');
  await new Promise((r) => setTimeout(r, 600));
  await blank.close();
  await new Promise((r) => setTimeout(r, 300));
  baselineRss = sampler.baseline();
});

test.afterEach(async () => {
  sampler.checkpoint(baselineRss, currentName);
  while (contexts.length) {
    const ctx = contexts.pop()!;
    await ctx.close().catch(() => {});
  }
});

test.afterAll(async () => {
  const peak = sampler.peakIncrementMiB(baselineRss);
  console.log(`\n[内存] 浏览器进程树峰值增量: ${peak.toFixed(1)} MiB（预算 ≤ 200 MiB）`);
  sampler.stop();
  await browser.close();
});

async function newThrottledPage(): Promise<Page> {
  return newThrottledPageAt(1024, 768);
}

async function newThrottledPageAt(width: number, height: number): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height } });
  contexts.push(context);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.goto('/');
  await expect(page.getByTestId('event-counter')).toBeVisible();
  return page;
}

async function metrics(page: Page) {
  return page.evaluate(() => window.__seedMetrics!);
}

/** 虚拟化清单：先滚容器使目标行进渲染窗口，再等行挂载（未展开时行高固定 64px） */
async function scrollToBag(page: Page, bagNo: number) {
  await page.evaluate((n) => {
    const el = document.querySelector('[data-testid="seed-scroll"]') as HTMLElement;
    el.scrollTop = (n - 1) * 64 - 40;
    el.dispatchEvent(new Event('scroll'));
  }, bagNo);
  await page.waitForSelector(`[data-testid="row-${bagNo}"]`, { timeout: 5000 });
}

test.describe.serial('种袋交换台端到端（1024×768 · 4×CPU 节流）', () => {
  test('基线规模：2400 袋仅虚拟化渲染少量 DOM 行', async () => {
    const page = await newThrottledPage();
    const rowCount = await page.locator('.seed-row').count();
    expect(rowCount).toBeGreaterThan(0);
    expect(rowCount).toBeLessThan(60);
    const scale = await page.evaluate(() => {
      const st = window.__seedStore!.getState();
      return { bags: st.bags.size, groups: st.baseline.groups.length, events: st.events.length };
    });
    expect(scale.bags).toBe(2400);
    expect(scale.groups).toBe(40);
    expect(scale.events).toBe(0);
    console.log(`[虚拟化] 初始 DOM 行数 ${rowCount}（总量 2400），引擎持有 ${scale.bags} 袋 / ${scale.groups} 来源组`);
    await page.close();
  });

  test('长短来源展开：阅读袋保持原袋，锚点行位移 ≤ 8px，资格按钮即时反映', async () => {
    const page = await newThrottledPage();
    await page.getByTestId('scenario-concurrent').click();
    // 两条长短不同的来源说明同时展开：D-0060 短档（S01）、D-0061 长档（S02）
    await expect(page.getByTestId('note-60')).toBeVisible();
    await expect(page.getByTestId('note-61')).toBeVisible();
    const lens = await page.evaluate(() => {
      const t1 = document.querySelector('[data-testid="note-60"] .note-body')!.textContent!.length;
      const t2 = document.querySelector('[data-testid="note-61"] .note-body')!.textContent!.length;
      return { t1, t2 };
    });
    expect(lens.t2).toBeGreaterThan(lens.t1);
    console.log(`[来源] 短档 ${lens.t1} 字 vs 长档 ${lens.t2} 字`);

    // 阅读对象保持原袋 D-0061
    await expect(page.locator('[data-testid="row-61"][data-focused="true"]')).toHaveCount(1);

    // 正在看的袋被撤销 → 领取按钮立即禁用；同批 D-0062 已被沈青领取；上方 D-0060 已登记
    await expect(page.getByTestId('claim-61')).toHaveAttribute('data-eligible', '0');
    await expect(page.locator('[data-testid="row-61"] .col-status')).toContainText('已撤销');
    await expect(page.locator('[data-testid="row-62"] .col-status')).toContainText('沈青');
    await expect(page.getByTestId('claim-62')).toHaveAttribute('data-eligible', '0');
    await expect(page.getByTestId('claim-60')).toHaveAttribute('data-eligible', '1');

    // 再展开 D-0063（同组长档），测量锚点行视口位移（预算 8px）
    await scrollToBag(page, 63);
    const before = await page.locator('[data-testid="row-63"]').boundingBox();
    const shiftsBefore = (await metrics(page)).rowShifts.length;
    await page.getByTestId('expand-63').click();
    await page.waitForFunction(
      (n) => (window.__seedMetrics?.rowShifts.length ?? 0) > n,
      shiftsBefore,
      { timeout: 3000 },
    );
    await page.waitForTimeout(80);
    const after = await page.locator('[data-testid="row-63"]').boundingBox();
    expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0))).toBeLessThanOrEqual(8);
    const m = await metrics(page);
    const maxShift = Math.max(...m.rowShifts);
    console.log(`[位移] 锚点行实测位移 ${Math.abs((after?.y ?? 0) - (before?.y ?? 0)).toFixed(1)}px，历史最大残差 ${maxShift.toFixed(1)}px（预算 8px）`);
    expect(maxShift).toBeLessThanOrEqual(8);
    // 焦点仍在原阅读袋
    await expect(page.locator('[data-testid="row-61"][data-focused="true"]')).toHaveCount(1);
    await page.close();
  });

  test('失去资格后 180ms 内领取被拒；合格领取即时出凭证', async () => {
    const page = await newThrottledPage();
    // 登记后撤销一袋，制造“失去资格”
    await page.evaluate(() => {
      const store = window.__seedStore!;
      store.injectRemote([
        store.buildRemoteEvent('register', 100, '沈青', { note: '先登记' }),
        store.buildRemoteEvent('revoke', 100, '沈青', { reason: '失去资格' }),
      ]);
    });
    await scrollToBag(page, 100);
    await expect(page.getByTestId('claim-100')).toHaveAttribute('data-eligible', '0');
    // 按钮已禁用即资格即时反映；用键盘 Enter 在阅读袋上触发同一领取裁决路径
    await page.evaluate(() => {
      (document.querySelector('[data-testid="seed-scroll"]') as HTMLElement).focus();
    });
    await page.locator('[data-testid="row-100"]').click();
    const wallT0 = Date.now();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('toast')).toContainText('领取被拒', { timeout: 1000 });
    const wallMs = Date.now() - wallT0;
    const m1 = await metrics(page);
    console.log(`[拒绝] 墙钟 ${wallMs}ms · 应用内裁决最大 ${Math.max(...m1.rejectLatencies).toFixed(1)}ms（预算 180ms）`);
    expect(Math.max(...m1.rejectLatencies)).toBeLessThanOrEqual(180);
    expect(wallMs).toBeLessThanOrEqual(180);

    // 合格袋：登记 → 领取 → 按钮立即转为不可再领，凭证计数 +1
    await page.evaluate(() => {
      const store = window.__seedStore!;
      store.injectRemote([store.buildRemoteEvent('register', 101, '沈青', { note: '合格待领' })]);
    });
    await scrollToBag(page, 101);
    await expect(page.getByTestId('claim-101')).toHaveAttribute('data-eligible', '1');
    await page.getByTestId('claim-101').click();
    await expect(page.getByTestId('toast')).toContainText('领取成功');
    await expect(page.getByTestId('claim-101')).toHaveAttribute('data-eligible', '0');
    await expect(page.locator('[data-testid="row-101"] .col-status')).toContainText('林畦');
    await expect(page.getByTestId('event-counter')).toContainText('凭证 1');
    await page.close();
  });

  test('键盘：同组下一袋焦点跟随，跨组边界不丢焦点', async () => {
    const page = await newThrottledPage();
    await page.locator('[data-testid="seed-scroll"]').click();
    const focused = async () => {
      const loc = page.locator('.seed-row[data-focused="true"]').first();
      await loc.waitFor({ state: 'attached', timeout: 5000 });
      return Number(await loc.getAttribute('data-bag'));
    };
    // Home 复位到首袋
    await page.keyboard.press('Home');
    expect(await focused()).toBe(1);
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
    expect(await focused()).toBe(6);
    // 直接跨到组边界：袋 60 → 61（S01 → S02）
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="seed-scroll"]') as HTMLElement;
      el.focus();
    });
    await page.keyboard.press('Home');
    for (let i = 0; i < 59; i++) await page.keyboard.press('ArrowDown');
    expect(await focused()).toBe(60);
    await page.keyboard.press('ArrowDown');
    expect(await focused()).toBe(61);
    const km = await metrics(page);
    const sorted = [...km.keyLatencies].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
    console.log(`[键盘] 样本 ${km.keyLatencies.length} · p95=${p95.toFixed(1)}ms`);
    expect(p95).toBeLessThanOrEqual(100);
    await page.close();
  });

  test('n 跳未浏览来源组 700ms 内待领可查，b 返回原组', async () => {
    const page = await newThrottledPage();
    await page.getByTestId('scenario-batch').click();
    await page.locator('[data-testid="seed-scroll"]').click();
    // Home 复位到袋 1（S01），n 应跳到第一个未浏览且有待领登记的组（S02）
    await page.keyboard.press('Home');
    await page.keyboard.press('n');
    const m = await metrics(page);
    const last = m.groupReady[m.groupReady.length - 1];
    expect(last).toBeDefined();
    expect(last.groupIndex).toBe(2);
    expect(last.ms).toBeLessThanOrEqual(700);
    console.log(`[组就绪] 进入 S${String(last.groupIndex).padStart(2, '0')} 耗时 ${last.ms.toFixed(1)}ms，待领 ${last.pending} 袋（预算 700ms）`);

    const focusedNow = async () => {
      const loc = page.locator('.seed-row[data-focused="true"]').first();
      await loc.waitFor({ state: 'attached', timeout: 5000 });
      return Number(await loc.getAttribute('data-bag'));
    };
    expect(await focusedNow()).toBe(61);
    // 待领记录可查：直接从引擎读取该组待领袋（与 metrics 记录、凭证页组表同源）
    const enginePending = await page.evaluate((g) => {
      const st = window.__seedStore!.getState();
      const start = (g - 1) * 60;
      let n = 0;
      for (let i = 0; i < 60; i++) {
        const v = st.bags.get(start + i + 1)!;
        if (v.status === 'available' && v.registerNote) n += 1;
      }
      return n;
    }, 2);
    expect(enginePending).toBe(last.pending);
    expect(last.pending).toBeGreaterThan(0);

    await page.keyboard.press('b');
    const back = await focusedNow();
    expect(back).toBe(1);
    await page.close();
  });

  test('凭证复查：旧凭证留痕、来源快照一致、实际领取人可核，双路复算一致', async () => {
    const page = await newThrottledPage();
    await page.evaluate(() => {
      const store = window.__seedStore!;
      store.injectRemote([
        store.buildRemoteEvent('register', 222, '沈青', { note: '复查样袋登记' }),
      ]);
    });
    await page.getByTestId('tab-register').click();
    await page.getByTestId('reg-bag').fill('222');
    await page.getByTestId('local-claim').click();
    await expect(page.getByTestId('toast')).toContainText('凭证');

    await page.getByTestId('tab-vouchers').click();
    await expect(page.getByTestId('voucher-check')).toContainText('✓');
    await page.getByTestId('voucher-bag').fill('222');
    await expect(page.getByTestId('verify-claimant')).toContainText('林畦');
    await expect(page.locator('[data-testid^="vc-source-match-"]')).toHaveAttribute('data-match', '1');

    // 撤销该袋 → 旧凭证失效留痕，领取人仍可核
    await page.evaluate(() => {
      const store = window.__seedStore!;
      store.injectRemote([store.buildRemoteEvent('revoke', 222, '沈青', { reason: '复查撤销' })]);
    });
    await expect(page.getByTestId('verify-status')).toContainText('已撤销');
    const card = page.locator('[data-testid^="voucher-card-"]').first();
    await expect(card).toContainText('已失效');
    await expect(card).toContainText('被撤销');
    // 袋级具体撤销原因在复查页保留可核
    await expect(page.getByTestId('verify-revoke-reason')).toContainText('复查撤销');
    await expect(page.getByTestId('voucher-check')).toContainText('✓');
    console.log('[凭证] 旧凭证失效留痕、来源快照一致、实际领取人保留可核');
    await page.close();
  });

  test('真实双标签页：邻窗登记/领取经 BroadcastChannel 即时反映', async () => {
    const cBrowser = await chromium.launch({ headless: true });
    const cRoot = findChromeRootPid(new Set([mainRootPid]));
    const cBlank = await cBrowser.newPage();
    await cBlank.goto('about:blank');
    await new Promise((r) => setTimeout(r, 400));
    const cBase = sampleTree(cRoot);
    await cBlank.close();

    const context = await cBrowser.newContext({ viewport: { width: 1024, height: 768 } });
    const page1 = await context.newPage();
    const page2 = await context.newPage();
    for (const p of [page1, page2]) {
      const cdp = await context.newCDPSession(p);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    }
    await page1.goto('/');
    await page2.goto('/');
    await expect(page1.getByTestId('event-counter')).toBeVisible();
    await expect(page2.getByTestId('event-counter')).toBeVisible();

    // 邻窗登记 D-0300
    await page2.evaluate(() => {
      const store = window.__seedStore!;
      store.registerBag(300, '沈青', '双标签页真实通道登记');
    });
    await scrollToBag(page1, 300);
    await expect(page1.locator('[data-testid="row-300"]')).toContainText('双标签页真实通道登记', { timeout: 8000 });
    await expect(page1.locator('[data-testid="row-300"].remote')).toHaveCount(1);
    await expect(page1.getByTestId('claim-300')).toHaveAttribute('data-eligible', '1');

    // 邻窗领取 → 本页按钮立即禁用并显示领取人
    await page2.evaluate(() => window.__seedStore!.claimBag(300, '沈青'));
    await expect(page1.getByTestId('claim-300')).toHaveAttribute('data-eligible', '0', { timeout: 8000 });
    await expect(page1.locator('[data-testid="row-300"] .col-status')).toContainText('沈青');
    console.log('[并发] BroadcastChannel 登记/领取在另一标签页即时可见');

    const dualInc = (sampleTree(cRoot) - cBase) / (1024 * 1024);
    console.log(`[内存-并发] 独立实例双标签页相对空浏览器增量: ${dualInc.toFixed(1)} MiB`);
    await cBrowser.close();
  });

  test('手机视口（390×844）：窄屏横向可滚，键盘继续到下一袋与跨组跳转焦点不丢', async () => {
    const page = await newThrottledPageAt(390, 844);
    // 清单内容宽度 980，超出窄屏 → 容器横向可滚动而非压扁列
    const overflow = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="seed-scroll"]') as HTMLElement;
      return { scrollW: el.scrollWidth, clientW: el.clientWidth, canScrollX: el.scrollWidth > el.clientWidth };
    });
    expect(overflow.canScrollX).toBe(true);
    console.log(`[手机] 内容宽 ${overflow.scrollW} > 视口宽 ${overflow.clientW}，横向滚动`);

    await page.locator('[data-testid="seed-scroll"]').click();
    const focused = async () => {
      const loc = page.locator('.seed-row[data-focused="true"]').first();
      await loc.waitFor({ state: 'attached', timeout: 5000 });
      return Number(await loc.getAttribute('data-bag'));
    };
    await page.keyboard.press('Home');
    expect(await focused()).toBe(1);
    await page.keyboard.press('ArrowDown');
    expect(await focused()).toBe(2);
    // n 跳到首个未浏览来源组（S02 首袋 61），窄屏同样可用
    await page.keyboard.press('n');
    expect(await focused()).toBe(61);
    // b 返回到跳组前的阅读袋（袋 2）
    await page.keyboard.press('b');
    expect(await focused()).toBe(2);
    console.log('[手机] 键盘同组下一袋 / 跳未浏览组 / 返回 在窄屏下焦点均保持');
    await page.close();
  });
});
