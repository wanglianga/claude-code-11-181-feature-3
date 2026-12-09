// 核心领域类型：种袋交换日 —— 2400 个独立袋号、来源组、登记/撤销/领取事件与领取凭证

/** 种袋生命周期状态（由事件投影得到，基线袋初始为 available） */
export type BagStatus = 'available' | 'claimed' | 'revoked';

/** 叠加层事件：全部可序列化、可跨窗口广播、可从基线整体重放 */
export type SeedEvent =
  | {
      kind: 'register';
      id: string;
      opId: string;
      bagNo: number;
      at: number;
      tabId: string;
      gardener: string;
      note: string;
    }
  | {
      kind: 'revoke';
      id: string;
      opId: string;
      bagNo: number;
      at: number;
      tabId: string;
      gardener: string;
      reason: string;
    }
  | {
      kind: 'claim';
      id: string;
      opId: string;
      bagNo: number;
      at: number;
      tabId: string;
      gardener: string;
    };

/** 一袋种子的静态档案（确定性基线，不随事件变化） */
export interface SeedBag {
  /** 1..2400 的独立袋号 */
  bagNo: number;
  /** 袋号展示码，如 D-0001 */
  code: string;
  /** 来源组 id（同批号），如 S01 */
  groupId: string;
  /** 来源组序号（1..GROUP_COUNT），键盘跳组使用 */
  groupIndex: number;
  /** 组内序号（从 1 开始） */
  seqInGroup: number;
  crop: string;
  variety: string;
  /** 分装数量（克） */
  grams: number;
  /** 采收年份/季 */
  harvest: string;
  /** 发芽率（百分比字符串） */
  germRate: string;
  /** 来源说明（长短两组，组内同长度；展开时撑高清单） */
  sourceNote: string;
  /** 来源说明长短档：short 一行内、long 多行长文 */
  noteSize: 'short' | 'long';
  donor: string;
  origin: string;
}

/** 一袋种子叠加事件后的动态视图 */
export interface BagView extends SeedBag {
  status: BagStatus;
  /** 最近一次登记说明（撤销后回退到上一条或空） */
  registerNote: string;
  /** 撤销原因（当前处于 revoked 时存在） */
  revokeReason: string;
  /** 实际领取人（当前处于 claimed 时存在） */
  claimant: string;
  claimAt: number;
  claimTabId: string;
  /** 当前生效凭证 id（被撤销或撤销领取后清空） */
  voucherId: string;
  registerAt: number;
  registerTabId: string;
  revokeAt: number;
  revokeTabId: string;
  /** 最近一次事件的 opId（用于操作级撤销） */
  lastOpId: string;
}

/** 领取凭证：每次成功领取固化一条，撤销登记不销毁历史凭证，只把状态标记为失效 */
export interface ClaimVoucher {
  voucherId: string;
  /** 凭证序号（按领取时间递增，便于人工核对） */
  seq: number;
  bagNo: number;
  code: string;
  groupId: string;
  crop: string;
  variety: string;
  /** 领取瞬间固化的来源说明（来源复查的“旧凭证”依据） */
  sourceSnapshot: string;
  claimant: string;
  claimAt: number;
  claimTabId: string;
  /** 该袋当前是否仍处于被该凭证领取的有效状态（撤销/再领取后置 false） */
  active: boolean;
  /** 失效原因，便于凭证复查解释“旧凭证为何失效” */
  inactiveReason: string;
}

/** 领取动作的预演结论（UI 领取按钮立即反映当前资格） */
export type ClaimEligibility =
  | { eligible: true; reason: null }
  | { eligible: false; reason: 'revoked' | 'already-claimed' | 'not-registered' };

export const ELIGIBILITY_TEXT: Record<Exclude<ClaimEligibility, { eligible: true }>['reason'], string> = {
  revoked: '该袋已被撤销，不可领取',
  'already-claimed': '该袋已被领取',
  'not-registered': '该袋尚未登记，不可领取',
};

/** 领取尝试的落盘结果（含引擎内裁决耗时，用于 180ms 预算自检） */
export interface ClaimResult {
  accepted: boolean;
  reason: ClaimEligibility['reason'];
  voucher: ClaimVoucher | null;
  /** 接受时对应的领取事件（拒绝时为 null） */
  event: SeedEvent | null;
  /** 裁决耗时（毫秒），从调用引擎到结论产生 */
  decideMs: number;
}

/** 操作摘要（操作级撤销） */
export interface OpSummary {
  opId: string;
  label: string;
  at: number;
  eventCount: number;
  kind: SeedEvent['kind'];
  tabId: string;
  gardener: string;
}

export const BAG_COUNT = 2400;
/** 来源组数量：40 组，每组 60 袋（同批号） */
export const GROUP_COUNT = 40;
export const BAGS_PER_GROUP = BAG_COUNT / GROUP_COUNT; // 60
/** 首行位移预算：来源展开撑高后，可视首行相对原位置的位移不得超过 8 CSS 像素 */
export const MAX_FIRST_ROW_SHIFT_PX = 8;
/** 失去资格后领取被拒的端到端预算（毫秒） */
export const REJECT_BUDGET_MS = 180;
/** 进入新来源组后待领记录可查的预算（毫秒） */
export const GROUP_READY_BUDGET_MS = 700;

export function bagCode(bagNo: number): string {
  return `D-${String(bagNo).padStart(4, '0')}`;
}

export function groupOfBag(bagNo: number): number {
  return Math.floor((bagNo - 1) / BAGS_PER_GROUP) + 1;
}

export function groupIdOf(groupIndex: number): string {
  return `S${String(groupIndex).padStart(2, '0')}`;
}

export function isBagNo(x: unknown): x is number {
  return typeof x === 'number' && Number.isInteger(x) && x >= 1 && x <= BAG_COUNT;
}
