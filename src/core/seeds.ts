import {
  BAG_COUNT,
  BAGS_PER_GROUP,
  GROUP_COUNT,
  bagCode,
  groupIdOf,
  groupOfBag,
  type SeedBag,
} from './types';
import { mulberry32 } from './rng';

/** 固定种子：任意窗口、任意时刻生成的 2400 袋基线完全一致 */
export const SEED_BASELINE_SEED = 20261209;

/** 测试账号（交换日管理员与园友，无需登录，顶部可切换） */
export const GARDENERS = [
  '林畦',
  '沈青',
  '赵圃',
  '周荷',
  '吴秧',
  '郑篱',
  '冯藤',
  '陈种',
  '褚根',
  '卫蔓',
  '蒋芽',
  '韩苗',
];

const CROPS: Array<{ crop: string; varieties: string[] }> = [
  { crop: '番茄', varieties: ['中蔬四号', '黄樱桃', '马蹄番茄', '黑珍珠'] },
  { crop: '辣椒', varieties: ['羊角椒', '线椒 8 号', '五彩甜椒', '小米辣'] },
  { crop: '生菜', varieties: ['奶油生菜', '意大利耐抽薹', '紫叶生菜', '玻璃生菜'] },
  { crop: '黄瓜', varieties: ['津优 35', '水果小黄瓜', '本地秋黄瓜', '白黄瓜'] },
  { crop: '茄子', varieties: ['紫长茄', '杭茄一号', '白蛋茄', '竹丝茄'] },
  { crop: '豇豆', varieties: ['之豇 28-2', '美国无架豆', '红嘴燕', '油白豇豆'] },
  { crop: '小白菜', varieties: ['上海青', '矮脚黑叶', '奶白菜', '京研快菜'] },
  { crop: '胡萝卜', varieties: ['三红七寸', '手指胡萝卜', '紫黑胡萝卜', '黄胡萝卜'] },
  { crop: '菠菜', varieties: ['大叶菠菜', '小叶尖叶', '红根菠菜', '荷兰速生'] },
  { crop: '香菜', varieties: ['山东大叶', '泰国耐热', '小叶香菜', '紫茎香菜'] },
  { crop: '向日葵', varieties: ['油葵 S11', '食用三道眉', '矮生观赏', '深红向日葵'] },
  { crop: '万寿菊', varieties: ['橙黄重瓣', '柠檬黄', '矮生孔雀草', '混色孔雀草'] },
];

const DONORS = [
  '山乡种子社',
  '老周自留种',
  '市农技推广站',
  '邻里种籽交换角',
  '东篱农场',
  '南塘保育点',
  '西坡农圃',
  '北塬互助组',
];

const ORIGINS = [
  '浙江临安天目山',
  '云南楚雄元谋坝',
  '山东寿光孙家集',
  '四川成都郫都',
  '湖南湘西吉首',
  '福建宁德屏南',
  '陕西安康汉阴',
  '贵州黔东南从江',
];

const GERM = ['92%', '88%', '95%', '85%', '90%', '97%', '83%', '91%'];
const HARVESTS = ['2025 秋', '2026 春', '2025 夏', '2026 初夏'];

function pick<T>(rnd: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rnd() * arr.length)];
}

/** 短说明：一行内可读（约 15–24 字） */
function shortNote(groupId: string, donor: string, origin: string, harvest: string): string {
  return `${groupId} 批号 · ${donor}${origin}自留，${harvest}采收分装。`;
}

