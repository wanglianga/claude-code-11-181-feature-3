import { memo } from 'react';
import { ELIGIBILITY_TEXT, type BagStatus, type ClaimEligibility } from '../core/types';

export const ROW_H = 64;

export interface SeedRowProps {
  bagNo: number;
  code: string;
  groupId: string;
  crop: string;
  variety: string;
  grams: number;
  status: BagStatus;
  claimant: string;
  registerNote: string;
  revokeReason: string;
  eligibility: ClaimEligibility;
  sourceNote: string;
  expanded: boolean;
  focused: boolean;
  /** 最近一次动作来自其他窗口 */
  remote: boolean;
  noteSize: 'short' | 'long';
  /** 展开后整块（含说明）的高度 */
  blockHeight: number;
  top: number;
  width: number;
  onToggleExpand: (bagNo: number) => void;
  onClaim: (bagNo: number) => void;
  onFocusRow: (bagNo: number) => void;
}

const STATUS_TEXT: Record<BagStatus, string> = {
  available: '待领',
  claimed: '已领取',
  revoked: '已撤销',
};

function SeedRowInner(props: SeedRowProps) {
  const {
    bagNo,
    code,
    groupId,
    crop,
    variety,
    grams,
    status,
    claimant,
    registerNote,
    revokeReason,
    eligibility,
    sourceNote,
    expanded,
    focused,
    remote,
    noteSize,
    blockHeight,
    top,
    width,
  } = props;

  return (
    <div
      className={`seed-row status-${status} ${focused ? 'focused' : ''} ${remote ? 'remote' : ''}`}
      style={{ top, height: blockHeight, width }}
      data-testid={`row-${bagNo}`}
      data-focused={focused ? 'true' : 'false'}
      data-bag={bagNo}
      data-group={groupId}
      onClick={() => props.onFocusRow(bagNo)}
    >
      <div className="row-line" style={{ height: ROW_H }}>
        <span className="col col-code">
          <b>{code}</b>
          <small>{groupId}</small>
        </span>
        <span className="col col-crop">
          <b>{crop}</b>
          <small>{variety}</small>
        </span>
        <span className="col col-grams">{grams} g</span>
        <span className={`col col-status badge-${status}`}>
          {STATUS_TEXT[status]}
          {status === 'claimed' && <small title="实际领取人">领取人：{claimant}</small>}
          {status === 'revoked' && <small title={revokeReason}>{revokeReason || '现场撤销'}</small>}
          {status === 'available' && <small>{registerNote ? '已登记待领' : '未登记'}</small>}
          {remote && <span className="remote-mark" title="另一窗口的动作">⇄</span>}
        </span>
        <span className="col col-note" title={registerNote}>
          {registerNote || '—'}
        </span>
        <span className="col col-actions">
          <button
            className={`claim-btn ${eligibility.eligible ? 'can-claim' : 'no-claim'}`}
            disabled={!eligibility.eligible}
            data-testid={`claim-${bagNo}`}
            data-eligible={eligibility.eligible ? '1' : '0'}
            title={eligibility.eligible ? '立即领取（Enter）' : ELIGIBILITY_TEXT[eligibility.reason!]}
            onClick={(ev) => {
              ev.stopPropagation();
              props.onClaim(bagNo);
            }}
          >
            {eligibility.eligible ? '领取' : ELIGIBILITY_TEXT[eligibility.reason!]}
          </button>
          <button
            className="expand-btn"
            data-testid={`expand-${bagNo}`}
            data-expanded={expanded ? '1' : '0'}
            title="展开/收起来源说明（→ 或 e）"
            onClick={(ev) => {
              ev.stopPropagation();
              props.onToggleExpand(bagNo);
            }}
          >
            {expanded ? '收起来源' : `来源${noteSize === 'long' ? '（长）' : ''}`}
          </button>
        </span>
      </div>
      {expanded && (
        <div className={`source-note note-${noteSize}`} data-testid={`note-${bagNo}`}>
          <span className="note-tag">{noteSize === 'long' ? '长档' : '短档'}</span>
          <span className="note-body">{sourceNote}</span>
        </div>
      )}
    </div>
  );
}

/** 纯 props 驱动：来源说明为组内共享的原始字符串，值不变即浅比较命中 */
const SeedRow = memo(SeedRowInner);
export default SeedRow;