/** 长说明：多行长文（约 130–170 字），展开后明显撑高清单 */
function longNote(
  groupId: string,
  donor: string,
  origin: string,
  harvest: string,
  germ: string,
  rnd: () => number,
): string {
  const plots = ['三号自留地块', '河东轮作区', '屋后保育畦', '合作社连片田', '林下试种区'];
  const tips = [
    '请置于阴凉干燥处密封保存，避免阳光直射，建议自分装日起 12 个月内播种完毕。',
    '播种前建议做 24 小时温水浸种催芽，覆土厚度约为种子粒径的 1.5 倍，保持土表湿润。',
    '本批为开放授粉自留种，二代可能出现性状分离，留种请选择健壮单株并隔离 50 米以上。',
    '分装时已过 2 毫米筛净选，剔除瘪粒与杂质；若发现虫蛀或结块，请在交换日现场退换。',
  ];
  const quarantine = [
    '已随附产地检疫合格证编号，跨区携带请遵守当地植物检疫要求。',
    '来源地块本年度未发生检疫性病害，采收前 30 天未施用化学农药。',
    '同地块前茬为豆科绿肥，土壤检测无重金属超标，记录可在来源复查窗口查阅。',
  ];
  const plot = pick(rnd, plots);
  const tip = pick(rnd, tips);
  const q = pick(rnd, quarantine);
  return (
    `【${groupId} 来源复查长档】${harvest}由${donor}在${origin}${plot}采收，` +
    `同批号共分装 ${BAGS_PER_GROUP} 袋，全部独立编号、逐袋称重并登记入库；` +
    `采收前 30 天停肥停药，净选后发芽率复测为 ${germ}，含水量低于 8%。${q}${tip}` +
    `复查时请核对袋号、批号与本说明是否一致；如有疑问可凭领取凭证向${donor}溯源。`
  );
}

export interface SeedBaseline {
  /** 下标 bagNo-1 的静态档案数组（2400 条） */
  bags: SeedBag[];
  /** 每个来源组的说明与长短档（组内共享同一条字符串，控制内存） */
  groups: Array<{
    groupIndex: number;
    groupId: string;
    noteSize: 'short' | 'long';
    sourceNote: string;
    donor: string;
    origin: string;
  }>;
}

/**
 * 合成 2400 个独立袋号：40 个来源组 × 每组 60 袋（同批号）。
 * 组级别决定来源说明长短（奇偶交替，保证相邻组长短不同），
 * 袋级别确定作物、品种、克重等陈列字段；遍历顺序固定，结果完全确定。
 */
export function generateSeedBaseline(seed = SEED_BASELINE_SEED): SeedBaseline {
  const rnd = mulberry32(seed);
  const groups: SeedBaseline['groups'] = [];

  for (let g = 1; g <= GROUP_COUNT; g++) {
    const groupId = groupIdOf(g);
    const donor = pick(rnd, DONORS);
    const origin = pick(rnd, ORIGINS);
    const harvest = pick(rnd, HARVESTS);
    const germ = pick(rnd, GERM);
    // 奇偶交替：相邻来源组一短一长，管理员可在同一视区展开两条长短不同的说明
    const noteSize: 'short' | 'long' = g % 2 === 0 ? 'long' : 'short';
    const sourceNote =
      noteSize === 'short'
        ? shortNote(groupId, donor, origin, harvest)
        : longNote(groupId, donor, origin, harvest, germ, rnd);
    groups.push({ groupIndex: g, groupId, noteSize, sourceNote, donor, origin });
  }

  const bags: SeedBag[] = new Array(BAG_COUNT);
  for (let bagNo = 1; bagNo <= BAG_COUNT; bagNo++) {
    const groupIndex = groupOfBag(bagNo);
    const group = groups[groupIndex - 1];
    const entry = pick(rnd, CROPS);
    const variety = pick(rnd, entry.varieties);
    const grams = pick(rnd, [5, 10, 15, 20, 30, 50]);
    const germ = pick(rnd, GERM);
    const harvest = pick(rnd, HARVESTS);
    bags[bagNo - 1] = {
      bagNo,
      code: bagCode(bagNo),
      groupId: group.groupId,
      groupIndex,
      seqInGroup: bagNo - (groupIndex - 1) * BAGS_PER_GROUP,
      crop: entry.crop,
      variety,
      grams,
      harvest,
      germRate: germ,
      sourceNote: group.sourceNote,
      noteSize: group.noteSize,
      donor: group.donor,
      origin: group.origin,
    };
  }

  return { bags, groups };
}
