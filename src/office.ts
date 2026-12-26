// 办公室视图 v4：Three.js 真 3D 程序化等距室内房间
// - 暖蜂蜜木地板 + 暖米白转角墙 + 左墙冷蓝日光大窗（冷暖光影对比）
// - 25 个工位分 4 组 Pod（6+7+6+6），第 2 组空槽为共享打印机位，右侧咖啡吧/书架/沙发休息角
// - Muse 3 头身 Chibi 吉祥物全程序化圆润模型（5 套稳定 hash 变体，配饰与头部一体化）
// - 连续朝向转向、弧线过弯、步幅-速度严格锁定防滑步、抬膝步态、头滞后、坐姿/起身平滑过渡
// - 共享几何与材质、过道路点图 Dijkstra 寻路 + 柔和避让、HTML 投影名牌/气泡、暗色暖光适配

import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

export type OfficePresence = "online" | "low" | "limited" | "offline" | "unknown";

export interface OfficeAgentInput {
  key: string;
  providerId: string;
  uuid: string;
  name: string;
  providerName: string;
  presence: OfficePresence;
  presenceLabel: string;
  unread: number;
  active: boolean;
}

// ---------- 房间与座位布局常量 ----------
const ROOM_HALF_X = 7.4;
const ROOM_HALF_Z = 5.25;
const WALL_HEIGHT = 3.66;
const WALL_THICK = 0.28;
const FLOOR_THICK = 0.28;

const MUSE_SCALE = 1.28; // 角色整体放大 28%（脸部、表情、兜帽与配饰清晰可读）

const DESK_W = 1.22;
const DESK_D = 0.72;
const DESK_TOP_Y = 0.74;
const SEAT_OFFSET_Z = 0.54; // 椅子中心相对桌中心的偏移（精确贴合放大后 Chibi 坐姿伸手打字）

interface SeatSpec {
  id: number;
  pod: number;
  deskX: number;
  deskZ: number;
  seatX: number;
  seatZ: number;
  standX: number;
  standZ: number;
  aisleNode: string;
  facing: number; // 0 = +Z, Math.PI = -Z
  chairColorIdx: number;
}

// 构建 4 组 Pod，总计 25 个工位（6 + 7 + 6 + 6），并交错排序以便少人时也分布均衡
const RAW_SEATS: SeatSpec[] = (() => {
  const list: SeatSpec[] = [];
  let id = 0;

  const addDesk = (
    pod: number,
    deskX: number,
    deskZ: number,
    facing: number,
    aisleNode: string,
    chairColorIdx: number,
  ) => {
    // facing === 0 (+Z) 表示坐在桌子的 -Z 侧朝 +Z 看；facing === PI (-Z) 表示坐在 +Z 侧朝 -Z 看
    const sideSign = facing === 0 ? -1 : 1;
    const seatZ = deskZ + sideSign * SEAT_OFFSET_Z;
    const standZ = deskZ + sideSign * (SEAT_OFFSET_Z + 0.70);
    list.push({
      id: id++,
      pod,
      deskX,
      deskZ,
      seatX: deskX,
      seatZ,
      standX: deskX,
      standZ,
      aisleNode,
      facing,
      chairColorIdx,
    });
  };

  const pod1Cols = [-5.18, -3.92, -2.66];
  const pod2Cols = [0.02, 1.28, 2.54, 3.80];
  const pod3Cols = [-5.18, -3.92, -2.66];
  const pod4Cols = [0.02, 1.28, 2.54];

  // Pod 1（左后靠窗，2x3 = 6 席）
  pod1Cols.forEach((x, c) => addDesk(0, x, -2.84, 0, "b_p1", c % 4));
  pod1Cols.forEach((x, c) => addDesk(0, x, -2.10, Math.PI, "m_p1", (c + 1) % 4));

  // Pod 2（中后白板区，后排 4 + 前排 3 = 7 席；前排第 4 槽 (3.80, -2.10) 为打印机台）
  pod2Cols.forEach((x, c) => addDesk(1, x, -2.84, 0, "b_p2", (c + 2) % 4));
  pod2Cols.slice(0, 3).forEach((x, c) => addDesk(1, x, -2.10, Math.PI, "m_p2", (c + 3) % 4));

  // Pod 3（左前阳光区，2x3 = 6 席）
  pod3Cols.forEach((x, c) => addDesk(2, x, 2.10, 0, "m_p1", (c + 1) % 4));
  pod3Cols.forEach((x, c) => addDesk(2, x, 2.84, Math.PI, "f_p1", (c + 2) % 4));

  // Pod 4（中前近休息角，2x3 = 6 席）
  pod4Cols.forEach((x, c) => addDesk(3, x, 2.10, 0, "m_p2", c % 4));
  pod4Cols.forEach((x, c) => addDesk(3, x, 2.84, Math.PI, "f_p2", (c + 3) % 4));

  return list;
})();

// 视觉优先填充顺序：优先分布在前排（面向镜头显示发光屏幕）与各组中央，让 3~25 人都饱满自然
const SEAT_FILL_ORDER: number[] = [
  11, 4, 23, 17, 10, 3, 22, 16, 12, 5, 24, 18,
  7, 1, 20, 14, 8, 2, 21, 15, 6, 0, 19, 13, 9,
];
const SEATS: SeatSpec[] = SEAT_FILL_ORDER.map((idx) => RAW_SEATS[idx]);
export const OFFICE_SEATS = SEATS.length; // 25

// ---------- 过道路点图（无家具穿模） ----------
interface WaypointNode {
  id: string;
  x: number;
  z: number;
  neighbors: string[];
}

const WAYPOINTS: Record<string, WaypointNode> = {
  // 后墙走廊 (Z = -4.40)
  b_left: { id: "b_left", x: -6.32, z: -4.40, neighbors: ["b_p1", "m_left"] },
  b_p1: { id: "b_p1", x: -3.92, z: -4.40, neighbors: ["b_left", "b_mid"] },
  b_mid: { id: "b_mid", x: -1.32, z: -4.40, neighbors: ["b_p1", "b_p2", "m_mid"] },
  b_p2: { id: "b_p2", x: 1.91, z: -4.40, neighbors: ["b_mid", "b_right"] },
  b_right: { id: "b_right", x: 5.15, z: -4.40, neighbors: ["b_p2", "r_coffee"] },

  // 中央主横过道 (Z = 0.0)
  m_left: { id: "m_left", x: -6.32, z: 0.0, neighbors: ["b_left", "f_left", "m_p1"] },
  m_p1: { id: "m_p1", x: -3.92, z: 0.0, neighbors: ["m_left", "m_mid"] },
  m_mid: { id: "m_mid", x: -1.32, z: 0.0, neighbors: ["m_p1", "m_p2", "b_mid", "f_mid"] },
  m_p2: { id: "m_p2", x: 1.91, z: 0.0, neighbors: ["m_mid", "m_print"] },
  m_print: { id: "m_print", x: 3.80, z: 0.0, neighbors: ["m_p2", "m_right", "r_lounge_mid"] },
  m_right: { id: "m_right", x: 5.15, z: 0.0, neighbors: ["m_print", "r_coffee", "r_sofa_n"] },

  // 前方走廊 (Z = +4.44)
  f_left: { id: "f_left", x: -6.32, z: 4.44, neighbors: ["m_left", "f_p1"] },
  f_p1: { id: "f_p1", x: -3.92, z: 4.44, neighbors: ["f_left", "f_mid"] },
  f_mid: { id: "f_mid", x: -1.32, z: 4.44, neighbors: ["f_p1", "f_p2", "m_mid"] },
  f_p2: { id: "f_p2", x: 1.91, z: 4.44, neighbors: ["f_mid", "f_right"] },
  f_right: { id: "f_right", x: 3.80, z: 4.44, neighbors: ["f_p2", "r_lounge_mid", "r_sofa_s"] },

  // 右侧休息与咖啡支路（绕开茶几）
  r_coffee: { id: "r_coffee", x: 5.15, z: -2.26, neighbors: ["b_right", "m_right"] },
  r_lounge_mid: { id: "r_lounge_mid", x: 3.80, z: 2.05, neighbors: ["m_print", "f_right"] },
  r_sofa_n: { id: "r_sofa_n", x: 5.20, z: 0.88, neighbors: ["m_right"] },
  r_sofa_s: { id: "r_sofa_s", x: 5.20, z: 3.52, neighbors: ["f_right"] },
};

// 兴趣点（POI）：咖啡吧、沙发、窗边、书架、白板、打印机位
type AwayAction = "coffee" | "sofa" | "stretch" | "browse" | "printer";

interface PoiSpec {
  id: string;
  x: number;
  z: number;
  entryNode: string;
  approach?: [number, number]; // 进入点位前的对齐点（例如沙发前站立点）
  facing: number;
  action: AwayAction;
  bubbles: string[];
  dur: [number, number];
  seated?: boolean;
  seatY?: number;
  weightLimited: number;
  weightNormal: number;
}

const POIS: PoiSpec[] = [
  {
    id: "coffee_1",
    x: 5.42,
    z: -2.82,
    entryNode: "r_coffee",
    facing: Math.PI / 2,
    action: "coffee",
    bubbles: ["咖啡时间", "续杯中"],
    dur: [6500, 11000],
    weightLimited: 2.0,
    weightNormal: 2.2,
  },
  {
    id: "coffee_2",
    x: 5.42,
    z: -1.82,
    entryNode: "r_coffee",
    facing: Math.PI / 2,
    action: "coffee",
    bubbles: ["来杯拿铁", "磨豆子中"],
    dur: [6000, 10000],
    weightLimited: 1.8,
    weightNormal: 1.6,
  },
  {
    id: "sofa_1",
    x: 6.06,
    z: 1.54,
    entryNode: "r_sofa_n",
    approach: [5.50, 1.16],
    facing: -Math.PI / 2,
    action: "sofa",
    bubbles: ["摸鱼中", "歇会儿"],
    dur: [8500, 14000],
    seated: true,
    seatY: 0.20,
    weightLimited: 3.0,
    weightNormal: 1.1,
  },
  {
    id: "sofa_2",
    x: 6.06,
    z: 2.58,
    entryNode: "r_sofa_s",
    approach: [5.50, 2.96],
    facing: -Math.PI / 2,
    action: "sofa",
    bubbles: ["充会儿电", "摸鱼中"],
    dur: [8500, 14000],
    seated: true,
    seatY: 0.20,
    weightLimited: 3.0,
    weightNormal: 1.1,
  },
  {
    id: "window_1",
    x: -6.58,
    z: -0.78,
    entryNode: "m_left",
    facing: -Math.PI / 2,
    action: "stretch",
    bubbles: ["看看窗外", "伸个懒腰"],
    dur: [5000, 8500],
    weightLimited: 2.0,
    weightNormal: 1.4,
  },
  {
    id: "window_2",
    x: -6.58,
    z: 0.92,
    entryNode: "m_left",
    facing: -Math.PI / 2,
    action: "stretch",
    bubbles: ["晒晒日光", "放空一下"],
    dur: [5000, 8500],
    weightLimited: 1.8,
    weightNormal: 1.3,
  },
  {
    id: "bookshelf",
    x: 4.10,
    z: -4.42,
    entryNode: "b_right",
    facing: Math.PI,
    action: "browse",
    bubbles: ["翻翻资料", "找本书"],
    dur: [6000, 9500],
    weightLimited: 1.0,
    weightNormal: 1.7,
  },
  {
    id: "whiteboard",
    x: -3.92,
    z: -4.48,
    entryNode: "b_p1",
    facing: Math.PI,
    action: "browse",
    bubbles: ["理理思路", "画个方案"],
    dur: [5500, 9000],
    weightLimited: 0.6,
    weightNormal: 1.8,
  },
  {
    id: "printer",
    x: 3.80,
    z: -1.08,
    entryNode: "m_print",
    facing: Math.PI,
    action: "printer",
    bubbles: ["打印中", "取一下文档"],
    dur: [4500, 7500],
    weightLimited: 0.8,
    weightNormal: 1.9,
  },
];

// ---------- 走动与过渡运动学参数 ----------
const STRIDE_LENGTH = 0.42; // 完整两步循环的地面步幅（m）；速度 = STRIDE_LENGTH * 步频
const BASE_WALK_SPEED = 1.36; // 基础行走速度（m/s）
const WALK_ACCEL = 3.2; // 起步加速度（m/s^2）
const WALK_DECEL = 4.4; // 停步减速度（m/s^2）
const HEADING_TURN_RATE = 7.4; // 连续朝向平滑 lerp 速率（rad/s）
const SIT_TRANSITION_DUR = 0.48; // 坐下 / 起身过渡时长（秒）
const WORK_SEAT_Y = 0.20; // 工位椅面坐姿高度抬升（臀部贴齐 0.36m 椅垫、双手落在 0.64m 键盘上、头肩露在椅背上方）
const WAYPOINT_LOOKAHEAD = 0.56; // 中间路点弧线过弯提前切点半径（m）
const SEP_RADIUS = 0.72; // 人物相遇柔和分离半径（m）

// ---------- 工具函数 ----------
function hashKey(key: string, salt = 7): number {
  let h = salt >>> 0;
  for (let i = 0; i < key.length; i++) {
    h = ((h * 31) + key.charCodeAt(i)) >>> 0;
  }
  return h;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string
  ));
}

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function wrapAngle(a: number): number {
  let r = (a + Math.PI) % (Math.PI * 2);
  if (r < 0) r += Math.PI * 2;
  return r - Math.PI;
}

function lerpAngle(a: number, b: number, t: number): number {
  return a + wrapAngle(b - a) * clamp(t, 0, 1);
}

function findNodePath(startId: string, endId: string): Array<[number, number]> {
  if (startId === endId) {
    const n = WAYPOINTS[startId];
    return n ? [[n.x, n.z]] : [];
  }
  const dist = new Map<string, number>();
  const prev = new Map<string, string>();
  const unvisited = new Set<string>(Object.keys(WAYPOINTS));
  dist.set(startId, 0);

  while (unvisited.size > 0) {
    let cur: string | null = null;
    let best = Infinity;
    for (const id of unvisited) {
      const d = dist.get(id) ?? Infinity;
      if (d < best) {
        best = d;
        cur = id;
      }
    }
    if (!cur || !isFinite(best)) break;
    unvisited.delete(cur);
    if (cur === endId) break;
    const node = WAYPOINTS[cur];
    for (const nbId of node.neighbors) {
      if (!unvisited.has(nbId)) continue;
      const nb = WAYPOINTS[nbId];
      const alt = best + Math.hypot(nb.x - node.x, nb.z - node.z);
      if (alt < (dist.get(nbId) ?? Infinity)) {
        dist.set(nbId, alt);
        prev.set(nbId, cur);
      }
    }
  }

  const ids: string[] = [];
  let p: string | undefined = endId;
  while (p) {
    ids.unshift(p);
    if (p === startId) break;
    p = prev.get(p);
  }
  if (ids[0] !== startId) {
    const s = WAYPOINTS[startId];
    const e = WAYPOINTS[endId];
    return s && e ? [[s.x, s.z], [e.x, e.z]] : [];
  }
  return ids.map((id) => [WAYPOINTS[id].x, WAYPOINTS[id].z]);
}

function nearestWaypointId(x: number, z: number): string {
  let bestId = "m_mid";
  let bestD = Infinity;
  for (const n of Object.values(WAYPOINTS)) {
    const d = (n.x - x) ** 2 + (n.z - z) ** 2;
    if (d < bestD) {
      bestD = d;
      bestId = n.id;
    }
  }
  return bestId;
}

// ---------- 行为状态机 ----------
type AgentMode = "work" | "desk-idle" | "standup" | "walk" | "sitdown" | "away";
type DeskIdleKind = "phone" | "desk-coffee" | "desk-stretch" | "daydream";
type EggKind = "snack" | "spin" | "yawn" | "peek";

// ---------- 办公室彩蛋调度参数 ----------
const EGG_MAX_CONCURRENT = 3; // 同一时刻全办公室最多 2–3 人在演彩蛋
const EGG_COOLDOWN_RANGE: [number, number] = [55000, 145000]; // 单角色彩蛋间隔（分钟级随机）
const EGG_RETRY_RANGE: [number, number] = [40000, 95000]; // 未命中概率时的下次随机检查间隔
const EGG_INITIAL_DELAY_RANGE: [number, number] = [6000, 68000]; // 开场相位去同步
const EGG_GLOBAL_GAP_RANGE: [number, number] = [3500, 8500]; // 全局触发间距，防扎堆

interface AgentState {
  key: string;
  seat: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  speed: number;
  maxSpeed: number;
  heading: number;
  headingVel: number;
  headLag: number;
  stridePhase: number;
  walkBlend: number;
  sitBlend: number; // 0 = 站姿, 1 = 完整坐姿
  mode: AgentMode;
  deskIdle: DeskIdleKind;
  awayAction: AwayAction;
  poiId: string | null;
  targetPoi: PoiSpec | null;
  returningHome: boolean;
  path: Array<[number, number]>;
  transT: number;
  transFromX: number;
  transFromY: number;
  transFromZ: number;
  transFromHeading: number;
  transToX: number;
  transToY: number;
  transToZ: number;
  transToHeading: number;
  transArcX: number; // 起身/坐下时绕开椅背的轻侧移弧线偏移
  transChairSeat: number; // 正在交互的工位编号（-1 表示非工位椅子，如沙发）
  until: number;
  phase: number;
  typingBurstPhase: number;
  blinkAt: number;
  blinkDur: number;
  bubble: string;
  bubbleUntil: number;
  presence: OfficePresence;
  active: boolean;
  // 彩蛋状态（低频随机、相位去同步、不打断既有行为链）
  egg: EggKind | null;
  eggStartAt: number;
  eggEndAt: number;
  eggNextAt: number;
  eggSnackStyle: number; // 0 = 薯片袋, 1 = 饼干盒
  eggSpinCycles: number; // 2–3 个来回
  eggSpinDir: number; // ±1
  eggPeekDir: number; // ±1（角色自身局部左右方向）
  eggSpinAngle: number; // 当前椅子与人物同步转角（rad）
}

const agentStates = new Map<string, AgentState>();
const poiOccupants = new Map<string, string>(); // poiId -> agentKey
let currentAgents: OfficeAgentInput[] = [];
let globalEggCooldownUntil = 0;

function countActiveEggs(): number {
  let n = 0;
  for (const st of agentStates.values()) {
    if (st.egg !== null) n++;
  }
  return n;
}

function clearAgentEgg(st: AgentState, now: number, scheduleNext = true): void {
  st.egg = null;
  st.eggSpinAngle = 0;
  if (scheduleNext) {
    st.eggNextAt = now + rand(EGG_COOLDOWN_RANGE[0], EGG_COOLDOWN_RANGE[1]);
  }
}

// 查找同一组 Pod、同一排中相邻且当前正坐着（work / desk-idle）的同事，返回角色局部左右方向（±1），无人返回 0
function findSeatedNeighborDir(st: AgentState): number {
  const mySeat = SEATS[st.seat];
  if (!mySeat) return 0;
  const dirs: number[] = [];
  for (const agent of currentAgents) {
    if (agent.key === st.key) continue;
    const other = agentStates.get(agent.key);
    if (!other) continue;
    if (other.mode !== "work" && other.mode !== "desk-idle") continue;
    if (other.sitBlend < 0.85) continue;
    const oSeat = SEATS[other.seat];
    if (!oSeat || oSeat.pod !== mySeat.pod) continue;
    if (Math.abs(oSeat.deskZ - mySeat.deskZ) > 0.05) continue;
    const dx = oSeat.deskX - mySeat.deskX;
    const absDx = Math.abs(dx);
    if (absDx > 0.9 && absDx < 1.6) {
      // 人物 heading = 0 (+Z) 时局部 +X 与世界 +X 一致；heading = PI (-Z) 时相反
      const facingSign = Math.cos(st.heading) >= 0 ? 1 : -1;
      dirs.push((dx > 0 ? 1 : -1) * facingSign);
    }
  }
  if (!dirs.length) return 0;
  return pick(dirs);
}

function tryStartEasterEgg(st: AgentState, now: number): boolean {
  if (st.egg !== null || st.presence === "offline") return false;
  if (st.mode !== "work" && st.mode !== "desk-idle") return false;
  if (st.sitBlend < 0.98) return false;
  if (now < st.eggNextAt || now < globalEggCooldownUntil) return false;
  if (countActiveEggs() >= EGG_MAX_CONCURRENT) return false;

  const limited = st.presence === "limited" || st.presence === "low";
  const inIdle = st.mode === "desk-idle";
  const triggerProb = inIdle
    ? (limited ? 0.72 : 0.52)
    : (limited ? 0.30 : 0.09);

  if (Math.random() >= triggerProb) {
    st.eggNextAt = now + rand(EGG_RETRY_RANGE[0], EGG_RETRY_RANGE[1]);
    return false;
  }

  const neighborDir = findSeatedNeighborDir(st);
  const candidates: Array<{ kind: EggKind; weight: number }> = [
    {
      kind: "snack",
      weight: inIdle ? (limited ? 3.8 : 1.7) : (limited ? 3.6 : 0.85),
    },
    {
      kind: "spin",
      weight: inIdle ? (limited ? 1.5 : 1.6) : (limited ? 1.0 : 0.9),
    },
    {
      kind: "yawn",
      weight: inIdle ? (limited ? 2.2 : 1.8) : (limited ? 1.8 : 1.2),
    },
  ];
  if (neighborDir !== 0) {
    candidates.push({ kind: "peek", weight: inIdle ? 1.4 : 1.3 });
  }

  let totalW = 0;
  for (const c of candidates) totalW += c.weight;
  let r = Math.random() * totalW;
  let chosen: EggKind = candidates[0].kind;
  for (const c of candidates) {
    r -= c.weight;
    if (r <= 0) {
      chosen = c.kind;
      break;
    }
  }

  let dur = 5000;
  let bubble = "";
  if (chosen === "snack") {
    dur = rand(6200, 9800);
    bubble = pick(["咔嚓咔嚓", "吃点零食"]);
    st.eggSnackStyle = Math.random() < 0.55 ? 0 : 1;
  } else if (chosen === "spin") {
    dur = rand(5800, 8000);
    st.eggSpinCycles = Math.random() < 0.5 ? 2 : 3;
    st.eggSpinDir = Math.random() < 0.5 ? 1 : -1;
    bubble = Math.random() < 0.75 ? "晃一晃" : "";
  } else if (chosen === "yawn") {
    dur = rand(3400, 4600);
    bubble = pick(["哈——欠", "有点困"]);
  } else {
    dur = rand(3300, 3600); // ~0.65s 探出 + ~2.0s 停留 + ~0.65s 缩回
    st.eggPeekDir = neighborDir;
    bubble = Math.random() < 0.6 ? "看看你的" : "";
  }

  st.egg = chosen;
  st.eggStartAt = now;
  st.eggEndAt = now + dur;
  st.eggSpinAngle = 0;
  // 锁定当前行为，不与起身/走动冲突，结束无缝回到原状态
  st.until = Math.max(st.until, st.eggEndAt + rand(1800, 4500));
  if (bubble) {
    setBubble(st, bubble, now, Math.max(2600, dur - 200));
  }
  globalEggCooldownUntil = now + rand(EGG_GLOBAL_GAP_RANGE[0], EGG_GLOBAL_GAP_RANGE[1]);
  return true;
}

function releasePoi(st: AgentState): void {
  if (st.poiId && poiOccupants.get(st.poiId) === st.key) {
    poiOccupants.delete(st.poiId);
  }
  st.poiId = null;
  st.targetPoi = null;
}

function claimFreePoi(st: AgentState): PoiSpec | null {
  const limited = st.presence === "limited" || st.presence === "low";
  const free = POIS.filter((p) => !poiOccupants.has(p.id));
  if (!free.length) return null;
  let sum = 0;
  for (const p of free) sum += limited ? p.weightLimited : p.weightNormal;
  let r = Math.random() * sum;
  for (const p of free) {
    r -= limited ? p.weightLimited : p.weightNormal;
    if (r <= 0) {
      poiOccupants.set(p.id, st.key);
      st.poiId = p.id;
      st.targetPoi = p;
      return p;
    }
  }
  const fallback = free[0];
  poiOccupants.set(fallback.id, st.key);
  st.poiId = fallback.id;
  st.targetPoi = fallback;
  return fallback;
}

function setBubble(st: AgentState, text: string, now: number, durMs = 4500): void {
  st.bubble = text;
  st.bubbleUntil = text ? now + durMs : 0;
}

function beginTransition(
  st: AgentState,
  mode: "standup" | "sitdown",
  toX: number,
  toY: number,
  toZ: number,
  toHeading: number,
  chairSeat = -1,
): void {
  st.mode = mode;
  st.transT = 0;
  st.vx = 0;
  st.vz = 0;
  st.speed = 0;
  st.transFromX = st.x;
  st.transFromY = st.y;
  st.transFromZ = st.z;
  st.transFromHeading = st.heading;
  st.transToX = toX;
  st.transToY = toY;
  st.transToZ = toZ;
  st.transToHeading = toHeading;
  // 从工位椅子起身/坐下时，沿座椅侧方轻弧绕过椅背，绝不穿模
  st.transChairSeat = chairSeat;
  st.transArcX = chairSeat >= 0 ? (chairSeat % 2 === 0 ? 0.32 : -0.32) : 0;
}

function seatDirectly(st: AgentState, now: number): void {
  releasePoi(st);
  clearAgentEgg(st, now, false);
  const s = SEATS[st.seat];
  st.x = s.seatX;
  st.y = WORK_SEAT_Y;
  st.z = s.seatZ;
  st.vx = 0;
  st.vz = 0;
  st.speed = 0;
  st.walkBlend = 0;
  st.sitBlend = 1;
  st.heading = s.facing;
  st.headingVel = 0;
  st.headLag = 0;
  st.path = [];
  st.returningHome = false;
  st.mode = "work";
  if (st.presence === "offline") {
    setBubble(st, Math.random() < 0.45 ? "Zzz" : "", now, rand(3600, 6200));
    st.until = now + rand(7000, 15000);
  } else {
    setBubble(st, "", now);
    st.until = now + (st.active ? rand(18000, 34000) : rand(8000, 24000));
  }
}

function startWalkToPoi(st: AgentState, poi: PoiSpec): void {
  const seat = SEATS[st.seat];
  const aislePts = findNodePath(seat.aisleNode, poi.entryNode);
  const path: Array<[number, number]> = [];
  // 先对齐到座位所在水平走廊（避免斜穿邻座椅子）
  const firstNode = WAYPOINTS[seat.aisleNode];
  path.push([seat.standX, firstNode.z]);
  for (const pt of aislePts) path.push(pt);
  if (poi.approach) {
    path.push([poi.approach[0], poi.approach[1]]);
  } else {
    path.push([poi.x, poi.z]);
  }
  st.path = simplifyPath(path, st.x, st.z);
  st.returningHome = false;
  st.mode = "walk";
}

function startWalkHome(st: AgentState): void {
  const seat = SEATS[st.seat];
  const fromNode = st.targetPoi ? st.targetPoi.entryNode : nearestWaypointId(st.x, st.z);
  const aislePts = findNodePath(fromNode, seat.aisleNode);
  const path: Array<[number, number]> = [];
  if (st.targetPoi?.approach) {
    path.push([st.targetPoi.approach[0], st.targetPoi.approach[1]]);
  }
  for (const pt of aislePts) path.push(pt);
  const targetAisle = WAYPOINTS[seat.aisleNode];
  path.push([seat.standX, targetAisle.z]);
  path.push([seat.standX, seat.standZ]);
  releasePoi(st);
  st.path = simplifyPath(path, st.x, st.z);
  st.returningHome = true;
  st.mode = "walk";
}

function simplifyPath(
  raw: Array<[number, number]>,
  startX: number,
  startZ: number,
): Array<[number, number]> {
  const dedup: Array<[number, number]> = [];
  let lx = startX;
  let lz = startZ;
  for (const [px, pz] of raw) {
    if (Math.hypot(px - lx, pz - lz) > 0.14) {
      dedup.push([px, pz]);
      lx = px;
      lz = pz;
    }
  }
  // 消除同一条水平/垂直走廊上的冗余折返（例如先左走再掉头右走）
  const pts: Array<[number, number]> = [[startX, startZ], ...dedup];
  let changed = true;
  while (changed && pts.length >= 3) {
    changed = false;
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const c = pts[i + 1];
      const sameZ = Math.abs(a[1] - b[1]) < 0.08 && Math.abs(b[1] - c[1]) < 0.08;
      const sameX = Math.abs(a[0] - b[0]) < 0.08 && Math.abs(b[0] - c[0]) < 0.08;
      if (sameZ && (b[0] - a[0]) * (c[0] - b[0]) <= 0) {
        pts.splice(i, 1);
        changed = true;
        break;
      }
      if (sameX && (b[1] - a[1]) * (c[1] - b[1]) <= 0) {
        pts.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return pts.slice(1);
}

function scheduleNextBehavior(st: AgentState, now: number): void {
  if (st.presence === "offline") {
    st.mode = "work";
    setBubble(st, Math.random() < 0.55 ? "Zzz" : "", now, rand(3400, 5600));
    st.until = now + rand(7000, 14000);
    return;
  }

  const limited = st.presence === "limited" || st.presence === "low";
  const roll = Math.random();

  // 出门走动去咖啡吧/沙发/窗边/书架/白板/打印机
  const walkProb = limited ? 0.30 : 0.16;
  const idleProb = limited ? 0.66 : 0.34;

  if (roll < walkProb) {
    const poi = claimFreePoi(st);
    if (poi) {
      const seat = SEATS[st.seat];
      // 起身退到椅后过道侧并转向走廊（同步微旋椅子并侧弧绕过椅背）
      const outHeading = wrapAngle(seat.facing + Math.PI);
      setBubble(st, "", now);
      beginTransition(st, "standup", seat.standX, 0, seat.standZ, outHeading, seat.id);
      return;
    }
  }

  if (roll < idleProb) {
    st.mode = "desk-idle";
    const kinds: DeskIdleKind[] = limited
      ? ["phone", "phone", "daydream", "desk-coffee", "desk-stretch"]
      : ["desk-coffee", "desk-stretch", "phone", "daydream"];
    st.deskIdle = pick(kinds);
    const bubbleMap: Record<DeskIdleKind, string[]> = {
      phone: ["摸鱼中", "刷会儿消息"],
      "desk-coffee": ["咖啡时间", "喝口水"],
      "desk-stretch": ["伸个懒腰", "活动一下"],
      daydream: ["发呆中", "思考中···"],
    };
    setBubble(st, pick(bubbleMap[st.deskIdle]), now, rand(3400, 5800));
    st.until = now + (st.deskIdle === "desk-stretch" ? rand(3200, 4800) : rand(5800, 10500));
    return;
  }

  // 继续认真打字
  st.mode = "work";
  if (Math.random() < 0.18) {
    setBubble(st, st.active ? "随时待命" : pick(["写代码中", "整理文档", "···"]), now, rand(2600, 4200));
  } else {
    setBubble(st, "", now);
  }
  st.until = now + (st.active ? rand(18000, 32000) : rand(9000, 23000));
}

function tickAgentState(st: AgentState, now: number, dt: number, reducedMotion: boolean): void {
  // 气泡自然到期淡出
  if (st.bubble && now >= st.bubbleUntil) {
    st.bubble = "";
  }

  // reduced-motion 或状态变化时立即干净收起彩蛋
  if (st.egg !== null && (reducedMotion || st.presence === "offline" || (st.mode !== "work" && st.mode !== "desk-idle"))) {
    clearAgentEgg(st, now);
  }

  // 离线状态若原本在外出，平滑走回工位趴睡
  if (st.presence === "offline" && st.mode === "away") {
    if (st.targetPoi?.seated) {
      const app = st.targetPoi.approach!;
      beginTransition(st, "standup", app[0], 0, app[1], Math.atan2(app[0] - st.x, app[1] - st.z));
      st.returningHome = true;
    } else {
      startWalkHome(st);
    }
    return;
  }

  const prevHeading = st.heading;

  // 1. 起身过渡（从工位椅子或沙发站起，带侧弧绕过椅背）
  if (st.mode === "standup") {
    st.transT += dt / SIT_TRANSITION_DUR;
    const u = smoothstep(st.transT);
    const arc = Math.sin(u * Math.PI) * st.transArcX;
    st.x = st.transFromX + (st.transToX - st.transFromX) * u + arc;
    st.y = st.transFromY + (st.transToY - st.transFromY) * u;
    st.z = st.transFromZ + (st.transToZ - st.transFromZ) * u;
    st.heading = lerpAngle(st.transFromHeading, st.transToHeading, u);
    st.sitBlend = 1 - u;
    st.walkBlend = Math.max(0, st.walkBlend - dt * 5);
    if (st.transT >= 1) {
      st.x = st.transToX;
      st.y = 0;
      st.z = st.transToZ;
      st.heading = st.transToHeading;
      st.sitBlend = 0;
      st.transChairSeat = -1;
      if (st.returningHome) {
        startWalkHome(st);
      } else if (st.targetPoi) {
        startWalkToPoi(st, st.targetPoi);
      } else {
        startWalkHome(st);
      }
    }
  }
  // 2. 坐下过渡（坐回工位椅子或沙发，带侧弧绕过椅背）
  else if (st.mode === "sitdown") {
    st.transT += dt / SIT_TRANSITION_DUR;
    const u = smoothstep(st.transT);
    const arc = Math.sin(u * Math.PI) * st.transArcX;
    st.x = st.transFromX + (st.transToX - st.transFromX) * u + arc;
    st.y = st.transFromY + (st.transToY - st.transFromY) * u;
    st.z = st.transFromZ + (st.transToZ - st.transFromZ) * u;
    st.heading = lerpAngle(st.transFromHeading, st.transToHeading, u);
    st.sitBlend = u;
    st.walkBlend = Math.max(0, st.walkBlend - dt * 6);
    if (st.transT >= 1) {
      st.x = st.transToX;
      st.y = st.transToY;
      st.z = st.transToZ;
      st.heading = st.transToHeading;
      st.sitBlend = 1;
      st.transChairSeat = -1;
      if (st.returningHome || !st.targetPoi) {
        st.returningHome = false;
        st.mode = "work";
        if (st.presence === "offline") {
          setBubble(st, "Zzz", now, rand(3600, 6200));
          st.until = now + rand(8000, 15000);
        } else {
          setBubble(st, "", now);
          st.until = now + rand(11000, 26000);
        }
      } else {
        const poi = st.targetPoi;
        st.mode = "away";
        st.awayAction = poi.action;
        setBubble(st, pick(poi.bubbles), now, rand(3800, 6500));
        st.until = now + rand(poi.dur[0], poi.dur[1]);
      }
    }
  }
  // 3. 走廊自然行走（连续朝向 + 弧线过弯 + 步幅速度锁定 + 避让）
  else if (st.mode === "walk") {
    st.sitBlend = 0;
    const target = st.path[0];
    if (!target) {
      onWalkArrival(st, now);
    } else {
      let dx = target[0] - st.x;
      let dz = target[1] - st.z;
      let dist = Math.hypot(dx, dz);
      const isLast = st.path.length === 1;

      // 中间点提前切向下一路点，自然走弧线而非直角生硬拐弯
      if (!isLast && dist < WAYPOINT_LOOKAHEAD) {
        st.path.shift();
        const next = st.path[0];
        dx = next[0] - st.x;
        dz = next[1] - st.z;
        dist = Math.hypot(dx, dz);
      }

      if (isLast && dist < 0.08 && st.speed < 0.25) {
        st.x = target[0];
        st.z = target[1];
        st.vx = 0;
        st.vz = 0;
        st.speed = 0;
        st.path.shift();
        onWalkArrival(st, now);
      } else {
        const dirX = dist > 1e-4 ? dx / dist : Math.sin(st.heading);
        const dirZ = dist > 1e-4 ? dz / dist : Math.cos(st.heading);

        // 柔和避让：与附近走动/站立人物保持舒适间距
        let sepX = 0;
        let sepZ = 0;
        for (const other of agentStates.values()) {
          if (other === st) continue;
          if (other.mode === "work" || other.mode === "desk-idle") continue;
          const ox = st.x - other.x;
          const oz = st.z - other.z;
          const od = Math.hypot(ox, oz);
          if (od > 0.01 && od < SEP_RADIUS) {
            const push = (1 - od / SEP_RADIUS);
            // 侧向让行分量 + 柔和分离
            sepX += (ox / od) * push * 0.85 - (oz / od) * push * 0.28;
            sepZ += (oz / od) * push * 0.85 + (ox / od) * push * 0.28;
          }
        }

        const steerX = dirX + sepX * (isLast && dist < 0.55 ? 0.2 : 0.72);
        const steerZ = dirZ + sepZ * (isLast && dist < 0.55 ? 0.2 : 0.72);
        const steerLen = Math.hypot(steerX, steerZ);
        const desiredHeading = steerLen > 1e-4 ? Math.atan2(steerX, steerZ) : st.heading;
        const angleErr = wrapAngle(desiredHeading - st.heading);

        // 平滑连续转向
        st.heading = wrapAngle(st.heading + angleErr * Math.min(1, HEADING_TURN_RATE * dt));

        // 速度规划：转大弯略减速，临近终点平滑减速停稳
        const turnSlow = 0.52 + 0.48 * Math.max(0, Math.cos(angleErr));
        const arriveSlow = isLast ? clamp(dist / 0.78, 0.14, 1) : 1;
        const desiredSpeed = st.maxSpeed * turnSlow * arriveSlow;

        if (desiredSpeed > st.speed) {
          st.speed = Math.min(desiredSpeed, st.speed + WALK_ACCEL * dt);
        } else {
          st.speed = Math.max(desiredSpeed, st.speed - WALK_DECEL * dt);
        }

        // 沿当前朝向推进（保证脚朝前走、绝不侧滑）
        const stepDist = isLast ? Math.min(st.speed * dt, dist) : st.speed * dt;
        st.vx = Math.sin(st.heading) * (stepDist / Math.max(dt, 1e-4));
        st.vz = Math.cos(st.heading) * (stepDist / Math.max(dt, 1e-4));
        st.x = clamp(st.x + Math.sin(st.heading) * stepDist, -ROOM_HALF_X + 0.52, ROOM_HALF_X - 0.52);
        st.z = clamp(st.z + Math.cos(st.heading) * stepDist, -ROOM_HALF_Z + 0.52, ROOM_HALF_Z - 0.52);

        // 步频与实际地面位移严格锁定：stridePhase 增量 = (位移 / 步幅) * 2π
        st.stridePhase += (stepDist / STRIDE_LENGTH) * Math.PI * 2;
        const targetBlend = clamp(st.speed / 0.36, 0, 1);
        st.walkBlend += (targetBlend - st.walkBlend) * Math.min(1, dt * 11);

        if (isLast && dist - stepDist < 0.06) {
          st.x = target[0];
          st.z = target[1];
          st.vx = 0;
          st.vz = 0;
          st.speed = 0;
          st.path.shift();
          onWalkArrival(st, now);
        }
      }
    }
  }
  // 4. 在外停留（咖啡吧/沙发/窗边/书架/白板/打印机）
  else if (st.mode === "away") {
    // 停步后平滑回正站姿与目标朝向
    st.walkBlend = Math.max(0, st.walkBlend - dt * 8);
    settleStridePhase(st, dt);
    if (st.targetPoi) {
      st.heading = lerpAngle(st.heading, st.targetPoi.facing, Math.min(1, dt * 6));
    }
    if (now >= st.until) {
      setBubble(st, "", now);
      if (st.targetPoi?.seated && st.targetPoi.approach) {
        const app = st.targetPoi.approach;
        st.returningHome = true;
        beginTransition(
          st,
          "standup",
          app[0],
          0,
          app[1],
          Math.atan2(app[0] - st.x, app[1] - st.z),
        );
      } else {
        startWalkHome(st);
      }
    }
  }
  // 5. 工位打字或工位小憩
  else {
    st.walkBlend = Math.max(0, st.walkBlend - dt * 8);
    st.sitBlend = Math.min(1, st.sitBlend + dt * 6);
    if (st.egg !== null) {
      if (now >= st.eggEndAt) {
        clearAgentEgg(st, now);
      } else {
        // 彩蛋播放期间锁住当前角色其他行为切换
        st.until = Math.max(st.until, st.eggEndAt + 1200);
        if (st.egg === "spin") {
          const totalDur = Math.max(1, st.eggEndAt - st.eggStartAt);
          const u = clamp((now - st.eggStartAt) / totalDur, 0, 1);
          const env = Math.sin(u * Math.PI);
          const ramp = smoothstep(Math.min(u / 0.16, (1 - u) / 0.16));
          st.eggSpinAngle =
            Math.sin(u * Math.PI * 2 * st.eggSpinCycles) *
            (0.35 + 0.65 * env) *
            ramp *
            st.eggSpinDir *
            THREE.MathUtils.degToRad(24);
        } else {
          st.eggSpinAngle = 0;
        }
      }
    } else {
      st.eggSpinAngle = 0;
      if (!reducedMotion) {
        tryStartEasterEgg(st, now);
      }
      if (st.egg === null && now >= st.until) {
        scheduleNextBehavior(st, now);
      }
    }
  }

  // 头部轻微转向滞后（角速度阻尼跟随）
  const rawHeadingVel = wrapAngle(st.heading - prevHeading) / Math.max(dt, 1e-4);
  st.headingVel += (rawHeadingVel - st.headingVel) * Math.min(1, dt * 10);
  const targetLag = clamp(-st.headingVel * 0.12, -0.34, 0.34);
  st.headLag += (targetLag - st.headLag) * Math.min(1, dt * 8);

  // 自然眨眼定时器
  if (now > st.blinkAt + st.blinkDur) {
    st.blinkAt = now + rand(2400, 6200);
    st.blinkDur = rand(110, 160);
  }
}

function settleStridePhase(st: AgentState, dt: number): void {
  // 停步时把相位柔和收束到最近的 0 或 π，避免回落 idle 跳变
  const nearest = Math.round(st.stridePhase / Math.PI) * Math.PI;
  st.stridePhase += (nearest - st.stridePhase) * Math.min(1, dt * 9);
}

function onWalkArrival(st: AgentState, now: number): void {
  if (st.returningHome) {
    const seat = SEATS[st.seat];
    beginTransition(st, "sitdown", seat.seatX, WORK_SEAT_Y, seat.seatZ, seat.facing, seat.id);
    return;
  }
  const poi = st.targetPoi;
  if (!poi) {
    startWalkHome(st);
    return;
  }
  if (poi.seated) {
    beginTransition(st, "sitdown", poi.x, poi.seatY ?? 0.16, poi.z, poi.facing);
  } else {
    st.mode = "away";
    st.awayAction = poi.action;
    setBubble(st, pick(poi.bubbles), now, rand(3800, 6500));
    st.until = now + rand(poi.dur[0], poi.dur[1]);
  }
}

function ensureAgentState(agent: OfficeAgentInput, seatIdx: number, now: number): AgentState {
  let st = agentStates.get(agent.key);
  if (!st) {
    const s = SEATS[seatIdx];
    st = {
      key: agent.key,
      seat: seatIdx,
      x: s.seatX,
      y: WORK_SEAT_Y,
      z: s.seatZ,
      vx: 0,
      vz: 0,
      speed: 0,
      maxSpeed: BASE_WALK_SPEED * rand(0.92, 1.09),
      heading: s.facing,
      headingVel: 0,
      headLag: 0,
      stridePhase: rand(0, Math.PI * 2),
      walkBlend: 0,
      sitBlend: 1,
      mode: "work",
      deskIdle: "phone",
      awayAction: "coffee",
      poiId: null,
      targetPoi: null,
      returningHome: false,
      path: [],
      transT: 0,
      transFromX: s.seatX,
      transFromY: WORK_SEAT_Y,
      transFromZ: s.seatZ,
      transFromHeading: s.facing,
      transToX: s.seatX,
      transToY: WORK_SEAT_Y,
      transToZ: s.seatZ,
      transToHeading: s.facing,
      transArcX: 0,
      transChairSeat: -1,
      // 去同步化随机首次决策时间，让开场几秒内陆续有人自然活动
      until: now + rand(2200, 21000),
      phase: rand(0, 100),
      typingBurstPhase: rand(0, 50),
      blinkAt: now + rand(1200, 5500),
      blinkDur: 130,
      bubble: agent.presence === "offline" && Math.random() < 0.5 ? "Zzz" : "",
      bubbleUntil: agent.presence === "offline" ? now + rand(3000, 7000) : 0,
      presence: agent.presence,
      active: agent.active,
      egg: null,
      eggStartAt: 0,
      eggEndAt: 0,
      eggNextAt: now + rand(EGG_INITIAL_DELAY_RANGE[0], EGG_INITIAL_DELAY_RANGE[1]),
      eggSnackStyle: hashKey(agent.key, 19) % 2,
      eggSpinCycles: 2,
      eggSpinDir: 1,
      eggPeekDir: 1,
      eggSpinAngle: 0,
    };
    agentStates.set(agent.key, st);
  } else {
    if (st.seat !== seatIdx) {
      st.seat = seatIdx;
      if (st.mode === "work" || st.mode === "desk-idle") {
        seatDirectly(st, now);
      }
    }
    const wasOffline = st.presence === "offline";
    st.presence = agent.presence;
    st.active = agent.active;
    if (wasOffline && agent.presence !== "offline" && st.mode === "work") {
      setBubble(st, "", now);
      st.until = Math.min(st.until, now + rand(4000, 12000));
    }
  }
  return st;
}

// ---------- 程序化 CanvasTexture 生成器 ----------
function makeWoodFloorTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 1024;
  const ctx = c.getContext("2d")!;

  ctx.fillStyle = "#C89B6A";
  ctx.fillRect(0, 0, 1024, 1024);

  const plankRows = 16;
  const plankH = 1024 / plankRows;
  const palette = ["#C99A68", "#D1A575", "#BE8E5B", "#CC9F6E", "#C49563", "#D5AC7D"];

  // 确定性伪随机，保证纹理干净协调
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let r = 0; r < plankRows; r++) {
    const y = r * plankH;
    const offset = Math.floor(nextRand() * 340);
    const segW = 256;
    for (let sx = -segW; sx < 1024 + segW; sx += segW) {
      const x = sx + offset;
      const tone = palette[Math.floor(nextRand() * palette.length)];
      ctx.fillStyle = tone;
      ctx.fillRect(x, y, segW, plankH);

      // 柔和木纹条纹
      for (let g = 0; g < 9; g++) {
        const gy = y + nextRand() * plankH;
        const gh = 1.5 + nextRand() * 3.5;
        ctx.fillStyle = nextRand() > 0.5
          ? "rgba(255, 236, 205, 0.085)"
          : "rgba(130, 84, 42, 0.075)";
        ctx.fillRect(x, gy, segW, gh);
      }

      // 柔和竖向拼接缝
      ctx.fillStyle = "rgba(122, 80, 42, 0.24)";
      ctx.fillRect(x, y, 2, plankH);
      ctx.fillStyle = "rgba(255, 240, 214, 0.14)";
      ctx.fillRect(x + 2, y, 1.5, plankH);
    }

    // 横向板缝
    ctx.fillStyle = "rgba(118, 76, 38, 0.28)";
    ctx.fillRect(0, y, 1024, 2.2);
    ctx.fillStyle = "rgba(255, 242, 220, 0.15)";
    ctx.fillRect(0, y + 2.2, 1024, 1.4);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3.2, 2.6);
  tex.anisotropy = 4;
  return tex;
}

function makePlasterWallTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext("2d")!;
  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, "#F1E7D5");
  grad.addColorStop(0.7, "#EBDEC8");
  grad.addColorStop(1, "#DFCEB3");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  // 极其细腻的暖色粉刷质感
  let seed = 4219;
  const nextRand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 1600; i++) {
    const x = nextRand() * 512;
    const y = nextRand() * 512;
    const r = 1 + nextRand() * 2.8;
    ctx.fillStyle = nextRand() > 0.5
      ? "rgba(255, 250, 240, 0.08)"
      : "rgba(182, 158, 128, 0.05)";
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function makeCodeScreenTexture(variant: number): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 160;
  const ctx = c.getContext("2d")!;

  const themes = [
    // 0: 深青夜蓝 IDE
    { bg0: "#102833", bg1: "#163846", side: "#0D2029", top: "#193D4D", bar: "#3AD2DE", active: "#4EDAE4", cols: ["#5EF2F2", "#9BF6FF", "#76E5C6", "#FFD78A", "#FF9E8A", "#B8F2FF"] },
    // 1: 深青翠绿 IDE（略亮）
    { bg0: "#132E2D", bg1: "#1B423F", side: "#0E2423", top: "#1E4946", bar: "#58DDA8", active: "#6CE8B6", cols: ["#7CF0C2", "#B5F5DC", "#FFD584", "#8CD9FF", "#FFA98E", "#D6F8E8"] },
    // 2: 暖咖暗色 IDE（暖调差异）
    { bg0: "#241E22", bg1: "#332A2E", side: "#1C171B", top: "#3A3035", bar: "#E59A62", active: "#F2B47E", cols: ["#FFD49A", "#F6A58A", "#9EE0C8", "#F4DFB6", "#C8B8F4", "#8FD8E8"] },
    // 3: 柔靛蓝 IDE
    { bg0: "#162438", bg1: "#1F334E", side: "#111C2D", top: "#243B59", bar: "#6CB2F0", active: "#87C5FA", cols: ["#8FD0FF", "#C4B8FF", "#7FE3C4", "#FFD88A", "#FFA69E", "#D8ECFF"] },
    // 4: 浅暖羊皮纸文档/看板视图（低对比不刺眼）
    { bg0: "#E8DFCF", bg1: "#DED3BF", side: "#D4C7B0", top: "#CFC1A8", bar: "#C87A5A", active: "#C87A5A", cols: ["#5A7B8C", "#B86B4E", "#5C8A6D", "#8B7458", "#6C7AA0", "#A68A56"] },
    // 5: 深海松绿终端视图
    { bg0: "#10262A", bg1: "#17373B", side: "#0C1D20", top: "#1C4145", bar: "#4ECAC0", active: "#6BE0D6", cols: ["#6DF0E2", "#A4F0B6", "#FFE094", "#86D4F4", "#FFB094", "#C8F4EE"] },
  ];
  const th = themes[variant % themes.length];

  const bg = ctx.createLinearGradient(0, 0, 256, 160);
  bg.addColorStop(0, th.bg0);
  bg.addColorStop(1, th.bg1);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 256, 160);

  // 左侧文件栏
  ctx.fillStyle = th.side;
  ctx.fillRect(0, 0, 46, 160);
  // 顶部 tab 栏
  ctx.fillStyle = th.top;
  ctx.fillRect(0, 0, 256, 18);
  // 三个小圆点
  ["#F08074", "#F4C96B", "#6ED4A0"].forEach((col, i) => {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(10 + i * 9, 9, 2.7, 0, Math.PI * 2);
    ctx.fill();
  });

  // 侧边栏条目
  const isLight = variant % themes.length === 4;
  for (let i = 0; i < 7; i++) {
    ctx.fillStyle = i === (variant % 4) + 1
      ? th.active
      : isLight ? "rgba(92, 76, 58, 0.30)" : "rgba(185, 224, 236, 0.34)";
    ctx.fillRect(8, 28 + i * 15, 22 + ((i * 11 + variant * 7) % 14), 5);
  }

  let seed = 901 + variant * 137;
  const nextRand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  if (isLight) {
    // 温暖文档/卡片看板视图
    for (let card = 0; card < 3; card++) {
      const cx = 56 + card * 63;
      ctx.fillStyle = "rgba(255, 251, 242, 0.72)";
      ctx.beginPath();
      ctx.roundRect(cx, 28, 56, 112, 6);
      ctx.fill();
      ctx.fillStyle = th.cols[card];
      ctx.fillRect(cx + 6, 36, 32, 6);
      for (let r = 0; r < 5; r++) {
        ctx.fillStyle = r === 2 ? th.cols[(card + 2) % th.cols.length] : "rgba(110, 96, 78, 0.35)";
        ctx.beginPath();
        ctx.roundRect(cx + 6, 52 + r * 16, 26 + Math.floor(nextRand() * 18), 7, 3);
        ctx.fill();
      }
    }
  } else {
    // 程序化代码行
    for (let row = 0; row < 11; row++) {
      const y = 27 + row * 11;
      const indent = (row % 4 === 0 ? 0 : row % 4 === 3 ? 1 : 1 + Math.floor(nextRand() * 2)) * 12;
      let cx = 56 + indent;
      const tokens = 2 + Math.floor(nextRand() * 4);
      for (let t = 0; t < tokens && cx < 236; t++) {
        const w = 14 + Math.floor(nextRand() * 40);
        ctx.fillStyle = th.cols[Math.floor(nextRand() * th.cols.length)];
        ctx.globalAlpha = 0.86;
        ctx.beginPath();
        ctx.roundRect(cx, y, Math.min(w, 240 - cx), 5.5, 2.5);
        ctx.fill();
        cx += w + 6;
      }
    }
    ctx.globalAlpha = 1;
  }

  // 底部小高亮状态条
  ctx.fillStyle = th.bar;
  ctx.fillRect(0, 151, 256, 9);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeWindowSkyTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 768;
  c.height = 512;
  const ctx = c.getContext("2d")!;

  // 淡蓝柔和渐变天（低对比不抢室内，浅色模式下依然清晰可读远景层次）
  const g = ctx.createLinearGradient(0, 0, 120, 512);
  g.addColorStop(0, "#63ADF0");
  g.addColorStop(0.38, "#94CCF8");
  g.addColorStop(0.72, "#C4E4FC");
  g.addColorStop(1, "#E4F1F6");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 768, 512);

  // 柔和太阳光晕（略收敛亮度，避免洗淡云朵与远景楼宇）
  const glow = ctx.createRadialGradient(210, 122, 16, 230, 150, 280);
  glow.addColorStop(0, "rgba(255, 253, 244, 0.56)");
  glow.addColorStop(0.42, "rgba(218, 240, 255, 0.24)");
  glow.addColorStop(1, "rgba(176, 220, 255, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 768, 512);

  // 几朵圆润蓬松白云（柔和半透明）
  const drawCloud = (cx: number, cy: number, s: number, alpha: number) => {
    ctx.save();
    ctx.fillStyle = `rgba(255, 253, 249, ${alpha})`;
    const puffs = [
      [-48, 8, 28], [-20, -6, 36], [16, -10, 40], [50, 4, 30], [74, 14, 22], [-70, 16, 20],
    ];
    ctx.beginPath();
    for (const [px, py, r] of puffs) {
      ctx.moveTo(cx + px * s + r * s, cy + py * s);
      ctx.arc(cx + px * s, cy + py * s, r * s, 0, Math.PI * 2);
    }
    ctx.fill();
    // 淡蓝云底阴影，增强浅色模式层次
    ctx.fillStyle = `rgba(156, 192, 224, ${alpha * 0.36})`;
    ctx.beginPath();
    ctx.ellipse(cx + 2 * s, cy + 24 * s, 72 * s, 12 * s, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };
  drawCloud(150, 118, 0.92, 0.88);
  drawCloud(445, 92, 1.05, 0.84);
  drawCloud(640, 158, 0.76, 0.80);
  drawCloud(310, 182, 0.62, 0.68);

  // 远处淡色楼宇剪影（远景层：低对比蓝灰-柔紫雾感）
  const farBuildings = [
    [16, 260, 62, 252], [86, 230, 74, 282], [172, 272, 58, 240],
    [248, 242, 82, 270], [344, 216, 68, 296], [428, 254, 78, 258],
    [522, 228, 66, 284], [602, 264, 72, 248], [686, 238, 76, 274],
  ];
  ctx.fillStyle = "rgba(156, 184, 212, 0.68)";
  for (const [bx, by, bw, bh] of farBuildings) {
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, [6, 6, 0, 0]);
    ctx.fill();
  }

  // 中远景楼宇（略暖米蓝灰，柔和低对比小窗点）
  const midBuildings = [
    [42, 304, 72, 208, "#9FB5CA"],
    [138, 282, 84, 230, "#ACBFCE"],
    [262, 312, 76, 200, "#9DB4C9"],
    [378, 276, 92, 236, "#AFC1D0"],
    [504, 300, 82, 212, "#A0B6CA"],
    [622, 288, 96, 224, "#A8BCCB"],
  ] as const;
  for (const [bx, by, bw, bh, col] of midBuildings) {
    ctx.fillStyle = col;
    ctx.globalAlpha = 0.76;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, [7, 7, 0, 0]);
    ctx.fill();
    // 淡淡的小窗格
    ctx.fillStyle = "rgba(255, 250, 240, 0.44)";
    for (let wy = by + 16; wy < 415; wy += 22) {
      for (let wx = bx + 12; wx < bx + bw - 14; wx += 18) {
        ctx.fillRect(wx, wy, 9, 12);
      }
    }
  }
  ctx.globalAlpha = 1;

  // 远景柔雾过渡层（压低建筑对比度，保持空气透视）
  const haze = ctx.createLinearGradient(0, 260, 0, 460);
  haze.addColorStop(0, "rgba(218, 236, 250, 0)");
  haze.addColorStop(0.65, "rgba(222, 238, 246, 0.24)");
  haze.addColorStop(1, "rgba(226, 238, 234, 0.36)");
  ctx.fillStyle = haze;
  ctx.fillRect(0, 260, 768, 252);

  // 窗外下沿圆润树冠层（柔和低饱和青绿层次）
  const backTrees = [
    [35, 442, 54], [115, 434, 62], [202, 446, 56], [292, 432, 66],
    [388, 442, 58], [478, 430, 64], [568, 444, 58], [660, 434, 66], [742, 446, 54],
  ];
  ctx.fillStyle = "rgba(132, 174, 146, 0.82)";
  for (const [tx, ty, tr] of backTrees) {
    ctx.beginPath();
    ctx.arc(tx, ty, tr, 0, Math.PI * 2);
    ctx.fill();
  }
  const frontTrees = [
    [0, 474, 58], [76, 466, 52], [160, 478, 58], [248, 464, 54],
    [336, 476, 60], [428, 466, 52], [516, 478, 58], [608, 464, 56], [702, 474, 60],
  ];
  ctx.fillStyle = "rgba(108, 152, 122, 0.88)";
  for (const [tx, ty, tr] of frontTrees) {
    ctx.beginPath();
    ctx.arc(tx, ty, tr, 0, Math.PI * 2);
    ctx.fill();
  }
  // 树冠顶部淡暖高光弧
  ctx.fillStyle = "rgba(170, 206, 162, 0.48)";
  for (const [tx, ty, tr] of frontTrees) {
    ctx.beginPath();
    ctx.arc(tx - 6, ty - tr * 0.24, tr * 0.62, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeWhiteboardTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#FAF7F0";
  ctx.fillRect(0, 0, 512, 256);

  // 柔和流程框图
  const boxes = [
    { x: 42, y: 44, w: 94, h: 48, col: "#5AA9B8" },
    { x: 186, y: 36, w: 108, h: 52, col: "#D97A57" },
    { x: 342, y: 50, w: 112, h: 46, col: "#6BA878" },
    { x: 118, y: 144, w: 120, h: 52, col: "#7A8FC2" },
    { x: 292, y: 146, w: 110, h: 48, col: "#D9A44B" },
  ];
  ctx.lineWidth = 4;
  ctx.strokeStyle = "#8A8278";
  ctx.beginPath();
  ctx.moveTo(136, 68);
  ctx.lineTo(186, 62);
  ctx.moveTo(294, 64);
  ctx.lineTo(342, 72);
  ctx.moveTo(230, 88);
  ctx.lineTo(186, 144);
  ctx.moveTo(238, 170);
  ctx.lineTo(292, 170);
  ctx.stroke();

  for (const b of boxes) {
    ctx.strokeStyle = b.col;
    ctx.fillStyle = b.col + "22";
    ctx.beginPath();
    ctx.roundRect(b.x, b.y, b.w, b.h, 12);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = b.col;
    ctx.fillRect(b.x + 14, b.y + 16, b.w - 28, 6);
    ctx.globalAlpha = 0.55;
    ctx.fillRect(b.x + 14, b.y + 29, b.w - 42, 5);
    ctx.globalAlpha = 1;
  }

  // 右下角彩色小便签
  const notes = [
    { x: 426, y: 142, col: "#FDE28A", rot: -0.07 },
    { x: 454, y: 174, col: "#F8B4AA", rot: 0.08 },
    { x: 420, y: 186, col: "#AEE7CC", rot: 0.04 },
  ];
  for (const n of notes) {
    ctx.save();
    ctx.translate(n.x, n.y);
    ctx.rotate(n.rot);
    ctx.fillStyle = n.col;
    ctx.fillRect(-16, -16, 32, 32);
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makePosterTexture(kind: number): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 320;
  const ctx = c.getContext("2d")!;

  if (kind === 0) {
    // 暖日落山丘极简海报
    ctx.fillStyle = "#F5E6CE";
    ctx.fillRect(0, 0, 256, 320);
    ctx.fillStyle = "#E47A58";
    ctx.beginPath();
    ctx.arc(146, 118, 52, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#C78D60";
    ctx.beginPath();
    ctx.moveTo(0, 240);
    ctx.quadraticCurveTo(90, 165, 195, 225);
    ctx.lineTo(256, 200);
    ctx.lineTo(256, 320);
    ctx.lineTo(0, 320);
    ctx.fill();
    ctx.fillStyle = "#6B8B74";
    ctx.beginPath();
    ctx.moveTo(0, 265);
    ctx.quadraticCurveTo(130, 210, 256, 260);
    ctx.lineTo(256, 320);
    ctx.lineTo(0, 320);
    ctx.fill();
  } else if (kind === 1) {
    // 植物叶片暖海报
    ctx.fillStyle = "#EFE6D6";
    ctx.fillRect(0, 0, 256, 320);
    ctx.fillStyle = "#DDE8DB";
    ctx.beginPath();
    ctx.roundRect(24, 24, 208, 272, 90);
    ctx.fill();
    ctx.strokeStyle = "#5C8361";
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(128, 268);
    ctx.quadraticCurveTo(122, 160, 134, 72);
    ctx.stroke();
    ctx.fillStyle = "#6B986C";
    const leaves = [
      [126, 210, -0.7], [132, 188, 0.7], [126, 152, -0.65],
      [133, 132, 0.65], [130, 96, -0.4],
    ];
    for (const [lx, ly, ang] of leaves) {
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(ang);
      ctx.beginPath();
      ctx.ellipse(26, 0, 32, 15, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  } else if (kind === 2) {
    // Muse 极简可爱插画海报
    ctx.fillStyle = "#F4ECE0";
    ctx.fillRect(0, 0, 256, 320);
    ctx.fillStyle = "#9AC6E5";
    ctx.beginPath();
    ctx.arc(128, 154, 84, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#F8EFE0";
    ctx.beginPath();
    ctx.arc(128, 162, 56, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#FFE0C7";
    ctx.beginPath();
    ctx.arc(128, 166, 38, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#2E241E";
    ctx.beginPath();
    ctx.arc(114, 163, 5, 0, Math.PI * 2);
    ctx.arc(142, 163, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#F5A2A2";
    ctx.beginPath();
    ctx.arc(105, 174, 7, 0, Math.PI * 2);
    ctx.arc(151, 174, 7, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 3) {
    // 暖咖咖啡杯手绘风海报
    ctx.fillStyle = "#F3E8D6";
    ctx.fillRect(0, 0, 256, 320);
    ctx.fillStyle = "#E8D5BC";
    ctx.beginPath();
    ctx.roundRect(22, 22, 212, 276, 18);
    ctx.fill();
    // 咖啡热气弧线
    ctx.strokeStyle = "#C9936B";
    ctx.lineWidth = 6;
    ctx.lineCap = "round";
    for (const sx of [104, 128, 152]) {
      ctx.beginPath();
      ctx.moveTo(sx, 128);
      ctx.quadraticCurveTo(sx - 10, 102, sx + 4, 80);
      ctx.stroke();
    }
    // 咖啡杯体与手柄
    ctx.fillStyle = "#D47353";
    ctx.beginPath();
    ctx.roundRect(74, 148, 100, 86, [8, 8, 34, 34]);
    ctx.fill();
    ctx.strokeStyle = "#D47353";
    ctx.lineWidth = 11;
    ctx.beginPath();
    ctx.arc(176, 186, 22, -Math.PI * 0.45, Math.PI * 0.45);
    ctx.stroke();
    // 杯托
    ctx.fillStyle = "#6F8E7A";
    ctx.beginPath();
    ctx.roundRect(56, 236, 144, 16, 8);
    ctx.fill();
    // 底部极简线条装饰
    ctx.fillStyle = "#A48464";
    ctx.fillRect(78, 268, 100, 6);
  } else {
    // 暖几何拱门与弯月海报
    ctx.fillStyle = "#EFE4D2";
    ctx.fillRect(0, 0, 256, 320);
    // 大拱门
    ctx.fillStyle = "#D9926E";
    ctx.beginPath();
    ctx.arc(128, 134, 78, Math.PI, 0);
    ctx.lineTo(206, 278);
    ctx.lineTo(50, 278);
    ctx.closePath();
    ctx.fill();
    // 内拱门
    ctx.fillStyle = "#F5ECE0";
    ctx.beginPath();
    ctx.arc(128, 160, 48, Math.PI, 0);
    ctx.lineTo(176, 278);
    ctx.lineTo(80, 278);
    ctx.closePath();
    ctx.fill();
    // 青绿小丘 + 暖黄圆日
    ctx.fillStyle = "#7EA089";
    ctx.beginPath();
    ctx.arc(128, 278, 52, Math.PI, 0);
    ctx.fill();
    ctx.fillStyle = "#E9B957";
    ctx.beginPath();
    ctx.arc(154, 114, 24, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeRugTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#ECDFCA";
  ctx.fillRect(0, 0, 512, 512);

  // 柔和编织纵横肌理
  for (let y = 0; y < 512; y += 6) {
    ctx.fillStyle = y % 12 === 0 ? "rgba(176, 138, 96, 0.13)" : "rgba(255, 250, 242, 0.16)";
    ctx.fillRect(0, y, 512, 3);
  }
  for (let x = 0; x < 512; x += 14) {
    ctx.fillStyle = "rgba(166, 128, 88, 0.05)";
    ctx.fillRect(x, 0, 2, 512);
  }

  // 外圈细米棕边 + 暖陶土色宽边框 + 灰绿内细框
  ctx.strokeStyle = "#C3A482";
  ctx.lineWidth = 6;
  ctx.strokeRect(12, 12, 488, 488);

  ctx.strokeStyle = "#CF7E5D";
  ctx.lineWidth = 22;
  ctx.strokeRect(32, 32, 448, 448);

  // 边框上精致几何点菱纹样
  ctx.fillStyle = "#F4E8D4";
  for (let p = 52; p <= 460; p += 34) {
    for (const [dx, dy] of [[p, 32], [p, 480], [32, p], [480, p]]) {
      ctx.beginPath();
      ctx.moveTo(dx, dy - 6);
      ctx.lineTo(dx + 6, dy);
      ctx.lineTo(dx, dy + 6);
      ctx.lineTo(dx - 6, dy);
      ctx.closePath();
      ctx.fill();
    }
  }

  ctx.strokeStyle = "#7D9E90";
  ctx.lineWidth = 7;
  ctx.strokeRect(58, 58, 396, 396);

  // 内框虚线细节
  ctx.save();
  ctx.setLineDash([8, 8]);
  ctx.strokeStyle = "rgba(201, 130, 94, 0.55)";
  ctx.lineWidth = 3;
  ctx.strokeRect(74, 74, 364, 364);
  ctx.restore();

  // 中央几何菱形编织纹样（3x3 错落小菱）
  ctx.strokeStyle = "rgba(196, 118, 86, 0.36)";
  ctx.lineWidth = 4.5;
  for (let row = -1; row <= 1; row++) {
    for (let i = 0; i < 3; i++) {
      const cx = 136 + i * 120;
      const cy = 256 + row * 104;
      const r = row === 0 ? 40 : 26;
      ctx.beginPath();
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx + r * 0.85, cy);
      ctx.lineTo(cx, cy + r);
      ctx.lineTo(cx - r * 0.85, cy);
      ctx.closePath();
      ctx.stroke();
      ctx.fillStyle = row === 0 ? "rgba(125, 158, 144, 0.24)" : "rgba(229, 180, 94, 0.22)";
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.22, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeContactShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(64, 64, 8, 64, 64, 60);
  g.addColorStop(0, "rgba(56, 38, 24, 0.44)");
  g.addColorStop(0.55, "rgba(56, 38, 24, 0.18)");
  g.addColorStop(1, "rgba(56, 38, 24, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

function makeWindowFloorLightTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext("2d")!;
  // 斜向落地的柔光斑：近窗微暖白日光过渡到清透柔蓝，边缘羽化不生硬
  const grad = ctx.createLinearGradient(0, 0, 512, 72);
  grad.addColorStop(0, "rgba(228, 244, 255, 0.62)");
  grad.addColorStop(0.28, "rgba(196, 232, 255, 0.46)");
  grad.addColorStop(0.62, "rgba(216, 234, 245, 0.22)");
  grad.addColorStop(1, "rgba(230, 236, 240, 0)");
  ctx.fillStyle = grad;

  const panes = [
    [12, 28, 488, 134],
    [12, 184, 488, 134],
    [12, 340, 488, 134],
  ];
  ctx.save();
  ctx.filter = "blur(5px)";
  for (const [x, y, w, h] of panes) {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + w, y + 36);
    ctx.lineTo(x + w, y + h + 36);
    ctx.lineTo(x, y + h);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeWarmHaloTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(64, 64, 3, 64, 64, 62);
  g.addColorStop(0, "rgba(255, 236, 188, 0.92)");
  g.addColorStop(0.28, "rgba(255, 204, 122, 0.48)");
  g.addColorStop(0.64, "rgba(255, 178, 92, 0.14)");
  g.addColorStop(1, "rgba(255, 170, 80, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeMagazineTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 160;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#F5ECDC";
  ctx.fillRect(0, 0, 128, 160);
  ctx.fillStyle = "#5B9E96";
  ctx.fillRect(10, 10, 108, 22);
  ctx.fillStyle = "#F6EFE2";
  ctx.fillRect(18, 17, 68, 7);
  ctx.fillStyle = "#E08B63";
  ctx.beginPath();
  ctx.roundRect(14, 42, 100, 68, 8);
  ctx.fill();
  ctx.fillStyle = "#F4CF74";
  ctx.beginPath();
  ctx.arc(82, 72, 18, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#7C6E5E";
  ctx.fillRect(14, 120, 88, 6);
  ctx.fillStyle = "#A99B89";
  ctx.fillRect(14, 132, 64, 5);
  ctx.fillRect(14, 142, 76, 5);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeSunShaftTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  const g = ctx.createLinearGradient(0, 0, 256, 0);
  g.addColorStop(0, "rgba(170, 222, 255, 0.42)");
  g.addColorStop(0.45, "rgba(196, 234, 255, 0.16)");
  g.addColorStop(1, "rgba(210, 240, 255, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 16, 256, 224);
  // 柔和边缘淡出
  const v = ctx.createLinearGradient(0, 0, 0, 256);
  v.addColorStop(0, "rgba(0,0,0,1)");
  v.addColorStop(0.18, "rgba(0,0,0,0)");
  v.addColorStop(0.82, "rgba(0,0,0,0)");
  v.addColorStop(1, "rgba(0,0,0,1)");
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeSoftDotTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0, "rgba(255, 248, 230, 0.95)");
  g.addColorStop(0.45, "rgba(255, 244, 215, 0.38)");
  g.addColorStop(1, "rgba(255, 244, 215, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

function makeKeyboardTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 192;
  c.height = 72;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#EDE4D6";
  ctx.fillRect(0, 0, 192, 72);
  for (let row = 0; row < 4; row++) {
    const y = 7 + row * 15;
    const cols = row === 3 ? 7 : 12;
    let x = 7;
    for (let col = 0; col < cols; col++) {
      const w = row === 3 && col === 3 ? 66 : 12;
      ctx.fillStyle = row === 0 && col === 0
        ? "#E47A5E"
        : row === 2 && col === cols - 1
          ? "#7AA899"
          : "#FAF6EE";
      ctx.beginPath();
      ctx.roundRect(x, y, w, 11, 2.5);
      ctx.fill();
      x += w + 3;
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ---------- Muse 3D 程序化模型库（共享几何与材质） ----------
interface MusePalette {
  hood: number;
  hoodOffline: number;
  pocket: number;
  accent: number;
}

const MUSE_PALETTES: readonly MusePalette[] = [
  // 0: 奶油原版
  { hood: 0xf6ecd8, hoodOffline: 0xc8c0b4, pocket: 0xebd9be, accent: 0xdcb889 },
  // 1: 粉兜帽 + 大蝴蝶结
  { hood: 0xf2b5c4, hoodOffline: 0xc2aeb4, pocket: 0xe89eb0, accent: 0xe26885 },
  // 2: 蓝兜帽 + 耳机
  { hood: 0x9ec4e8, hoodOffline: 0xa4b4c4, pocket: 0x89b3dc, accent: 0x455870 },
  // 3: 薄荷绿兜帽 + 圆眼镜
  { hood: 0xa6d8c0, hoodOffline: 0xa8bab1, pocket: 0x8dc9ad, accent: 0x8d5e3c },
  // 4: 薰衣草紫兜帽 + 星星发夹
  { hood: 0xc8b5e8, hoodOffline: 0xb4adc2, pocket: 0xb59ede, accent: 0xf5c84b },
];

interface MuseSharedAssets {
  bodyGeo: THREE.BufferGeometry;
  pocketGeo: THREE.BufferGeometry;
  armGeo: THREE.BufferGeometry;
  handGeo: THREE.BufferGeometry;
  legGeo: THREE.BufferGeometry;
  shoeGeo: THREE.BufferGeometry;
  shoeCapGeo: THREE.BufferGeometry;
  shoeSoleGeo: THREE.BufferGeometry;
  hoodGeo: THREE.BufferGeometry;
  hoodRimGeo: THREE.BufferGeometry;
  hoodFurGeo: THREE.BufferGeometry;
  faceGeo: THREE.BufferGeometry;
  eyeGeo: THREE.BufferGeometry;
  eyeHighlightGeo: THREE.BufferGeometry;
  blushGeo: THREE.BufferGeometry;
  mouthGeo: THREE.BufferGeometry;
  bowLoopGeo: THREE.BufferGeometry;
  bowKnotGeo: THREE.BufferGeometry;
  bowTailGeo: THREE.BufferGeometry;
  headbandGeo: THREE.BufferGeometry;
  earcupGeo: THREE.BufferGeometry;
  earcupTrimGeo: THREE.BufferGeometry;
  glassesRingGeo: THREE.BufferGeometry;
  glassesBridgeGeo: THREE.BufferGeometry;
  glassesLensGeo: THREE.BufferGeometry;
  starGeo: THREE.BufferGeometry;
  mugGeo: THREE.BufferGeometry;
  mugHandleGeo: THREE.BufferGeometry;
  phoneGeo: THREE.BufferGeometry;
  phoneScreenGeo: THREE.BufferGeometry;
  snackBagGeo: THREE.BufferGeometry;
  snackCrimpGeo: THREE.BufferGeometry;
  snackStripeGeo: THREE.BufferGeometry;
  snackBadgeGeo: THREE.BufferGeometry;
  snackBoxGeo: THREE.BufferGeometry;
  snackBoxBandGeo: THREE.BufferGeometry;
  chipGeo: THREE.BufferGeometry;
  shadowGeo: THREE.BufferGeometry;
  hoverRingGeo: THREE.BufferGeometry;
  hitGeo: THREE.BufferGeometry;

  bodyMat: THREE.MeshStandardMaterial;
  bodyOfflineMat: THREE.MeshStandardMaterial;
  faceMat: THREE.MeshStandardMaterial;
  faceOfflineMat: THREE.MeshStandardMaterial;
  eyeMat: THREE.MeshStandardMaterial;
  eyeHighlightMat: THREE.MeshBasicMaterial;
  blushMat: THREE.MeshStandardMaterial;
  mouthMat: THREE.MeshStandardMaterial;
  shoeMat: THREE.MeshStandardMaterial;
  shoeTrimMat: THREE.MeshStandardMaterial;
  hoodFurMat: THREE.MeshStandardMaterial;
  hoodFurOfflineMat: THREE.MeshStandardMaterial;
  mugMat: THREE.MeshStandardMaterial;
  phoneMat: THREE.MeshStandardMaterial;
  phoneScreenMat: THREE.MeshStandardMaterial;
  snackBagMat: THREE.MeshStandardMaterial;
  snackBagStripeMat: THREE.MeshStandardMaterial;
  snackCrimpMat: THREE.MeshStandardMaterial;
  snackBoxMat: THREE.MeshStandardMaterial;
  snackBoxBandMat: THREE.MeshStandardMaterial;
  chipMat: THREE.MeshStandardMaterial;
  shadowMat: THREE.MeshBasicMaterial;
  hoverRingMat: THREE.MeshBasicMaterial;
  hitMat: THREE.MeshBasicMaterial;

  hoodMats: THREE.MeshStandardMaterial[];
  hoodOfflineMats: THREE.MeshStandardMaterial[];
  pocketMats: THREE.MeshStandardMaterial[];
  accentMats: THREE.MeshStandardMaterial[];
  headphonePadMat: THREE.MeshStandardMaterial;
  glassesLensMat: THREE.MeshStandardMaterial;
}

function createStarGeometry(outerR: number, innerR: number, depth: number): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  const points = 5;
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = (i * Math.PI) / points - Math.PI / 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.006,
    bevelSegments: 2,
  });
  geo.center();
  return geo;
}

function createMuseSharedAssets(contactShadowTex: THREE.CanvasTexture): MuseSharedAssets {
  const matte = (color: number, roughness = 0.88) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.0 });

  return {
    bodyGeo: new THREE.CapsuleGeometry(0.155, 0.14, 10, 20),
    pocketGeo: new RoundedBoxGeometry(0.14, 0.095, 0.055, 3, 0.025),
    armGeo: new THREE.CapsuleGeometry(0.044, 0.125, 8, 14),
    handGeo: new THREE.SphereGeometry(0.044, 12, 10),
    legGeo: new THREE.CapsuleGeometry(0.048, 0.085, 8, 14),
    shoeGeo: new THREE.SphereGeometry(0.055, 12, 10),
    shoeCapGeo: new THREE.SphereGeometry(0.036, 10, 8),
    shoeSoleGeo: new THREE.CylinderGeometry(0.048, 0.050, 0.018, 12),
    hoodGeo: new THREE.SphereGeometry(0.258, 24, 20),
    hoodRimGeo: new THREE.TorusGeometry(0.184, 0.046, 12, 26),
    hoodFurGeo: new THREE.TorusGeometry(0.184, 0.025, 10, 28),
    faceGeo: new THREE.SphereGeometry(0.194, 20, 16),
    eyeGeo: new THREE.SphereGeometry(0.024, 10, 8),
    eyeHighlightGeo: new THREE.SphereGeometry(0.007, 6, 6),
    blushGeo: new THREE.SphereGeometry(0.032, 10, 8),
    mouthGeo: new THREE.TorusGeometry(0.022, 0.006, 6, 14, Math.PI * 0.82),
    bowLoopGeo: new THREE.SphereGeometry(0.072, 14, 12),
    bowKnotGeo: new THREE.SphereGeometry(0.036, 12, 10),
    bowTailGeo: new THREE.CapsuleGeometry(0.022, 0.068, 6, 10),
    headbandGeo: new THREE.TorusGeometry(0.280, 0.023, 10, 26, Math.PI * 1.06),
    earcupGeo: new THREE.CylinderGeometry(0.080, 0.080, 0.054, 18),
    earcupTrimGeo: new THREE.TorusGeometry(0.070, 0.015, 8, 18),
    glassesRingGeo: new THREE.TorusGeometry(0.050, 0.0085, 8, 20),
    glassesBridgeGeo: new THREE.CylinderGeometry(0.007, 0.007, 0.036, 8),
    glassesLensGeo: new THREE.CircleGeometry(0.044, 16),
    starGeo: createStarGeometry(0.066, 0.030, 0.018),
    mugGeo: new THREE.CylinderGeometry(0.042, 0.038, 0.076, 14),
    mugHandleGeo: new THREE.TorusGeometry(0.024, 0.007, 6, 12, Math.PI),
    phoneGeo: new RoundedBoxGeometry(0.068, 0.112, 0.014, 2, 0.005),
    phoneScreenGeo: new THREE.PlaneGeometry(0.054, 0.092),
    snackBagGeo: new RoundedBoxGeometry(0.145, 0.175, 0.068, 4, 0.028),
    snackCrimpGeo: new RoundedBoxGeometry(0.155, 0.022, 0.018, 2, 0.005),
    snackStripeGeo: new RoundedBoxGeometry(0.150, 0.064, 0.072, 2, 0.012),
    snackBadgeGeo: new THREE.CircleGeometry(0.030, 14),
    snackBoxGeo: new RoundedBoxGeometry(0.138, 0.162, 0.076, 3, 0.016),
    snackBoxBandGeo: new RoundedBoxGeometry(0.143, 0.052, 0.080, 2, 0.010),
    chipGeo: new THREE.CylinderGeometry(0.025, 0.025, 0.009, 10),
    shadowGeo: new THREE.PlaneGeometry(0.68, 0.68),
    hoverRingGeo: new THREE.RingGeometry(0.29, 0.36, 32),
    hitGeo: new THREE.CapsuleGeometry(0.32, 0.68, 4, 8),

    bodyMat: matte(0xfbf3e4, 0.90),
    bodyOfflineMat: matte(0xd2cbc0, 0.92),
    faceMat: matte(0xffe0c7, 0.86),
    faceOfflineMat: matte(0xdcc9ba, 0.88),
    eyeMat: new THREE.MeshStandardMaterial({ color: 0x261d18, roughness: 0.35, metalness: 0.0 }),
    eyeHighlightMat: new THREE.MeshBasicMaterial({ color: 0xffffff }),
    blushMat: matte(0xf69f9f, 0.92),
    mouthMat: matte(0x8e5346, 0.85),
    shoeMat: matte(0x9a7558, 0.88),
    shoeTrimMat: matte(0xf8f0e2, 0.90),
    hoodFurMat: matte(0xfff9ee, 0.96),
    hoodFurOfflineMat: matte(0xded7cc, 0.96),
    mugMat: matte(0xdf6e4f, 0.72),
    phoneMat: matte(0x3a3734, 0.55),
    phoneScreenMat: new THREE.MeshStandardMaterial({
      color: 0x76e8f2,
      emissive: 0x52d6e6,
      emissiveIntensity: 0.7,
      roughness: 0.3,
    }),
    snackBagMat: new THREE.MeshStandardMaterial({ color: 0xf6b532, roughness: 0.42, metalness: 0.08 }),
    snackBagStripeMat: new THREE.MeshStandardMaterial({ color: 0xe25336, roughness: 0.56, metalness: 0.04 }),
    snackCrimpMat: new THREE.MeshStandardMaterial({ color: 0xfff3d0, roughness: 0.48, metalness: 0.10 }),
    snackBoxMat: new THREE.MeshStandardMaterial({ color: 0x56a89d, roughness: 0.76, metalness: 0.0 }),
    snackBoxBandMat: new THREE.MeshStandardMaterial({ color: 0xfbf2df, roughness: 0.80, metalness: 0.0 }),
    chipMat: new THREE.MeshStandardMaterial({ color: 0xf5ca5c, roughness: 0.76, metalness: 0.0 }),
    shadowMat: new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.85,
    }),
    hoverRingMat: new THREE.MeshBasicMaterial({
      color: 0xd96f4e,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    }),
    hitMat: new THREE.MeshBasicMaterial({ visible: false }),

    hoodMats: MUSE_PALETTES.map((p) => matte(p.hood, 0.91)),
    hoodOfflineMats: MUSE_PALETTES.map((p) => matte(p.hoodOffline, 0.93)),
    pocketMats: MUSE_PALETTES.map((p) => matte(p.pocket, 0.91)),
    accentMats: MUSE_PALETTES.map((p) => matte(p.accent, 0.78)),
    headphonePadMat: matte(0xf3d4b6, 0.86),
    glassesLensMat: new THREE.MeshStandardMaterial({
      color: 0xd9f2ff,
      transparent: true,
      opacity: 0.24,
      roughness: 0.2,
      metalness: 0.0,
    }),
  };
}

interface MuseRig {
  key: string;
  variant: number;
  root: THREE.Group;
  contactShadow: THREE.Mesh;
  hoverRing: THREE.Mesh;
  hitMesh: THREE.Mesh;
  bodyPivot: THREE.Group;
  torsoMesh: THREE.Mesh;
  leftHip: THREE.Group;
  rightHip: THREE.Group;
  leftShoulder: THREE.Group;
  rightShoulder: THREE.Group;
  neckPivot: THREE.Group;
  hoodMesh: THREE.Mesh;
  hoodRimMesh: THREE.Mesh;
  hoodFurMesh: THREE.Mesh;
  faceMesh: THREE.Mesh;
  breathFreq: number;
  leftEye: THREE.Mesh;
  rightEye: THREE.Mesh;
  leftEyeHi: THREE.Mesh;
  rightEyeHi: THREE.Mesh;
  mouthMesh: THREE.Mesh;
  heldMug: THREE.Group;
  heldPhone: THREE.Group;
  heldSnackBag: THREE.Group;
  heldSnackBox: THREE.Group;
  heldChip: THREE.Mesh;
  scaleCur: number;
  offlineApplied: boolean;
  // DOM 悬浮名牌与气泡
  labelEl: HTMLDivElement;
  plateEl: HTMLDivElement;
  bubbleEl: HTMLDivElement;
  signature: string;
  lastBubble: string;
}

function buildMuseRig(
  agent: OfficeAgentInput,
  assets: MuseSharedAssets,
  labelsContainer: HTMLDivElement,
): MuseRig {
  const variant = hashKey(agent.key, 7) % MUSE_PALETTES.length;
  const root = new THREE.Group();
  root.scale.setScalar(MUSE_SCALE);

  // 脚下软椭圆接触影（贴地，不随呼吸飘起）
  const contactShadow = new THREE.Mesh(assets.shadowGeo, assets.shadowMat);
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = 0.008;
  root.add(contactShadow);

  // 悬停柔光地环
  const hoverRing = new THREE.Mesh(assets.hoverRingGeo, assets.hoverRingMat);
  hoverRing.rotation.x = -Math.PI / 2;
  hoverRing.position.y = 0.012;
  hoverRing.visible = false;
  root.add(hoverRing);

  // 宽松点击命中胶囊（仅用于射线拾取）
  const hitMesh = new THREE.Mesh(assets.hitGeo, assets.hitMat);
  hitMesh.position.y = 0.56;
  hitMesh.userData.agentKey = agent.key;
  root.add(hitMesh);

  // 身体主轴（髋部高度 y = 0.24）
  const bodyPivot = new THREE.Group();
  bodyPivot.position.y = 0.24;
  root.add(bodyPivot);

  // 奶油色圆润小身体 + 前袋
  const torsoMesh = new THREE.Mesh(assets.bodyGeo, assets.bodyMat);
  torsoMesh.position.y = 0.14;
  torsoMesh.scale.set(1.04, 1.0, 0.96);
  torsoMesh.castShadow = true;
  torsoMesh.receiveShadow = true;
  bodyPivot.add(torsoMesh);

  const pocket = new THREE.Mesh(assets.pocketGeo, assets.pocketMats[variant]);
  pocket.position.set(0, 0.095, 0.132);
  pocket.castShadow = true;
  bodyPivot.add(pocket);

  // 左右短腿 + 圆鞋（静止时鞋底刚好接触 y = 0）
  const makeLeg = (xSign: number) => {
    const hip = new THREE.Group();
    hip.position.set(xSign * 0.072, 0.0, 0);
    const leg = new THREE.Mesh(assets.legGeo, assets.bodyMat);
    leg.position.y = -0.095;
    leg.castShadow = true;
    const shoe = new THREE.Mesh(assets.shoeGeo, assets.shoeMat);
    shoe.position.set(0, -0.188, 0.022);
    shoe.scale.set(0.95, 0.78, 1.24);
    shoe.castShadow = true;
    // 鞋子奶油小鞋头 + 浅色鞋底色块
    const shoeCap = new THREE.Mesh(assets.shoeCapGeo, assets.shoeTrimMat);
    shoeCap.position.set(0, -0.194, 0.068);
    shoeCap.scale.set(0.98, 0.68, 0.86);
    const shoeSole = new THREE.Mesh(assets.shoeSoleGeo, assets.shoeTrimMat);
    shoeSole.position.set(0, -0.222, 0.024);
    shoeSole.scale.set(0.96, 1.0, 1.24);
    hip.add(leg, shoe, shoeCap, shoeSole);
    bodyPivot.add(hip);
    return hip;
  };
  const leftHip = makeLeg(-1);
  const rightHip = makeLeg(1);

  // 左右短手 + 桃子小手
  const makeArm = (xSign: number) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(xSign * 0.172, 0.225, 0.01);
    const sleeve = new THREE.Mesh(assets.armGeo, assets.bodyMat);
    sleeve.position.y = -0.088;
    sleeve.castShadow = true;
    const hand = new THREE.Mesh(assets.handGeo, assets.faceMat);
    hand.position.y = -0.175;
    hand.castShadow = true;
    shoulder.add(sleeve, hand);
    bodyPivot.add(shoulder);
    return shoulder;
  };
  const leftShoulder = makeArm(-1);
  const rightShoulder = makeArm(1);

  // 右手咖啡杯道具（仅喝咖啡动作时显示）
  const heldMug = new THREE.Group();
  const mugCup = new THREE.Mesh(assets.mugGeo, assets.mugMat);
  const mugHandle = new THREE.Mesh(assets.mugHandleGeo, assets.mugMat);
  mugHandle.position.set(0.04, 0, 0);
  mugHandle.rotation.z = -Math.PI / 2;
  heldMug.add(mugCup, mugHandle);
  heldMug.position.set(-0.02, -0.19, 0.055);
  heldMug.rotation.x = Math.PI / 2;
  heldMug.visible = false;
  rightShoulder.add(heldMug);

  // 手持小手机道具（摸鱼动作时显示）
  const heldPhone = new THREE.Group();
  const phoneBody = new THREE.Mesh(assets.phoneGeo, assets.phoneMat);
  const phoneScreen = new THREE.Mesh(assets.phoneScreenGeo, assets.phoneScreenMat);
  phoneScreen.position.z = -0.008;
  phoneScreen.rotation.y = Math.PI;
  heldPhone.add(phoneBody, phoneScreen);
  heldPhone.position.set(0, 0.155, 0.255);
  heldPhone.rotation.x = -0.52;
  heldPhone.visible = false;
  bodyPivot.add(heldPhone);

  // 共享几何零食道具：薯片袋 & 饼干盒（默认隐藏，零每帧分配）
  const heldSnackBag = new THREE.Group();
  const bagBody = new THREE.Mesh(assets.snackBagGeo, assets.snackBagMat);
  bagBody.castShadow = true;
  const bagTopCrimp = new THREE.Mesh(assets.snackCrimpGeo, assets.snackCrimpMat);
  bagTopCrimp.position.y = 0.090;
  const bagBotCrimp = new THREE.Mesh(assets.snackCrimpGeo, assets.snackCrimpMat);
  bagBotCrimp.position.y = -0.090;
  const bagStripe = new THREE.Mesh(assets.snackStripeGeo, assets.snackBagStripeMat);
  bagStripe.position.y = -0.008;
  const bagBadge = new THREE.Mesh(assets.snackBadgeGeo, assets.snackCrimpMat);
  bagBadge.position.set(0, 0.036, 0.037);
  const bagBadgeBack = new THREE.Mesh(assets.snackBadgeGeo, assets.snackCrimpMat);
  bagBadgeBack.position.set(0, 0.036, -0.037);
  bagBadgeBack.rotation.y = Math.PI;
  heldSnackBag.add(bagBody, bagTopCrimp, bagBotCrimp, bagStripe, bagBadge, bagBadgeBack);
  heldSnackBag.position.set(-0.105, 0.215, 0.245);
  heldSnackBag.rotation.set(-0.20, 0.30, 0.08);
  heldSnackBag.visible = false;
  bodyPivot.add(heldSnackBag);

  const heldSnackBox = new THREE.Group();
  const boxBody = new THREE.Mesh(assets.snackBoxGeo, assets.snackBoxMat);
  boxBody.castShadow = true;
  const boxBand = new THREE.Mesh(assets.snackBoxBandGeo, assets.snackBoxBandMat);
  boxBand.position.y = 0.022;
  const boxCookie = new THREE.Mesh(assets.snackBadgeGeo, assets.chipMat);
  boxCookie.position.set(0, -0.028, 0.041);
  const boxCookieBack = new THREE.Mesh(assets.snackBadgeGeo, assets.chipMat);
  boxCookieBack.position.set(0, -0.028, -0.041);
  boxCookieBack.rotation.y = Math.PI;
  heldSnackBox.add(boxBody, boxBand, boxCookie, boxCookieBack);
  heldSnackBox.position.set(-0.105, 0.215, 0.245);
  heldSnackBox.rotation.set(-0.16, 0.28, 0.06);
  heldSnackBox.visible = false;
  bodyPivot.add(heldSnackBox);

  // 右手捏着的小薯片/饼干片（随手臂往嘴边送）
  const heldChip = new THREE.Mesh(assets.chipGeo, assets.chipMat);
  heldChip.position.set(-0.022, -0.188, 0.032);
  heldChip.rotation.x = Math.PI / 2;
  heldChip.visible = false;
  rightShoulder.add(heldChip);

  // 头部与毛茸兜帽（配饰严格挂在 neckPivot 内，随头一体运动，零漂移）
  const neckPivot = new THREE.Group();
  neckPivot.position.set(0, 0.31, 0);
  bodyPivot.add(neckPivot);

  const hoodMat = assets.hoodMats[variant];
  const hoodMesh = new THREE.Mesh(assets.hoodGeo, hoodMat);
  hoodMesh.position.set(0, 0.215, -0.028);
  hoodMesh.scale.set(1.05, 0.96, 1.03);
  hoodMesh.castShadow = true;
  hoodMesh.receiveShadow = true;
  neckPivot.add(hoodMesh);

  // 蓬松兜帽边圈 + 一圈柔和奶油绒边
  const hoodRimMesh = new THREE.Mesh(assets.hoodRimGeo, hoodMat);
  hoodRimMesh.position.set(0, 0.205, 0.132);
  hoodRimMesh.scale.set(1.02, 0.97, 0.85);
  hoodRimMesh.castShadow = true;
  neckPivot.add(hoodRimMesh);

  const hoodFurMesh = new THREE.Mesh(assets.hoodFurGeo, assets.hoodFurMat);
  hoodFurMesh.position.set(0, 0.204, 0.166);
  hoodFurMesh.scale.set(1.03, 0.98, 0.90);
  neckPivot.add(hoodFurMesh);

  // 桃子脸
  const faceMesh = new THREE.Mesh(assets.faceGeo, assets.faceMat);
  faceMesh.position.set(0, 0.202, 0.068);
  faceMesh.scale.set(1.02, 0.96, 0.92);
  faceMesh.castShadow = true;
  neckPivot.add(faceMesh);

  // 黑豆眼 + 高光点
  const makeEye = (xSign: number) => {
    const eye = new THREE.Mesh(assets.eyeGeo, assets.eyeMat);
    eye.position.set(xSign * 0.066, 0.212, 0.232);
    eye.scale.set(0.92, 1.28, 0.58);
    const hi = new THREE.Mesh(assets.eyeHighlightGeo, assets.eyeHighlightMat);
    hi.position.set(xSign * 0.066 + 0.008, 0.222, 0.244);
    neckPivot.add(eye, hi);
    return { eye, hi };
  };
  const lEye = makeEye(-1);
  const rEye = makeEye(1);

  // 粉腮红（贴合桃子脸颊弧面）
  for (const xSign of [-1, 1]) {
    const blush = new THREE.Mesh(assets.blushGeo, assets.blushMat);
    blush.position.set(xSign * 0.100, 0.172, 0.217);
    blush.rotation.y = xSign * 0.42;
    blush.scale.set(1.18, 0.65, 0.34);
    neckPivot.add(blush);
  }

  // 小微笑嘴（贴于桃子脸表面，避免陷入球体）
  const mouth = new THREE.Mesh(assets.mouthGeo, assets.mouthMat);
  mouth.position.set(0, 0.168, 0.244);
  mouth.rotation.z = Math.PI * 1.09;
  neckPivot.add(mouth);

  // ---------- 5 套稳定变体专属一体几何配饰 ----------
  const accMat = assets.accentMats[variant];
  if (variant === 1) {
    // 1: 粉兜帽 + 大蝴蝶结（顶部右侧斜戴）
    const bow = new THREE.Group();
    bow.position.set(0.115, 0.435, 0.065);
    bow.rotation.set(0.22, 0.25, -0.32);
    const loopL = new THREE.Mesh(assets.bowLoopGeo, accMat);
    loopL.position.set(-0.065, 0.01, 0);
    loopL.scale.set(1.25, 0.82, 0.58);
    loopL.rotation.z = 0.22;
    loopL.castShadow = true;
    const loopR = new THREE.Mesh(assets.bowLoopGeo, accMat);
    loopR.position.set(0.065, 0.01, 0);
    loopR.scale.set(1.25, 0.82, 0.58);
    loopR.rotation.z = -0.22;
    loopR.castShadow = true;
    const knot = new THREE.Mesh(assets.bowKnotGeo, accMat);
    knot.scale.set(1.0, 0.9, 0.85);
    const tailL = new THREE.Mesh(assets.bowTailGeo, accMat);
    tailL.position.set(-0.038, -0.068, -0.01);
    tailL.rotation.z = -0.32;
    const tailR = new THREE.Mesh(assets.bowTailGeo, accMat);
    tailR.position.set(0.038, -0.068, -0.01);
    tailR.rotation.z = 0.32;
    bow.add(loopL, loopR, knot, tailL, tailR);
    neckPivot.add(bow);
  } else if (variant === 2) {
    // 2: 蓝兜帽 + 耳机（头梁 + 双耳罩）
    const hp = new THREE.Group();
    hp.position.set(0, 0.215, 0.01);
    const band = new THREE.Mesh(assets.headbandGeo, accMat);
    band.rotation.z = -0.03;
    band.castShadow = true;
    hp.add(band);
    for (const xSign of [-1, 1]) {
      const cup = new THREE.Mesh(assets.earcupGeo, accMat);
      cup.rotation.z = Math.PI / 2;
      cup.position.set(xSign * 0.282, -0.01, 0);
      cup.castShadow = true;
      const pad = new THREE.Mesh(assets.earcupTrimGeo, assets.headphonePadMat);
      pad.rotation.y = Math.PI / 2;
      pad.position.set(xSign * 0.256, -0.01, 0);
      hp.add(cup, pad);
    }
    neckPivot.add(hp);
  } else if (variant === 3) {
    // 3: 薄荷绿兜帽 + 圆眼镜
    const glasses = new THREE.Group();
    glasses.position.set(0, 0.212, 0.254);
    for (const xSign of [-1, 1]) {
      const ring = new THREE.Mesh(assets.glassesRingGeo, accMat);
      ring.position.x = xSign * 0.066;
      const lens = new THREE.Mesh(assets.glassesLensGeo, assets.glassesLensMat);
      lens.position.set(xSign * 0.066, 0, -0.002);
      glasses.add(ring, lens);
    }
    const bridge = new THREE.Mesh(assets.glassesBridgeGeo, accMat);
    bridge.rotation.z = Math.PI / 2;
    bridge.position.y = 0.008;
    glasses.add(bridge);
    neckPivot.add(glasses);
  } else if (variant === 4) {
    // 4: 薰衣草紫兜帽 + 星星发夹
    const starPin = new THREE.Group();
    starPin.position.set(-0.142, 0.348, 0.162);
    starPin.rotation.set(-0.22, -0.45, 0.24);
    const star = new THREE.Mesh(assets.starGeo, accMat);
    star.castShadow = true;
    starPin.add(star);
    neckPivot.add(starPin);
  }

  // 创建 HTML 投影名牌 + 气泡节点
  const labelEl = document.createElement("div");
  labelEl.className = "office-agent-label";
  const bubbleEl = document.createElement("div");
  bubbleEl.className = "office-bubble";
  const plateEl = document.createElement("div");
  plateEl.className = "office-plate";
  labelEl.appendChild(bubbleEl);
  labelEl.appendChild(plateEl);
  labelsContainer.appendChild(labelEl);

  return {
    key: agent.key,
    variant,
    root,
    contactShadow,
    hoverRing,
    hitMesh,
    bodyPivot,
    torsoMesh,
    leftHip,
    rightHip,
    leftShoulder,
    rightShoulder,
    neckPivot,
    hoodMesh,
    hoodRimMesh,
    hoodFurMesh,
    faceMesh,
    breathFreq: 1.75 + (hashKey(agent.key, 31) % 70) / 100,
    leftEye: lEye.eye,
    rightEye: rEye.eye,
    leftEyeHi: lEye.hi,
    rightEyeHi: rEye.hi,
    mouthMesh: mouth,
    heldMug,
    heldPhone,
    heldSnackBag,
    heldSnackBox,
    heldChip,
    scaleCur: 1,
    offlineApplied: false,
    labelEl,
    plateEl,
    bubbleEl,
    signature: "",
    lastBubble: "",
  };
}

function updateMusePlateHtml(rig: MuseRig, agent: OfficeAgentInput, hovered: boolean): void {
  const sig = `${agent.name}|${agent.presence}|${agent.unread}|${agent.active ? 1 : 0}|${hovered ? 1 : 0}`;
  if (sig === rig.signature) return;
  rig.signature = sig;

  rig.plateEl.className = `office-plate${hovered || agent.active ? " is-active" : ""}`;
  const dotClass = agent.presence === "online"
    ? "is-online"
    : agent.presence === "low" || agent.presence === "limited"
      ? "is-warn"
      : "is-off";
  const unreadHtml = agent.unread > 0
    ? `<span class="office-plate-unread">${agent.unread > 99 ? "99+" : agent.unread}</span>`
    : "";
  rig.plateEl.innerHTML = `<span class="office-plate-dot ${dotClass}"></span><span class="office-plate-name">${esc(agent.name)}</span>${unreadHtml}`;
}

function applyMusePose(
  rig: MuseRig,
  st: AgentState,
  assets: MuseSharedAssets,
  now: number,
  dt: number,
  hovered: boolean,
  reducedMotion: boolean,
): void {
  // 离线材质温柔降饱和
  const isOffline = st.presence === "offline";
  if (isOffline !== rig.offlineApplied) {
    rig.offlineApplied = isOffline;
    rig.torsoMesh.material = isOffline ? assets.bodyOfflineMat : assets.bodyMat;
    rig.hoodMesh.material = isOffline ? assets.hoodOfflineMats[rig.variant] : assets.hoodMats[rig.variant];
    rig.hoodRimMesh.material = isOffline ? assets.hoodOfflineMats[rig.variant] : assets.hoodMats[rig.variant];
    rig.hoodFurMesh.material = isOffline ? assets.hoodFurOfflineMat : assets.hoodFurMat;
    rig.faceMesh.material = isOffline ? assets.faceOfflineMat : assets.faceMat;
  }

  // 根节点位置与连续朝向（叠加转椅子彩蛋同步转角）
  rig.root.position.set(st.x, 0, st.z);
  rig.root.rotation.y = st.heading + (reducedMotion ? 0 : st.eggSpinAngle);

  // 悬停轻放大 + 地环高亮
  const targetScale = hovered ? 1.075 : 1.0;
  rig.scaleCur += (targetScale - rig.scaleCur) * Math.min(1, dt * 12);
  rig.bodyPivot.scale.setScalar(rig.scaleCur);
  rig.hoverRing.visible = hovered;

  const t = now / 1000 + st.phase;
  const wb = reducedMotion ? 0 : st.walkBlend;
  const sb = st.sitBlend;

  // 默认归位
  let bodyX = 0;
  let bodyY = 0.24 + st.y;
  let bodyPitch = 0;
  let bodyRoll = 0;
  let headPitch = 0;
  let headYaw = reducedMotion ? 0 : st.headLag;
  let headRoll = 0;

  let lLegX = 0;
  let rLegX = 0;
  let lLegY = 0;
  let rLegY = 0;

  let lArmX = 0;
  let rArmX = 0;
  let lArmZ = 0.18;
  let rArmZ = -0.18;
  let lArmY = 0;
  let rArmY = 0;
  let rShoulderX = 0.172;
  let rShoulderY = 0.225;
  let rShoulderZ = 0.01;
  let rShoulderScaleY = 1.0;
  let mouthScaleX = 1.0;
  let mouthScaleY = 1.0;

  let showMug = false;
  let showPhone = false;
  let showSnackBag = false;
  let showSnackBox = false;
  let showChip = false;
  let eyesClosed = false;

  // 柔和去同步呼吸（每位角色独立频率与相位，坐姿身体极轻起伏）
  const breath = reducedMotion ? 0 : Math.sin(t * (isOffline ? 1.15 : rig.breathFreq));
  let torsoBreathY = 1.0;

  // ---------- 走动姿态 ----------
  if (wb > 0.01) {
    const sp = st.stridePhase;
    const sL = Math.sin(sp);
    const sR = Math.sin(sp + Math.PI);
    const liftL = Math.max(0, Math.cos(sp)) * 0.055 * wb;
    const liftR = Math.max(0, -Math.cos(sp)) * 0.055 * wb;

    lLegX = sL * 0.62 * wb;
    rLegX = sR * 0.62 * wb;
    lLegY = liftL;
    rLegY = liftR;

    lArmX = -sL * 0.56 * wb;
    rArmX = -sR * 0.56 * wb;
    lArmZ = 0.20 + wb * 0.04;
    rArmZ = -0.20 - wb * 0.04;

    // 两倍步频轻弹跳 + 2.5° 前倾 + 轻摇摆
    bodyY += Math.abs(Math.sin(sp)) * 0.038 * wb;
    bodyPitch += 0.044 * wb; // ~2.5°
    bodyRoll += Math.sin(sp) * 0.052 * wb;
  }

  // ---------- 坐姿混合（专用坐姿，而非站姿压低） ----------
  if (sb > 0.01) {
    // 坐姿统一去同步呼吸微动（身体极轻起伏 + 胸廓柔和微张，不影响其他动作）
    if (!reducedMotion) {
      bodyY += breath * 0.0085 * sb;
      torsoBreathY = 1.0 + breath * 0.016 * sb;
    }
    // 双腿自然前曲放在椅垫前缘（与 0.36m 椅面精确贴合）
    lLegX = lLegX * (1 - sb) + (-1.42) * sb;
    rLegX = rLegX * (1 - sb) + (-1.42) * sb;
    lLegY *= 1 - sb;
    rLegY *= 1 - sb;

    if (st.mode === "away" && st.awayAction === "sofa") {
      // 沙发惬意坐姿：微后靠、玩手机或晃脚
      bodyPitch += -0.12 * sb;
      const sway = reducedMotion ? 0 : Math.sin(t * 1.4) * 0.03;
      bodyRoll += sway * sb;
      if (!reducedMotion) {
        lLegX += Math.sin(t * 2.2) * 0.1 * sb;
        rLegX += Math.sin(t * 2.2 + 1.8) * 0.1 * sb;
      }
      lArmX = -0.86 * sb;
      rArmX = -0.86 * sb;
      lArmY = 0.34 * sb;
      rArmY = -0.34 * sb;
      headPitch = 0.24 * sb;
      showPhone = sb > 0.7;
    } else if (isOffline && (st.mode === "work" || st.mode === "desk-idle")) {
      // 离线：趴桌睡觉（头自然枕在桌面双臂上）
      bodyY += -0.03 * sb;
      bodyPitch += 0.56 * sb;
      headPitch += 0.38 * sb;
      headRoll += 0.20 * sb;
      lArmX = -1.45 * sb;
      rArmX = -1.45 * sb;
      lArmY = 0.48 * sb;
      rArmY = -0.48 * sb;
      eyesClosed = true;
    } else if (st.mode === "desk-idle") {
      if (st.deskIdle === "phone") {
        bodyPitch += -0.08 * sb;
        lArmX = -0.84 * sb;
        rArmX = -0.84 * sb;
        lArmY = 0.36 * sb;
        rArmY = -0.36 * sb;
        headPitch += 0.26 * sb;
        headRoll += reducedMotion ? 0 : Math.sin(t * 1.2) * 0.06 * sb;
        showPhone = sb > 0.7;
      } else if (st.deskIdle === "desk-coffee") {
        const sip = reducedMotion ? 0 : Math.max(0, Math.sin(t * 1.15)) * 0.35;
        lArmX = -0.58 * sb;
        rArmX = (-0.95 - sip) * sb;
        rArmY = -0.25 * sb;
        headPitch += -sip * 0.32 * sb;
        showMug = sb > 0.7;
      } else if (st.deskIdle === "desk-stretch") {
        const lift = reducedMotion ? 0.8 : 0.65 + 0.35 * Math.sin(t * 1.8);
        bodyPitch += -0.14 * lift * sb;
        lArmX = -2.35 * lift * sb;
        rArmX = -2.35 * lift * sb;
        lArmZ = 0.48 * sb;
        rArmZ = -0.48 * sb;
        headPitch += -0.18 * lift * sb;
      } else {
        // daydream 发呆
        bodyPitch += -0.06 * sb;
        lArmX = -0.78 * sb;
        rArmX = -0.78 * sb;
        headYaw += reducedMotion ? 0 : Math.sin(t * 0.7) * 0.28 * sb;
        headRoll += reducedMotion ? 0 : Math.cos(t * 0.55) * 0.14 * sb;
      }
    } else {
      // 标准工位认真打字姿势（双臂前伸落到 0.64m 键盘上，小幅交替敲击 + 身体轻晃 + 看屏歪头）
      const burst = reducedMotion ? 0 : (Math.sin(t * 0.65 + st.typingBurstPhase) > -0.45 ? 1 : 0.18);
      const tapL = reducedMotion ? 0 : Math.sin(t * 11.5) * 0.14 * burst;
      const tapR = reducedMotion ? 0 : Math.sin(t * 11.5 + Math.PI) * 0.14 * burst;

      bodyPitch += 0.08 * sb;
      bodyRoll += reducedMotion ? 0 : Math.sin(t * 1.65) * 0.028 * sb;

      lArmX = (-1.42 + tapL) * sb;
      rArmX = (-1.42 + tapR) * sb;
      lArmY = 0.24 * sb;
      rArmY = -0.24 * sb;
      lArmZ = 0.10 * sb;
      rArmZ = -0.10 * sb;

      // 偶尔看屏幕歪头 + 视线扫动
      headPitch += 0.08 * sb;
      headYaw += reducedMotion ? 0 : Math.sin(t * 0.85) * 0.13 * sb;
      headRoll += reducedMotion ? 0 : Math.sin(t * 0.48 + 1.2) * 0.095 * sb;
    }
  }
  // ---------- 站立在外动作 ----------
  else if (st.mode === "away") {
    bodyY += breath * 0.008;
    if (st.awayAction === "coffee") {
      const sip = reducedMotion ? 0 : Math.max(0, Math.sin(t * 1.1)) * 0.42;
      rArmX = -0.82 - sip;
      rArmY = -0.22;
      lArmX = -0.18;
      headPitch = -sip * 0.25;
      showMug = true;
    } else if (st.awayAction === "stretch") {
      const s = reducedMotion ? 0.7 : 0.5 + 0.5 * Math.sin(t * 1.35);
      lArmX = -2.25 * s - 0.2;
      rArmX = -2.25 * s - 0.2;
      lArmZ = 0.45 * s + 0.15;
      rArmZ = -0.45 * s - 0.15;
      bodyPitch = -0.1 * s;
      headPitch = -0.16 * s;
      headYaw += reducedMotion ? 0 : Math.sin(t * 0.6) * 0.22;
    } else if (st.awayAction === "browse") {
      rArmX = -0.92 + (reducedMotion ? 0 : Math.sin(t * 1.7) * 0.18);
      lArmX = -0.28;
      headPitch = reducedMotion ? -0.12 : -0.16 + Math.sin(t * 0.9) * 0.16;
      headYaw += reducedMotion ? 0 : Math.cos(t * 0.65) * 0.22;
    } else if (st.awayAction === "printer") {
      bodyY += reducedMotion ? 0 : Math.abs(Math.sin(t * 2.2)) * 0.012;
      lArmX = -0.42;
      rArmX = -0.48 + (reducedMotion ? 0 : Math.sin(t * 3.8) * 0.08);
      headPitch = 0.12;
    }
  }

  // ---------- 彩蛋动作叠加（平滑淡入淡出、不跳变、reduced-motion 不触发） ----------
  if (!reducedMotion && st.egg !== null && sb > 0.5 && !isOffline) {
    const elapsedMs = Math.max(0, now - st.eggStartAt);
    const totalMs = Math.max(1, st.eggEndAt - st.eggStartAt);
    const remainMs = Math.max(0, st.eggEndAt - now);
    const fadeIn = smoothstep(elapsedMs / 500);
    const fadeOut = smoothstep(remainMs / 500);
    const eggEnv = Math.min(fadeIn, fadeOut);
    const elapsedSec = elapsedMs / 1000;

    if (st.egg === "snack") {
      // 吃零食：怀抱薯片袋或饼干盒，右手反复往嘴边送，头轻点咀嚼
      showMug = false;
      showPhone = false;
      showSnackBag = st.eggSnackStyle === 0;
      showSnackBox = st.eggSnackStyle === 1;
      const cycle = 0.5 - 0.5 * Math.cos(elapsedSec * 2.8); // 0 = 伸进袋里, 1 = 送到嘴边
      showChip = cycle > 0.18 && eggEnv > 0.25;

      const reach = cycle * eggEnv;
      lArmX = lArmX * (1 - eggEnv) + (-1.26) * eggEnv;
      lArmY = lArmY * (1 - eggEnv) + 0.18 * eggEnv;
      lArmZ = lArmZ * (1 - eggEnv) + 0.24 * eggEnv;

      const tArmX = -1.38 + (-2.12 - (-1.38)) * cycle;
      const tArmY = -0.28 + (-0.06 - (-0.28)) * cycle;
      const tArmZ = -0.42 + (-0.56 - (-0.42)) * cycle;
      rArmX = rArmX * (1 - eggEnv) + tArmX * eggEnv;
      rArmY = rArmY * (1 - eggEnv) + tArmY * eggEnv;
      rArmZ = rArmZ * (1 - eggEnv) + tArmZ * eggEnv;

      rShoulderX = 0.172 + (0.160 - 0.172) * reach;
      rShoulderY = 0.225 + (0.305 - 0.225) * reach;
      rShoulderZ = 0.01 + (0.085 - 0.01) * reach;
      rShoulderScaleY = 1.0 + 0.40 * reach;

      bodyPitch = bodyPitch * (1 - eggEnv) + 0.04 * eggEnv;
      headPitch += (0.13 * cycle + Math.sin(elapsedSec * 14) * 0.032 * (1 - cycle)) * eggEnv;
      headRoll += Math.sin(elapsedSec * 2.1) * 0.045 * eggEnv;
    } else if (st.egg === "spin") {
      // 转椅子：椅子与人物同步 ±24° 晃动，双手放松搭腿，头轻晃
      showMug = false;
      showPhone = false;
      lArmX = lArmX * (1 - eggEnv) + (-0.92) * eggEnv;
      rArmX = rArmX * (1 - eggEnv) + (-0.92) * eggEnv;
      lArmZ = lArmZ * (1 - eggEnv) + 0.22 * eggEnv;
      rArmZ = rArmZ * (1 - eggEnv) + (-0.22) * eggEnv;
      headYaw += st.eggSpinAngle * 0.35;
      headRoll += -st.eggSpinAngle * 0.18;
      bodyPitch = bodyPitch * (1 - eggEnv) + (-0.06) * eggEnv;
    } else if (st.egg === "yawn") {
      // 打哈欠：头后仰 + 右手抬到脸前捂嘴 + 眼睛微眯 + 嘴巴轻张
      const yFadeIn = smoothstep(elapsedMs / 550);
      const yFadeOut = smoothstep(remainMs / 650);
      const yEnv = Math.min(yFadeIn, yFadeOut);
      showMug = false;
      showPhone = false;

      bodyPitch += -0.10 * yEnv;
      headPitch += -0.26 * yEnv;
      headRoll += 0.08 * yEnv;

      rArmX = rArmX * (1 - yEnv) + (-2.26) * yEnv;
      rArmY = rArmY * (1 - yEnv) + 0.0 * yEnv;
      rArmZ = rArmZ * (1 - yEnv) + (-0.56) * yEnv;
      rShoulderX = 0.172 + (0.160 - 0.172) * yEnv;
      rShoulderY = 0.225 + (0.312 - 0.225) * yEnv;
      rShoulderZ = 0.01 + (0.082 - 0.01) * yEnv;
      rShoulderScaleY = 1.0 + 0.45 * yEnv;

      mouthScaleX = 1.0 + 0.18 * yEnv;
      mouthScaleY = 1.0 + 1.45 * yEnv;
      if (yEnv > 0.32) eyesClosed = true;
    } else if (st.egg === "peek") {
      // 偷瞄同事屏幕：缓出探身 -> 停约 2 秒 -> 缓入缩回
      const pFadeIn = smoothstep(Math.min(1, elapsedMs / 650));
      const pFadeOut = smoothstep(Math.min(1, remainMs / 650));
      const pEnv = Math.min(pFadeIn, pFadeOut, totalMs > 0 ? 1 : 0);
      const d = st.eggPeekDir;

      bodyX = d * 0.075 * pEnv; // ~9.6 cm 轻微侧探，不穿模进邻座
      bodyRoll += -d * 0.22 * pEnv;
      headYaw += d * 0.62 * pEnv;
      headRoll += -d * 0.14 * pEnv;
      headPitch += -0.04 * pEnv;
    }
  }

  // 应用各关节
  rig.bodyPivot.position.x = bodyX;
  rig.bodyPivot.position.y = bodyY;
  rig.bodyPivot.rotation.set(bodyPitch, 0, bodyRoll);
  rig.torsoMesh.scale.set(1.04, torsoBreathY, 0.96);

  rig.leftHip.position.y = lLegY;
  rig.rightHip.position.y = rLegY;
  rig.leftHip.rotation.x = lLegX;
  rig.rightHip.rotation.x = rLegX;

  rig.rightShoulder.position.set(rShoulderX, rShoulderY, rShoulderZ);
  rig.rightShoulder.scale.set(1, rShoulderScaleY, 1);
  rig.leftShoulder.rotation.set(lArmX, lArmY, lArmZ);
  rig.rightShoulder.rotation.set(rArmX, rArmY, rArmZ);

  rig.neckPivot.rotation.set(headPitch, headYaw, headRoll);
  rig.mouthMesh.scale.set(mouthScaleX, mouthScaleY, 1);

  rig.heldMug.visible = showMug;
  rig.heldPhone.visible = showPhone;
  rig.heldSnackBag.visible = showSnackBag;
  rig.heldSnackBox.visible = showSnackBox;
  rig.heldChip.visible = showChip;

  // 眨眼 / 闭眼
  const blinking = !reducedMotion && now >= st.blinkAt && now <= st.blinkAt + st.blinkDur;
  const eyeScaleY = eyesClosed || blinking ? 0.18 : 1.28;
  rig.leftEye.scale.y = eyeScaleY;
  rig.rightEye.scale.y = eyeScaleY;
  rig.leftEyeHi.visible = !eyesClosed && !blinking;
  rig.rightEyeHi.visible = !eyesClosed && !blinking;

  // 地面接触影随站/坐与脚步起伏柔和变化
  const shadowScale = (1 - sb * 0.18) * (1 - Math.abs(Math.sin(st.stridePhase)) * 0.08 * wb);
  rig.contactShadow.scale.setScalar(shadowScale);
}

// ---------- 3D 室内房间与家具搭建 ----------
interface ChairRig {
  group: THREE.Group;
  baseZ: number;
  baseRotY: number;
  sideSign: number;
  swivelCur: number;
  eggSpinActive: boolean;
}

interface DynamicRoomParts {
  hourHand: THREE.Object3D;
  minuteHand: THREE.Object3D;
  dustPoints: THREE.Points;
  dustBase: Float32Array;
  chairs: Map<number, ChairRig>;
  windowSkyMat: THREE.MeshBasicMaterial;
  windowFloorMat: THREE.MeshBasicMaterial;
  hemiLight: THREE.HemisphereLight;
  windowSun: THREE.DirectionalLight;
  warmFill: THREE.DirectionalLight;
  lampLights: THREE.PointLight[];
  lampBaseIntensities: number[];
  lampBulbMats: THREE.MeshStandardMaterial[];
  lampHaloMats: THREE.SpriteMaterial[];
  lampHaloBaseOpacities: number[];
  screenMats: THREE.MeshStandardMaterial[];
  screenBaseEmissive: number[];
}

function makeSeededRng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

class InstancedBatch {
  private readonly entries: Array<{ matrix: THREE.Matrix4; color?: number }> = [];
  private readonly helper = new THREE.Object3D();

  addLocal(
    parentMatrix: THREE.Matrix4 | null,
    px: number,
    py: number,
    pz: number,
    rx = 0,
    ry = 0,
    rz = 0,
    sx = 1,
    sy = 1,
    sz = 1,
    color?: number,
  ): void {
    this.helper.position.set(px, py, pz);
    this.helper.rotation.set(rx, ry, rz);
    this.helper.scale.set(sx, sy, sz);
    this.helper.updateMatrix();
    const m = this.helper.matrix.clone();
    if (parentMatrix) {
      m.premultiply(parentMatrix);
    }
    this.entries.push({ matrix: m, color });
  }

  flush(
    parent: THREE.Object3D,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    castShadow = false,
    receiveShadow = false,
  ): THREE.InstancedMesh | null {
    const count = this.entries.length;
    if (count === 0) return null;
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    const tmpColor = new THREE.Color();
    let hasColor = false;
    for (let i = 0; i < count; i++) {
      const e = this.entries[i];
      mesh.setMatrixAt(i, e.matrix);
      if (e.color !== undefined) {
        tmpColor.setHex(e.color);
        mesh.setColorAt(i, tmpColor);
        hasColor = true;
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (hasColor && mesh.instanceColor) {
      mesh.instanceColor.needsUpdate = true;
    }
    parent.add(mesh);
    return mesh;
  }
}

function buildOfficeRoom(scene: THREE.Scene): DynamicRoomParts {
  const room = new THREE.Group();
  scene.add(room);

  const woodTex = makeWoodFloorTexture();
  const plasterTex = makePlasterWallTexture();
  const skyTex = makeWindowSkyTexture();
  const wbTex = makeWhiteboardTexture();
  const rugTex = makeRugTexture();
  const floorLightTex = makeWindowFloorLightTexture();
  const warmHaloTex = makeWarmHaloTexture();
  const magTex = makeMagazineTexture();
  const codeTexes = [0, 1, 2, 3, 4, 5].map(makeCodeScreenTexture);

  // 基础材质库（高粗糙度、温润无金属塑料感）
  const matFloor = new THREE.MeshStandardMaterial({
    map: woodTex,
    roughness: 0.74,
    metalness: 0.02,
  });
  const matSlabEdge = new THREE.MeshStandardMaterial({ color: 0x8e6642, roughness: 0.80, metalness: 0.0 });
  const matWall = new THREE.MeshStandardMaterial({ map: plasterTex, roughness: 0.90, metalness: 0.0 });
  const matWallTrim = new THREE.MeshStandardMaterial({ color: 0xe8d9bf, roughness: 0.84, metalness: 0.0 });
  const matBaseboardCap = new THREE.MeshStandardMaterial({ color: 0xd4b68c, roughness: 0.80, metalness: 0.0 });
  const matWindowFrame = new THREE.MeshStandardMaterial({ color: 0xf7f1e6, roughness: 0.78, metalness: 0.0 });
  const matCurtain = new THREE.MeshStandardMaterial({ color: 0xf9f3e7, roughness: 0.94, metalness: 0.0 });
  const matCurtainInner = new THREE.MeshStandardMaterial({ color: 0xf1e7d5, roughness: 0.95, metalness: 0.0 });
  const matDeskTop = new THREE.MeshStandardMaterial({ color: 0xe4c49c, roughness: 0.76, metalness: 0.0 });
  const matDeskLeg = new THREE.MeshStandardMaterial({ color: 0xd5ad7d, roughness: 0.80, metalness: 0.0 });
  const matDivider = new THREE.MeshStandardMaterial({ color: 0xeae2d2, roughness: 0.94, metalness: 0.0 });
  const matBezel = new THREE.MeshStandardMaterial({ color: 0x3f3c38, roughness: 0.62, metalness: 0.06 });
  const matKeyboard = new THREE.MeshStandardMaterial({ map: makeKeyboardTexture(), roughness: 0.82, metalness: 0.0 });
  const matMouse = new THREE.MeshStandardMaterial({ color: 0xf4ede1, roughness: 0.78, metalness: 0.0 });
  const matDarkOak = new THREE.MeshStandardMaterial({ color: 0xb98552, roughness: 0.78, metalness: 0.0 });
  const matCreamWood = new THREE.MeshStandardMaterial({ color: 0xf0e5d2, roughness: 0.82, metalness: 0.0 });
  const matCork = new THREE.MeshStandardMaterial({ color: 0xd4b185, roughness: 0.95, metalness: 0.0 });
  const matTerracotta = new THREE.MeshStandardMaterial({ color: 0xcc7252, roughness: 0.84, metalness: 0.0 });
  const matOchrePot = new THREE.MeshStandardMaterial({ color: 0xd9a75c, roughness: 0.84, metalness: 0.0 });
  const matSagePot = new THREE.MeshStandardMaterial({ color: 0x8ea995, roughness: 0.84, metalness: 0.0 });
  const matSoil = new THREE.MeshStandardMaterial({ color: 0x5c4433, roughness: 0.96, metalness: 0.0 });
  const matTrunk = new THREE.MeshStandardMaterial({ color: 0x8a613f, roughness: 0.90, metalness: 0.0 });
  const matCoffeeLiquid = new THREE.MeshStandardMaterial({ color: 0x543624, roughness: 0.45, metalness: 0.0 });
  const matChromeWarm = new THREE.MeshStandardMaterial({ color: 0xded6c8, roughness: 0.34, metalness: 0.42 });
  const matBrassWarm = new THREE.MeshStandardMaterial({ color: 0xdcb472, roughness: 0.48, metalness: 0.24 });

  // 多层次植物叶色（深森绿、中橄榄、暖鲜绿、嫩黄绿）
  const matLeafDeep = new THREE.MeshStandardMaterial({ color: 0x3e6b44, roughness: 0.84, metalness: 0.0 });
  const matLeafMid = new THREE.MeshStandardMaterial({ color: 0x5b8d56, roughness: 0.82, metalness: 0.0 });
  const matLeafFresh = new THREE.MeshStandardMaterial({ color: 0x79aa68, roughness: 0.80, metalness: 0.0 });
  const matLeafBright = new THREE.MeshStandardMaterial({ color: 0x95bc76, roughness: 0.80, metalness: 0.0 });
  const matSucculent = new THREE.MeshStandardMaterial({ color: 0x7ca68c, roughness: 0.84, metalness: 0.0 });
  const matSucculentLight = new THREE.MeshStandardMaterial({ color: 0x9ac0a6, roughness: 0.84, metalness: 0.0 });
  const leafPalette = [matLeafDeep, matLeafMid, matLeafFresh, matLeafBright];

  // 8 色柔和工位椅面料（同色系微差，统一和谐）
  const chairMats = [
    new THREE.MeshStandardMaterial({ color: 0xdccbb5, roughness: 0.92, metalness: 0.0 }), // 燕麦米
    new THREE.MeshStandardMaterial({ color: 0x9ab09c, roughness: 0.92, metalness: 0.0 }), // 豆沙绿
    new THREE.MeshStandardMaterial({ color: 0xd4967d, roughness: 0.92, metalness: 0.0 }), // 暖陶粉
    new THREE.MeshStandardMaterial({ color: 0x95adc0, roughness: 0.92, metalness: 0.0 }), // 雾海蓝
    new THREE.MeshStandardMaterial({ color: 0xd2b898, roughness: 0.92, metalness: 0.0 }), // 焦糖米
    new THREE.MeshStandardMaterial({ color: 0xaab99c, roughness: 0.92, metalness: 0.0 }), // 鼠尾草
    new THREE.MeshStandardMaterial({ color: 0xcf9b98, roughness: 0.92, metalness: 0.0 }), // 干玫瑰
    new THREE.MeshStandardMaterial({ color: 0x8faea8, roughness: 0.92, metalness: 0.0 }), // 灰湖青
  ];
  const padMats = [
    new THREE.MeshStandardMaterial({ color: 0x7d9e8e, roughness: 0.92 }),
    new THREE.MeshStandardMaterial({ color: 0xc98268, roughness: 0.92 }),
    new THREE.MeshStandardMaterial({ color: 0x869db4, roughness: 0.92 }),
    new THREE.MeshStandardMaterial({ color: 0xcbb279, roughness: 0.92 }),
    new THREE.MeshStandardMaterial({ color: 0x9c8ea6, roughness: 0.92 }),
  ];
  const propAccentMats = [
    new THREE.MeshStandardMaterial({ color: 0xdc6a4d, roughness: 0.74 }), // 暖红陶
    new THREE.MeshStandardMaterial({ color: 0x54a9a8, roughness: 0.74 }), // 青绿
    new THREE.MeshStandardMaterial({ color: 0xebb94d, roughness: 0.74 }), // 芥末黄
    new THREE.MeshStandardMaterial({ color: 0xf7f1e5, roughness: 0.76 }), // 奶油白
    new THREE.MeshStandardMaterial({ color: 0xd98fa0, roughness: 0.78 }), // 柔和粉
    new THREE.MeshStandardMaterial({ color: 0x7398ba, roughness: 0.76 }), // 柔靛蓝
  ];
  const propAccentHex = [0xdc6a4d, 0x54a9a8, 0xebb94d, 0xf7f1e5, 0xd98fa0, 0x7398ba];
  const stickyHex = [0xfde284, 0xf8aba2, 0xaee6ca, 0xb8daf6, 0xfcd29f, 0xded0f6];

  // 显示器代码屏：色调与亮度微差
  const screenMeta: Array<{ emissive: number; intensity: number }> = [
    { emissive: 0x5ae2eb, intensity: 0.66 },
    { emissive: 0x6ce4be, intensity: 0.72 },
    { emissive: 0xebb47a, intensity: 0.62 },
    { emissive: 0x7db8f5, intensity: 0.68 },
    { emissive: 0xf0dfc2, intensity: 0.36 }, // 暖纸看板视图，降低自发光避免过曝
    { emissive: 0x62d6cc, intensity: 0.64 },
  ];
  const screenBaseEmissive = screenMeta.map((m) => m.intensity);
  const screenMats = codeTexes.map((tex, idx) => new THREE.MeshStandardMaterial({
    map: tex,
    emissive: new THREE.Color(screenMeta[idx].emissive),
    emissiveMap: tex,
    emissiveIntensity: screenMeta[idx].intensity,
    roughness: 0.32,
    metalness: 0.0,
  }));

  const lampBulbMats: THREE.MeshStandardMaterial[] = [];
  const makeLampBulbMat = () => {
    const m = new THREE.MeshStandardMaterial({
      color: 0xfff2ca,
      emissive: new THREE.Color(0xffb858),
      emissiveIntensity: 1.55,
      roughness: 0.36,
    });
    lampBulbMats.push(m);
    return m;
  };
  const deskBulbMat = makeLampBulbMat();
  const pendantBulbMat = makeLampBulbMat();

  const lampHaloMats: THREE.SpriteMaterial[] = [];
  const lampHaloBaseOpacities: number[] = [];
  const addWarmHalo = (parent: THREE.Object3D, x: number, y: number, z: number, size: number, baseOpacity: number) => {
    const mat = new THREE.SpriteMaterial({
      map: warmHaloTex,
      color: 0xffd28e,
      transparent: true,
      opacity: baseOpacity,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    lampHaloMats.push(mat);
    lampHaloBaseOpacities.push(baseOpacity);
    const sp = new THREE.Sprite(mat);
    sp.position.set(x, y, z);
    sp.scale.set(size, size, 1);
    parent.add(sp);
  };

  // InstancedMesh 批处理集合（显著压缩 draw call，稳住 60fps）
  const deskLegBatch = new InstancedBatch();
  const stickyBatch = new InstancedBatch();
  const bookBatch = new InstancedBatch();
  const penBatch = new InstancedBatch();
  const mugBodyBatch = new InstancedBatch();
  const mugHandleBatch = new InstancedBatch();
  const mugLiquidBatch = new InstancedBatch();
  const vineLeafBatch = new InstancedBatch();

  // ---------- 1. 地板与切片底座 ----------
  const roomW = ROOM_HALF_X * 2;
  const roomD = ROOM_HALF_Z * 2;

  const floorSlab = new THREE.Mesh(
    new RoundedBoxGeometry(roomW + WALL_THICK, FLOOR_THICK, roomD + WALL_THICK, 3, 0.06),
    matSlabEdge,
  );
  floorSlab.position.set(-WALL_THICK / 2, -FLOOR_THICK / 2 - 0.004, -WALL_THICK / 2);
  floorSlab.receiveShadow = true;
  room.add(floorSlab);

  const floorTop = new THREE.Mesh(new THREE.PlaneGeometry(roomW, roomD), matFloor);
  floorTop.rotation.x = -Math.PI / 2;
  floorTop.position.y = 0;
  floorTop.receiveShadow = true;
  room.add(floorTop);

  // 窗光洒在暖木地板上的斜向柔光斑
  const windowFloorMat = new THREE.MeshBasicMaterial({
    map: floorLightTex,
    transparent: true,
    opacity: 0.90,
    depthWrite: false,
  });
  const floorWindowGlow = new THREE.Mesh(new THREE.PlaneGeometry(9.2, 6.2), windowFloorMat);
  floorWindowGlow.rotation.x = -Math.PI / 2;
  floorWindowGlow.position.set(-2.75, 0.004, 0.18);
  room.add(floorWindowGlow);

  // 左窗轻柔斜射冷蓝体积光带（极低透明、不洗白墙面）
  const sunShaftMat = new THREE.MeshBasicMaterial({
    map: makeSunShaftTexture(),
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  const sunShaft = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 5.1), sunShaftMat);
  sunShaft.position.set(-4.35, 1.52, -0.05);
  sunShaft.rotation.set(-Math.PI / 2, -0.44, 0);
  room.add(sunShaft);

  // ---------- 2. 两面后墙 + 双层圆润踢脚线/顶线 + 左墙大窗与远景 ----------
  const rightWall = new THREE.Mesh(
    new RoundedBoxGeometry(roomW + WALL_THICK, WALL_HEIGHT, WALL_THICK, 3, 0.04),
    matWall,
  );
  rightWall.position.set(-WALL_THICK / 2, WALL_HEIGHT / 2, -ROOM_HALF_Z - WALL_THICK / 2);
  rightWall.receiveShadow = true;
  room.add(rightWall);

  // 后墙双层踢脚线 + 顶部收边线条
  const rightBaseboard = new THREE.Mesh(
    new RoundedBoxGeometry(roomW, 0.18, 0.055, 2, 0.015),
    matWallTrim,
  );
  rightBaseboard.position.set(0, 0.09, -ROOM_HALF_Z + 0.024);
  rightBaseboard.receiveShadow = true;
  const rightBaseCap = new THREE.Mesh(
    new RoundedBoxGeometry(roomW, 0.032, 0.068, 2, 0.01),
    matBaseboardCap,
  );
  rightBaseCap.position.set(0, 0.185, -ROOM_HALF_Z + 0.028);
  const rightTopTrim = new THREE.Mesh(
    new RoundedBoxGeometry(roomW + WALL_THICK, 0.065, WALL_THICK + 0.04, 2, 0.018),
    matWallTrim,
  );
  rightTopTrim.position.set(-WALL_THICK / 2, WALL_HEIGHT + 0.015, -ROOM_HALF_Z - WALL_THICK / 2 + 0.01);
  room.add(rightBaseboard, rightBaseCap, rightTopTrim);

  // 左墙围绕大窗分段构建（窗洞范围 Z ∈ [-2.85, +2.55], Y ∈ [0.72, 3.16]）
  const winZ1 = -2.85;
  const winZ2 = 2.55;
  const winY1 = 0.72;
  const winY2 = 3.16;
  const leftX = -ROOM_HALF_X - WALL_THICK / 2;

  const addLeftWallSeg = (zStart: number, zEnd: number, yStart: number, yEnd: number) => {
    const segD = zEnd - zStart;
    const segH = yEnd - yStart;
    const mesh = new THREE.Mesh(
      new RoundedBoxGeometry(WALL_THICK, segH, segD, 2, 0.025),
      matWall,
    );
    mesh.position.set(leftX, (yStart + yEnd) / 2, (zStart + zEnd) / 2);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    room.add(mesh);
  };
  addLeftWallSeg(-ROOM_HALF_Z - WALL_THICK, winZ1, 0, WALL_HEIGHT);
  addLeftWallSeg(winZ2, ROOM_HALF_Z, 0, WALL_HEIGHT);
  addLeftWallSeg(winZ1, winZ2, 0, winY1);
  addLeftWallSeg(winZ1, winZ2, winY2, WALL_HEIGHT);

  const leftBaseboard = new THREE.Mesh(
    new RoundedBoxGeometry(0.055, 0.18, roomD, 2, 0.015),
    matWallTrim,
  );
  leftBaseboard.position.set(-ROOM_HALF_X + 0.024, 0.09, 0);
  leftBaseboard.receiveShadow = true;
  const leftBaseCap = new THREE.Mesh(
    new RoundedBoxGeometry(0.068, 0.032, roomD, 2, 0.01),
    matBaseboardCap,
  );
  leftBaseCap.position.set(-ROOM_HALF_X + 0.028, 0.185, 0);
  const leftTopTrim = new THREE.Mesh(
    new RoundedBoxGeometry(WALL_THICK + 0.04, 0.065, roomD + WALL_THICK, 2, 0.018),
    matWallTrim,
  );
  leftTopTrim.position.set(leftX + 0.01, WALL_HEIGHT + 0.015, -WALL_THICK / 2);
  room.add(leftBaseboard, leftBaseCap, leftTopTrim);

  // 大窗：柔和窗外远景（淡蓝天+云+远处楼宇剪影+圆树冠）+ 略退后造景深感
  const winW = winZ2 - winZ1;
  const winH = winY2 - winY1;
  const winZC = (winZ1 + winZ2) / 2;
  const winYC = (winY1 + winY2) / 2;

  const windowSkyMat = new THREE.MeshBasicMaterial({ map: skyTex });
  const skyPlane = new THREE.Mesh(new THREE.PlaneGeometry(winW + 0.24, winH + 0.18), windowSkyMat);
  skyPlane.rotation.y = Math.PI / 2;
  skyPlane.position.set(-ROOM_HALF_X - WALL_THICK - 0.04, winYC, winZC);
  room.add(skyPlane);

  // 淡淡的玻璃柔反光层（微弱通透感，不遮远景）
  const glassPane = new THREE.Mesh(
    new THREE.PlaneGeometry(winW, winH),
    new THREE.MeshStandardMaterial({
      color: 0xe6f4ff,
      transparent: true,
      opacity: 0.09,
      roughness: 0.12,
      metalness: 0.05,
      depthWrite: false,
    }),
  );
  glassPane.rotation.y = Math.PI / 2;
  glassPane.position.set(-ROOM_HALF_X - 0.12, winYC, winZC);
  room.add(glassPane);

  // 窗台板 & 窗框与竖棂
  const sill = new THREE.Mesh(
    new RoundedBoxGeometry(0.46, 0.085, winW + 0.30, 3, 0.025),
    matWindowFrame,
  );
  sill.position.set(-ROOM_HALF_X + 0.04, winY1 - 0.02, winZC);
  sill.castShadow = true;
  sill.receiveShadow = true;
  room.add(sill);

  const topFrame = new THREE.Mesh(
    new RoundedBoxGeometry(0.32, 0.09, winW + 0.16, 2, 0.02),
    matWindowFrame,
  );
  topFrame.position.set(-ROOM_HALF_X - 0.06, winY2 + 0.02, winZC);
  room.add(topFrame);

  for (const mz of [winZ1, winZ1 + winW / 3, winZ1 + (winW * 2) / 3, winZ2]) {
    const mullion = new THREE.Mesh(
      new RoundedBoxGeometry(0.11, winH, 0.085, 2, 0.02),
      matWindowFrame,
    );
    mullion.position.set(-ROOM_HALF_X - 0.09, winYC, mz);
    mullion.castShadow = true;
    room.add(mullion);
  }
  const crossBar = new THREE.Mesh(
    new RoundedBoxGeometry(0.08, 0.075, winW, 2, 0.02),
    matWindowFrame,
  );
  crossBar.position.set(-ROOM_HALF_X - 0.09, winY1 + winH * 0.66, winZC);
  crossBar.castShadow = true;
  room.add(crossBar);

  // 窗帘杆 + 木端头 + 挂环 + 加强褶皱感双层垂坠窗帘 + 绑带
  const rodLen = winW + 1.44;
  const rod = new THREE.Mesh(
    new THREE.CylinderGeometry(0.025, 0.025, rodLen, 12),
    matDarkOak,
  );
  rod.rotation.x = Math.PI / 2;
  rod.position.set(-ROOM_HALF_X + 0.13, winY2 + 0.22, winZC);
  room.add(rod);

  const finialGeo = new THREE.SphereGeometry(0.052, 12, 10);
  const ringGeo = new THREE.TorusGeometry(0.036, 0.008, 6, 12);
  for (const side of [-1, 1]) {
    const finial = new THREE.Mesh(finialGeo, matDarkOak);
    finial.position.set(-ROOM_HALF_X + 0.13, winY2 + 0.22, winZC + side * (rodLen / 2 + 0.02));
    room.add(finial);
  }

  const curtainFoldGeo = new THREE.CapsuleGeometry(0.082, 2.58, 8, 14);
  const tieBackGeo = new THREE.TorusGeometry(0.20, 0.022, 8, 16, Math.PI * 1.15);
  for (const side of [-1, 1]) {
    const baseZ = side < 0 ? winZ1 - 0.10 : winZ2 + 0.10;
    for (let f = 0; f < 6; f++) {
      const isOuter = f % 2 === 0;
      const fold = new THREE.Mesh(curtainFoldGeo, isOuter ? matCurtain : matCurtainInner);
      const fz = baseZ + side * (f * 0.098 - 0.22);
      const fx = -ROOM_HALF_X + 0.13 + (isOuter ? 0.048 : -0.004) + Math.sin(f * 1.3) * 0.014;
      fold.position.set(fx, winY2 - 1.17, fz);
      fold.scale.set(isOuter ? 0.78 : 0.68, 1.0, 0.96);
      fold.rotation.z = side < 0 ? (f < 2 ? -0.015 : 0.01) : (f < 2 ? 0.015 : -0.01);
      fold.castShadow = isOuter;
      fold.receiveShadow = true;
      room.add(fold);

      if (f % 2 === 0) {
        const ring = new THREE.Mesh(ringGeo, matBrassWarm);
        ring.position.set(-ROOM_HALF_X + 0.13, winY2 + 0.22, fz);
        room.add(ring);
      }
    }
    // 窗帘束腰绑带
    const tie = new THREE.Mesh(tieBackGeo, matBaseboardCap);
    tie.position.set(-ROOM_HALF_X + 0.11, winY1 + 0.72, baseZ + side * 0.02);
    tie.rotation.set(Math.PI / 2, 0, side < 0 ? -0.35 : 0.35);
    tie.scale.set(0.62, 1.55, 1.0);
    room.add(tie);
  }

  // 窗台小盆栽排（5 盆不同器型/植物形态，沿窗台错落摆放）
  const sillPlants: Array<{ z: number; scale: number; pot: THREE.Material; kind: "succulent" | "herb" | "leafy" }> = [
    { z: winZ1 + 0.42, scale: 0.78, pot: matTerracotta, kind: "leafy" },
    { z: winZ1 + 1.48, scale: 0.66, pot: matCreamWood, kind: "succulent" },
    { z: winZC - 0.06, scale: 0.74, pot: matSagePot, kind: "herb" },
    { z: winZ2 - 1.52, scale: 0.64, pot: matOchrePot, kind: "succulent" },
    { z: winZ2 - 0.46, scale: 0.80, pot: matTerracotta, kind: "leafy" },
  ];
  for (const sp of sillPlants) {
    if (sp.kind === "succulent") {
      addSucculentPot(room, -ROOM_HALF_X + 0.08, winY1 + 0.022, sp.z, sp.scale, sp.pot, matSoil, matSucculent, matSucculentLight);
    } else if (sp.kind === "herb") {
      addSmallLeafyPot(room, -ROOM_HALF_X + 0.08, winY1 + 0.022, sp.z, sp.scale, sp.pot, matSoil, [matLeafFresh, matLeafBright], true);
    } else {
      addSmallLeafyPot(room, -ROOM_HALF_X + 0.08, winY1 + 0.022, sp.z, sp.scale, sp.pot, matSoil, [matLeafMid, matLeafFresh], false);
    }
  }

  // ---------- 3. 共享几何搭建 25 套差异化工位（种子按座位固定，桌面留呼吸感） ----------
  const deskTopGeo = new RoundedBoxGeometry(DESK_W, 0.078, DESK_D, 4, 0.028);
  const deskLegGeo = new THREE.CylinderGeometry(0.042, 0.032, DESK_TOP_Y - 0.045, 12);
  const dividerGeo = new RoundedBoxGeometry(DESK_W - 0.04, 0.30, 0.052, 3, 0.02);

  const monBodyGeo = new RoundedBoxGeometry(0.68, 0.42, 0.06, 3, 0.022);
  const monScreenGeo = new THREE.PlaneGeometry(0.61, 0.35);
  const monNeckGeo = new THREE.CylinderGeometry(0.033, 0.040, 0.17, 10);
  const monBaseGeo = new RoundedBoxGeometry(0.26, 0.028, 0.16, 2, 0.012);

  const kbGeo = new RoundedBoxGeometry(0.42, 0.028, 0.145, 2, 0.011);
  const mouseGeo = new THREE.SphereGeometry(0.038, 10, 8);
  const padGeo = new RoundedBoxGeometry(0.66, 0.010, 0.28, 2, 0.005);

  const chairSeatGeo = new RoundedBoxGeometry(0.54, 0.096, 0.52, 4, 0.042);
  const chairBackGeo = new RoundedBoxGeometry(0.53, 0.40, 0.106, 4, 0.048);
  const chairStemGeo = new THREE.CylinderGeometry(0.038, 0.042, 0.35, 10);
  const chairSpokeGeo = new RoundedBoxGeometry(0.49, 0.042, 0.054, 2, 0.016);

  // 共享桌面小道具几何体
  const mugGeo = new THREE.CylinderGeometry(0.044, 0.039, 0.084, 12);
  const mugHandleGeo = new THREE.TorusGeometry(0.025, 0.0075, 6, 12, Math.PI);
  const mugLiquidGeo = new THREE.CircleGeometry(0.036, 10);
  const paperGeo = new RoundedBoxGeometry(0.18, 0.014, 0.23, 2, 0.004);
  const notebookCoverGeo = new RoundedBoxGeometry(0.175, 0.024, 0.225, 2, 0.007);
  const notebookPageGeo = new RoundedBoxGeometry(0.162, 0.018, 0.212, 2, 0.003);
  const penCupGeo = new THREE.CylinderGeometry(0.040, 0.036, 0.096, 12);
  const penGeo = new THREE.CylinderGeometry(0.0068, 0.0068, 0.132, 6);
  const phoneStandBaseGeo = new RoundedBoxGeometry(0.072, 0.014, 0.088, 2, 0.005);
  const phoneStandBackGeo = new RoundedBoxGeometry(0.068, 0.095, 0.014, 2, 0.005);
  const phoneBodyGeo = new RoundedBoxGeometry(0.058, 0.108, 0.012, 2, 0.004);
  const phoneScreenGeo = new THREE.PlaneGeometry(0.048, 0.088);
  const calBaseGeo = new RoundedBoxGeometry(0.125, 0.012, 0.072, 2, 0.004);
  const calCardGeo = new RoundedBoxGeometry(0.118, 0.105, 0.014, 2, 0.004);
  const calHeaderGeo = new RoundedBoxGeometry(0.119, 0.026, 0.016, 2, 0.003);
  const tissueBoxGeo = new RoundedBoxGeometry(0.185, 0.074, 0.112, 3, 0.016);
  const tissueSlotGeo = new RoundedBoxGeometry(0.085, 0.008, 0.024, 2, 0.003);
  const tissuePuffGeo = new THREE.SphereGeometry(0.034, 10, 8);
  const hpStandBaseGeo = new THREE.CylinderGeometry(0.056, 0.062, 0.018, 12);
  const hpStandStemGeo = new THREE.CylinderGeometry(0.012, 0.014, 0.215, 8);
  const hpBandGeo = new THREE.TorusGeometry(0.066, 0.011, 8, 16, Math.PI);
  const hpCupGeo = new THREE.CylinderGeometry(0.034, 0.034, 0.026, 12);
  const lampBaseGeo = new THREE.CylinderGeometry(0.076, 0.084, 0.028, 14);
  const lampArmGeo = new THREE.CylinderGeometry(0.013, 0.014, 0.28, 8);
  const lampShadeGeo = new THREE.ConeGeometry(0.096, 0.122, 16, 1, false);
  const lampBulbGeo = new THREE.SphereGeometry(0.038, 10, 8);
  const stickyGeo = new THREE.PlaneGeometry(0.074, 0.074);

  const paperMat = new THREE.MeshStandardMaterial({ color: 0xfbf7ef, roughness: 0.92 });
  const tissueMat = new THREE.MeshStandardMaterial({ color: 0xfffcf6, roughness: 0.96 });
  const lampMetalMat = new THREE.MeshStandardMaterial({ color: 0xdfb97a, roughness: 0.52, metalness: 0.18 });
  const phoneLitMat = new THREE.MeshStandardMaterial({
    color: 0x8be2ef,
    emissive: 0x56c8dc,
    emissiveIntensity: 0.52,
    roughness: 0.35,
  });

  const chairs = new Map<number, ChairRig>();

  for (const s of RAW_SEATS) {
    const rng = makeSeededRng(s.id * 197 + 313);
    const deskGroup = new THREE.Group();
    deskGroup.position.set(s.deskX, 0, s.deskZ);
    deskGroup.rotation.y = s.facing === 0 ? Math.PI : 0;
    deskGroup.updateMatrix();
    const deskMat4 = deskGroup.matrix.clone();
    room.add(deskGroup);

    // 圆角厚桌面
    const top = new THREE.Mesh(deskTopGeo, matDeskTop);
    top.position.y = DESK_TOP_Y - 0.039;
    top.castShadow = true;
    top.receiveShadow = true;
    deskGroup.add(top);

    // 四条粗壮可爱木腿（走 InstancedMesh 批处理）
    for (const lx of [-DESK_W / 2 + 0.10, DESK_W / 2 - 0.10]) {
      for (const lz of [-DESK_D / 2 + 0.09, DESK_D / 2 - 0.09]) {
        deskLegBatch.addLocal(deskMat4, lx, (DESK_TOP_Y - 0.045) / 2, lz);
      }
    }

    // 桌面背侧圆角毛毡隔板
    const divider = new THREE.Mesh(dividerGeo, matDivider);
    divider.position.set(0, DESK_TOP_Y + 0.14, -DESK_D / 2 + 0.028);
    divider.castShadow = true;
    divider.receiveShadow = true;
    deskGroup.add(divider);

    // 放大可读显示器（6 套差异化代码屏色调与亮度）
    const monGroup = new THREE.Group();
    monGroup.position.set(-0.02, DESK_TOP_Y, -0.16);
    const base = new THREE.Mesh(monBaseGeo, matBezel);
    base.position.y = 0.014;
    base.castShadow = true;
    const neck = new THREE.Mesh(monNeckGeo, matBezel);
    neck.position.set(0, 0.10, -0.022);
    const panelPivot = new THREE.Group();
    panelPivot.position.set(0, 0.34, 0);
    panelPivot.rotation.x = -0.09;
    const body = new THREE.Mesh(monBodyGeo, matBezel);
    body.castShadow = true;
    const screenIdx = Math.floor(rng() * screenMats.length);
    const screen = new THREE.Mesh(monScreenGeo, screenMats[screenIdx]);
    screen.position.z = 0.032;
    panelPivot.add(body, screen);
    monGroup.add(base, neck, panelPivot);
    deskGroup.add(monGroup);

    // 鼠标垫 + 键盘 + 小鼠标
    const pad = new THREE.Mesh(padGeo, padMats[Math.floor(rng() * padMats.length)]);
    pad.position.set(0.02, DESK_TOP_Y + 0.005, 0.195);
    pad.receiveShadow = true;
    const kb = new THREE.Mesh(kbGeo, matKeyboard);
    kb.position.set(-0.05, DESK_TOP_Y + 0.019, 0.205);
    kb.castShadow = true;
    const mouse = new THREE.Mesh(mouseGeo, matMouse);
    mouse.position.set(0.26, DESK_TOP_Y + 0.025, 0.205);
    mouse.scale.set(0.85, 0.55, 1.25);
    deskGroup.add(pad, kb, mouse);

    // ---------- 工位随机差异化小物（4 个角区仅选 2~3 个放道具，保留桌面呼吸感） ----------
    // 前区道具（适合矮小物：水杯、纸张/笔记本、手机支架）
    const frontLeftUsed = rng() < 0.72;
    const frontRightUsed = rng() < 0.76;
    const mugOnRight = rng() < 0.62;

    const placeMug = (mx: number, mz: number) => {
      const colHex = propAccentHex[Math.floor(rng() * propAccentHex.length)];
      const rotY = (rng() - 0.5) * 1.6;
      mugBodyBatch.addLocal(deskMat4, mx, DESK_TOP_Y + 0.042, mz, 0, rotY, 0, 1, 1, 1, colHex);
      mugHandleBatch.addLocal(
        deskMat4,
        mx + Math.cos(rotY) * 0.041,
        DESK_TOP_Y + 0.042,
        mz - Math.sin(rotY) * 0.041,
        0,
        rotY,
        -Math.PI / 2,
        1,
        1,
        1,
        colHex,
      );
      mugLiquidBatch.addLocal(deskMat4, mx, DESK_TOP_Y + 0.079, mz, -Math.PI / 2, 0, 0);
    };

    const placePaperOrNotebook = (px: number, pz: number) => {
      const rotY = (rng() - 0.5) * 0.32;
      if (rng() < 0.52) {
        // 彩色精装笔记本 + 奶油内页
        const nb = new THREE.Group();
        nb.position.set(px, DESK_TOP_Y, pz);
        nb.rotation.y = rotY;
        const covMat = propAccentMats[Math.floor(rng() * propAccentMats.length)];
        const cov = new THREE.Mesh(notebookCoverGeo, covMat);
        cov.position.y = 0.012;
        cov.receiveShadow = true;
        const pages = new THREE.Mesh(notebookPageGeo, paperMat);
        pages.position.set(0.008, 0.013, 0);
        nb.add(cov, pages);
        deskGroup.add(nb);
      } else {
        // 轻微错落的纸张叠
        for (let p = 0; p < 2; p++) {
          const paper = new THREE.Mesh(paperGeo, paperMat);
          paper.position.set(px, DESK_TOP_Y + 0.007 + p * 0.014, pz);
          paper.rotation.y = rotY + (p === 0 ? 0.06 : -0.14);
          paper.receiveShadow = true;
          deskGroup.add(paper);
        }
      }
    };

    const placePhoneStand = (px: number, pz: number) => {
      const stand = new THREE.Group();
      stand.position.set(px, DESK_TOP_Y, pz);
      stand.rotation.y = px > 0 ? -0.34 : 0.34;
      const sBase = new THREE.Mesh(phoneStandBaseGeo, matCreamWood);
      sBase.position.y = 0.007;
      const sBack = new THREE.Mesh(phoneStandBackGeo, matCreamWood);
      sBack.position.set(0, 0.052, -0.012);
      sBack.rotation.x = -0.32;
      const pBody = new THREE.Mesh(phoneBodyGeo, matBezel);
      pBody.position.set(0, 0.062, 0.002);
      pBody.rotation.x = -0.32;
      const pScr = new THREE.Mesh(phoneScreenGeo, phoneLitMat);
      pScr.position.set(0, 0.063, 0.009);
      pScr.rotation.x = -0.32;
      stand.add(sBase, sBack, pBody, pScr);
      deskGroup.add(stand);
    };

    if (frontRightUsed) {
      if (mugOnRight) {
        placeMug(0.45 + (rng() - 0.5) * 0.05, 0.11 + (rng() - 0.5) * 0.05);
      } else if (rng() < 0.55) {
        placePhoneStand(0.46, 0.10);
      } else {
        placePaperOrNotebook(0.43, 0.09);
      }
    }
    if (frontLeftUsed) {
      if (!mugOnRight && rng() < 0.78) {
        placeMug(-0.45 + (rng() - 0.5) * 0.05, 0.12 + (rng() - 0.5) * 0.05);
      } else if (rng() < 0.65) {
        placePaperOrNotebook(-0.43, 0.09);
      } else {
        placePhoneStand(-0.46, 0.10);
      }
    }

    // 后区道具（选 1~2 侧放，确保每张桌子不会 4 个角全塞满）
    const backPool = ["lamp", "succulent", "pencup", "calendar", "tissue", "headphone"] as const;
    type BackProp = (typeof backPool)[number];
    const pickBackProp = (exclude?: BackProp): BackProp => {
      // 按权重偏向经典耐看的小物，耳机架/纸巾盒/台历分布自然
      const r = rng();
      let chosen: BackProp;
      if (r < 0.24) chosen = "lamp";
      else if (r < 0.44) chosen = "succulent";
      else if (r < 0.62) chosen = "pencup";
      else if (r < 0.76) chosen = "calendar";
      else if (r < 0.89) chosen = "tissue";
      else chosen = "headphone";
      if (chosen === exclude) {
        chosen = backPool[(backPool.indexOf(chosen) + 1) % backPool.length];
      }
      return chosen;
    };

    const placeBackProp = (kind: BackProp, sideX: number) => {
      const bz = -0.19 + (rng() - 0.5) * 0.03;
      if (kind === "lamp") {
        const lamp = new THREE.Group();
        lamp.position.set(sideX, DESK_TOP_Y, bz);
        lamp.rotation.y = sideX > 0 ? -0.58 : 0.58;
        const lBase = new THREE.Mesh(lampBaseGeo, lampMetalMat);
        lBase.position.y = 0.014;
        const lArm = new THREE.Mesh(lampArmGeo, lampMetalMat);
        lArm.position.set(0, 0.145, -0.022);
        lArm.rotation.x = -0.18;
        const shadeMat = propAccentMats[Math.floor(rng() * 3)];
        const shade = new THREE.Mesh(lampShadeGeo, shadeMat);
        shade.position.set(0, 0.285, 0.056);
        shade.rotation.x = 0.45;
        shade.castShadow = true;
        const bulb = new THREE.Mesh(lampBulbGeo, deskBulbMat);
        bulb.position.set(0, 0.246, 0.066);
        lamp.add(lBase, lArm, shade, bulb);
        // 柔和台灯光晕（略加强氛围、不过曝）
        addWarmHalo(lamp, 0, 0.21, 0.08, 0.46, 0.26);
        deskGroup.add(lamp);
      } else if (kind === "succulent") {
        const potMat = rng() < 0.5 ? matTerracotta : rng() < 0.5 ? matCreamWood : matSagePot;
        addSucculentPot(deskGroup, sideX, DESK_TOP_Y, bz, 0.46, potMat, matSoil, matSucculent, matSucculentLight);
      } else if (kind === "pencup") {
        const cup = new THREE.Mesh(penCupGeo, propAccentMats[Math.floor(rng() * propAccentMats.length)]);
        cup.position.set(sideX, DESK_TOP_Y + 0.048, bz);
        deskGroup.add(cup);
        for (let p = 0; p < 3; p++) {
          penBatch.addLocal(
            deskMat4,
            sideX + (p - 1) * 0.015,
            DESK_TOP_Y + 0.108,
            bz + (p % 2) * 0.011,
            (p % 2 === 0 ? 0.08 : -0.08),
            0,
            (p - 1) * 0.18,
            1,
            1,
            1,
            propAccentHex[(s.id + p) % propAccentHex.length],
          );
        }
      } else if (kind === "calendar") {
        const cal = new THREE.Group();
        cal.position.set(sideX, DESK_TOP_Y, bz + 0.02);
        cal.rotation.y = sideX > 0 ? -0.32 : 0.32;
        const cBase = new THREE.Mesh(calBaseGeo, matDarkOak);
        cBase.position.y = 0.006;
        const cFront = new THREE.Mesh(calCardGeo, paperMat);
        cFront.position.set(0, 0.056, 0.014);
        cFront.rotation.x = -0.22;
        const cBack = new THREE.Mesh(calCardGeo, matCreamWood);
        cBack.position.set(0, 0.056, -0.014);
        cBack.rotation.x = 0.22;
        const cHead = new THREE.Mesh(calHeaderGeo, propAccentMats[Math.floor(rng() * 3)]);
        cHead.position.set(0, 0.095, 0.006);
        cHead.rotation.x = -0.22;
        cal.add(cBase, cFront, cBack, cHead);
        deskGroup.add(cal);
      } else if (kind === "tissue") {
        const tb = new THREE.Group();
        tb.position.set(sideX * 0.96, DESK_TOP_Y, bz + 0.01);
        tb.rotation.y = (rng() - 0.5) * 0.30;
        const boxMat = rng() < 0.5 ? matCreamWood : propAccentMats[3 + (s.id % 3)];
        const box = new THREE.Mesh(tissueBoxGeo, boxMat);
        box.position.y = 0.037;
        const slot = new THREE.Mesh(tissueSlotGeo, matDarkOak);
        slot.position.y = 0.075;
        const puff = new THREE.Mesh(tissuePuffGeo, tissueMat);
        puff.position.set(0, 0.094, 0);
        puff.scale.set(1.15, 0.92, 0.55);
        puff.rotation.z = 0.22;
        tb.add(box, slot, puff);
        deskGroup.add(tb);
      } else {
        // 耳机架 + 头戴耳机
        const hp = new THREE.Group();
        hp.position.set(sideX, DESK_TOP_Y, bz);
        hp.rotation.y = sideX > 0 ? -0.45 : 0.45;
        const hBase = new THREE.Mesh(hpStandBaseGeo, matDarkOak);
        hBase.position.y = 0.009;
        const hStem = new THREE.Mesh(hpStandStemGeo, matDarkOak);
        hStem.position.y = 0.116;
        const hpMat = propAccentMats[Math.floor(rng() * propAccentMats.length)];
        const hBand = new THREE.Mesh(hpBandGeo, hpMat);
        hBand.position.y = 0.165;
        const cupL = new THREE.Mesh(hpCupGeo, hpMat);
        cupL.rotation.z = Math.PI / 2;
        cupL.position.set(-0.066, 0.145, 0);
        const cupR = new THREE.Mesh(hpCupGeo, hpMat);
        cupR.rotation.z = Math.PI / 2;
        cupR.position.set(0.066, 0.145, 0);
        hp.add(hBase, hStem, hBand, cupL, cupR);
        deskGroup.add(hp);
      }
    };

    const leftBackProp = pickBackProp();
    const putLeftBack = rng() < 0.72;
    const putRightBack = rng() < (putLeftBack ? 0.52 : 0.86);
    if (putLeftBack) {
      placeBackProp(leftBackProp, -0.46);
    }
    if (putRightBack) {
      placeBackProp(pickBackProp(putLeftBack ? leftBackProp : undefined), 0.46);
    }

    // 隔板彩色便签（InstancedMesh 批处理）
    if (rng() < 0.55) {
      const noteCount = rng() < 0.5 ? 2 : 3;
      const startX = rng() < 0.5 ? -0.42 : 0.20;
      for (let n = 0; n < noteCount; n++) {
        stickyBatch.addLocal(
          deskMat4,
          startX + n * 0.088,
          DESK_TOP_Y + 0.162 + (n % 2) * 0.024,
          -DESK_D / 2 + 0.058,
          0,
          0,
          (rng() - 0.5) * 0.22,
          1,
          1,
          1,
          stickyHex[Math.floor(rng() * stickyHex.length)],
        );
      }
    }

    // 椅子（柔和 8 色微差，同座位稳定）
    const chair = new THREE.Group();
    chair.position.set(s.seatX, 0, s.seatZ);
    chair.rotation.y = s.facing;
    const cMat = chairMats[(s.chairColorIdx + (s.id % 2) * 4) % chairMats.length];
    const seatMesh = new THREE.Mesh(chairSeatGeo, cMat);
    seatMesh.position.y = 0.40;
    seatMesh.castShadow = true;
    seatMesh.receiveShadow = true;
    const backMesh = new THREE.Mesh(chairBackGeo, cMat);
    backMesh.position.set(0, 0.66, -0.225);
    backMesh.rotation.x = -0.10;
    backMesh.castShadow = true;
    backMesh.receiveShadow = true;
    const stem = new THREE.Mesh(chairStemGeo, matBezel);
    stem.position.y = 0.195;
    const sp1 = new THREE.Mesh(chairSpokeGeo, matBezel);
    sp1.position.y = 0.042;
    const sp2 = new THREE.Mesh(chairSpokeGeo, matBezel);
    sp2.position.y = 0.042;
    sp2.rotation.y = Math.PI / 2;
    chair.add(seatMesh, backMesh, stem, sp1, sp2);
    room.add(chair);
    chairs.set(s.id, {
      group: chair,
      baseZ: s.seatZ,
      baseRotY: s.facing,
      sideSign: s.facing === 0 ? -1 : 1,
      swivelCur: 0,
      eggSpinActive: false,
    });
  }

  // ---------- 4. 共享打印机台（Pod 2 前排第 4 槽 (3.80, -2.10)） ----------
  const printerStation = new THREE.Group();
  printerStation.position.set(3.80, 0, -2.10);
  const printCab = new THREE.Mesh(
    new RoundedBoxGeometry(1.12, DESK_TOP_Y, 0.66, 4, 0.032),
    matCreamWood,
  );
  printCab.position.y = DESK_TOP_Y / 2;
  printCab.castShadow = true;
  printCab.receiveShadow = true;
  const printTop = new THREE.Mesh(
    new RoundedBoxGeometry(1.18, 0.068, 0.72, 3, 0.024),
    matDeskTop,
  );
  printTop.position.y = DESK_TOP_Y + 0.02;
  printTop.castShadow = true;
  const printerBody = new THREE.Mesh(
    new RoundedBoxGeometry(0.64, 0.32, 0.48, 4, 0.04),
    matMouse,
  );
  printerBody.position.set(-0.08, DESK_TOP_Y + 0.21, -0.02);
  printerBody.castShadow = true;
  const printerLid = new THREE.Mesh(
    new RoundedBoxGeometry(0.58, 0.045, 0.42, 2, 0.018),
    matBezel,
  );
  printerLid.position.set(-0.08, DESK_TOP_Y + 0.38, -0.02);
  const paperTray = new THREE.Mesh(
    new RoundedBoxGeometry(0.32, 0.028, 0.24, 2, 0.008),
    paperMat,
  );
  paperTray.position.set(-0.08, DESK_TOP_Y + 0.17, 0.25);
  const led = new THREE.Mesh(
    new THREE.SphereGeometry(0.021, 8, 8),
    new THREE.MeshBasicMaterial({ color: 0x4cd98c }),
  );
  led.position.set(0.14, DESK_TOP_Y + 0.30, 0.225);
  // 打印机台旁加一叠打印纸 + 文件夹盒
  const paperReam = new THREE.Mesh(new RoundedBoxGeometry(0.22, 0.075, 0.28, 2, 0.008), paperMat);
  paperReam.position.set(0.38, DESK_TOP_Y + 0.092, 0.05);
  paperReam.rotation.y = 0.06;
  printerStation.add(printCab, printTop, printerBody, printerLid, paperTray, led, paperReam);
  room.add(printerStation);

  // ---------- 5. 休息角升级：纹样地毯+流苏、3 撞色抱枕+搭毯沙发、丰富茶几、落地暖灯 ----------
  const rugGroup = new THREE.Group();
  rugGroup.position.set(5.50, 0.005, 2.05);
  const rug = new THREE.Mesh(new THREE.PlaneGeometry(2.80, 3.34), new THREE.MeshStandardMaterial({
    map: rugTex,
    roughness: 0.96,
    metalness: 0.0,
  }));
  rug.rotation.x = -Math.PI / 2;
  rug.receiveShadow = true;
  rugGroup.add(rug);
  // 地毯两端柔和织布流苏边
  const fringeGeo = new RoundedBoxGeometry(2.74, 0.008, 0.075, 2, 0.003);
  for (const fz of [-1.70, 1.70]) {
    const fringe = new THREE.Mesh(fringeGeo, matCurtain);
    fringe.position.set(0, 0.002, fz);
    rugGroup.add(fringe);
  }
  room.add(rugGroup);

  // 柔软圆润三人沙发（面向 -X）
  const sofa = new THREE.Group();
  sofa.position.set(6.24, 0, 2.05);
  sofa.rotation.y = -Math.PI / 2;
  const matSofa = new THREE.MeshStandardMaterial({ color: 0xd99675, roughness: 0.93 });
  const matSofaSeat = new THREE.MeshStandardMaterial({ color: 0xe3a788, roughness: 0.93 });
  const matBlanket = new THREE.MeshStandardMaterial({ color: 0xf5ebd8, roughness: 0.95 });
  const matBlanketStripe = new THREE.MeshStandardMaterial({ color: 0xc97053, roughness: 0.95 });

  const sofaBase = new THREE.Mesh(new RoundedBoxGeometry(2.38, 0.26, 0.96, 4, 0.08), matSofa);
  sofaBase.position.set(0, 0.22, 0);
  sofaBase.castShadow = true;
  sofaBase.receiveShadow = true;
  const sofaBack = new THREE.Mesh(new RoundedBoxGeometry(2.34, 0.62, 0.29, 4, 0.11), matSofa);
  sofaBack.position.set(0, 0.62, -0.35);
  sofaBack.castShadow = true;
  sofaBack.receiveShadow = true;
  sofa.add(sofaBase, sofaBack);

  for (const sx of [-0.67, 0, 0.67]) {
    const cushion = new THREE.Mesh(new RoundedBoxGeometry(0.65, 0.15, 0.70, 4, 0.06), matSofaSeat);
    cushion.position.set(sx, 0.37, 0.09);
    cushion.castShadow = true;
    cushion.receiveShadow = true;
    sofa.add(cushion);
  }
  for (const ax of [-1.11, 1.11]) {
    const arm = new THREE.Mesh(new RoundedBoxGeometry(0.25, 0.46, 0.94, 4, 0.09), matSofa);
    arm.position.set(ax, 0.44, 0.01);
    arm.castShadow = true;
    sofa.add(arm);
  }
  for (const fx of [-0.95, 0.95]) {
    for (const fz of [-0.34, 0.34]) {
      const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.032, 0.10, 10), matDarkOak);
      foot.position.set(fx, 0.05, fz);
      sofa.add(foot);
    }
  }
  // 3 个撞色软抱枕（芥末黄、青绿、奶油白，紧贴靠背不挡坐姿人物）
  const pillow1 = new THREE.Mesh(new RoundedBoxGeometry(0.38, 0.34, 0.14, 4, 0.06), propAccentMats[2]);
  pillow1.position.set(-0.79, 0.59, -0.14);
  pillow1.rotation.set(-0.20, 0.28, 0.14);
  pillow1.castShadow = true;
  const pillow2 = new THREE.Mesh(new RoundedBoxGeometry(0.36, 0.32, 0.14, 4, 0.06), propAccentMats[1]);
  pillow2.position.set(0.76, 0.58, -0.14);
  pillow2.rotation.set(-0.18, -0.25, -0.12);
  pillow2.castShadow = true;
  const pillow3 = new THREE.Mesh(new RoundedBoxGeometry(0.34, 0.30, 0.13, 4, 0.055), propAccentMats[3]);
  pillow3.position.set(-0.04, 0.56, -0.16);
  pillow3.rotation.set(-0.22, 0.08, -0.06);
  pillow3.castShadow = true;
  sofa.add(pillow1, pillow2, pillow3);

  // 柔软针织搭毯（自然搭在前侧扶手 ax = +1.11，完全避开座位且面向镜头清晰可见）
  const blanket = new THREE.Group();
  blanket.position.set(1.11, 0.67, 0.04);
  const bTop = new THREE.Mesh(new RoundedBoxGeometry(0.31, 0.065, 0.54, 4, 0.028), matBlanket);
  bTop.castShadow = true;
  const bTopStripe = new THREE.Mesh(new RoundedBoxGeometry(0.315, 0.068, 0.11, 3, 0.02), matBlanketStripe);
  bTopStripe.position.z = 0.14;
  const bOuter = new THREE.Mesh(new RoundedBoxGeometry(0.062, 0.42, 0.52, 4, 0.026), matBlanket);
  bOuter.position.set(0.145, -0.19, 0);
  bOuter.rotation.z = 0.08;
  bOuter.castShadow = true;
  const bOuterStripe = new THREE.Mesh(new RoundedBoxGeometry(0.066, 0.095, 0.525, 3, 0.02), matBlanketStripe);
  bOuterStripe.position.set(0.158, -0.32, 0);
  bOuterStripe.rotation.z = 0.08;
  const bInner = new THREE.Mesh(new RoundedBoxGeometry(0.058, 0.25, 0.48, 3, 0.022), matBlanket);
  bInner.position.set(-0.138, -0.11, 0.01);
  bInner.rotation.z = -0.10;
  blanket.add(bTop, bTopStripe, bOuter, bOuterStripe, bInner);
  sofa.add(blanket);
  room.add(sofa);

  // 圆润鹅卵石茶几 + 彩色杂志叠 + 双杯 + 小零食盘 + 迷你多肉
  const coffeeTable = new THREE.Group();
  coffeeTable.position.set(4.92, 0, 2.05);
  coffeeTable.updateMatrix();
  const ctMat4 = coffeeTable.matrix.clone();
  const ctTop = new THREE.Mesh(new THREE.CylinderGeometry(0.50, 0.48, 0.068, 28), matDeskTop);
  ctTop.scale.set(0.84, 1.0, 1.24);
  ctTop.position.y = 0.44;
  ctTop.castShadow = true;
  ctTop.receiveShadow = true;
  coffeeTable.add(ctTop);
  for (const [lx, lz] of [[-0.20, -0.32], [0.20, -0.32], [0, 0.36]]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.026, 0.43, 10), matDeskLeg);
    leg.position.set(lx, 0.215, lz);
    leg.castShadow = true;
    coffeeTable.add(leg);
  }
  // 杂志叠（带封面插画纹理）
  const ctMagBot = new THREE.Mesh(new RoundedBoxGeometry(0.24, 0.014, 0.30, 2, 0.004), propAccentMats[2]);
  ctMagBot.position.set(-0.08, 0.481, 0.16);
  ctMagBot.rotation.y = 0.08;
  const ctMagTop = new THREE.Mesh(
    new RoundedBoxGeometry(0.22, 0.014, 0.28, 2, 0.004),
    new THREE.MeshStandardMaterial({ map: magTex, roughness: 0.82 }),
  );
  ctMagTop.position.set(-0.06, 0.495, 0.14);
  ctMagTop.rotation.y = 0.28;
  // 2 个陶瓷茶杯 + 小杯垫
  const coasterGeo = new THREE.CylinderGeometry(0.056, 0.056, 0.008, 14);
  for (const [cx, cz, colHex] of [[0.14, -0.14, 0xf7f1e5], [0.16, 0.24, 0xdc6a4d]] as const) {
    const coaster = new THREE.Mesh(coasterGeo, matCork);
    coaster.position.set(cx, 0.478, cz);
    coffeeTable.add(coaster);
    mugBodyBatch.addLocal(ctMat4, cx, 0.522, cz, 0, 0.4, 0, 0.92, 0.92, 0.92, colHex);
    mugHandleBatch.addLocal(ctMat4, cx + 0.036, 0.522, cz - 0.014, 0, 0.4, -Math.PI / 2, 0.92, 0.92, 0.92, colHex);
    mugLiquidBatch.addLocal(ctMat4, cx, 0.556, cz, -Math.PI / 2, 0, 0, 0.92, 0.92, 0.92);
  }
  // 小零食盘（暖陶瓷浅盘 + 几颗圆润小点心/马卡龙）
  const snackPlate = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.088, 0.018, 18), propAccentMats[3]);
  snackPlate.position.set(0.14, 0.483, 0.04);
  coffeeTable.add(snackPlate);
  const treatGeo = new THREE.CylinderGeometry(0.026, 0.028, 0.018, 12);
  const treatOffsets: Array<[number, number, number]> = [
    [0.11, 0.02, 0], [0.17, 0.02, 2], [0.14, 0.075, 4], [0.14, -0.005, 1],
  ];
  for (const [tx, tz, mIdx] of treatOffsets) {
    const treat = new THREE.Mesh(treatGeo, propAccentMats[mIdx]);
    treat.position.set(tx, 0.499, tz);
    coffeeTable.add(treat);
  }
  addSucculentPot(coffeeTable, -0.12, 0.474, -0.24, 0.48, matTerracotta, matSoil, matSucculent, matSucculentLight);
  coffeeTable.add(ctMagBot, ctMagTop);
  room.add(coffeeTable);

  // 沙发旁落地暖光弧形灯（带柔和暖光晕）
  const floorLamp = new THREE.Group();
  floorLamp.position.set(6.48, 0, 0.48);
  const flBase = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.21, 0.045, 20), matDarkOak);
  flBase.position.y = 0.022;
  const flPole = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.026, 2.08, 10), lampMetalMat);
  flPole.position.y = 1.05;
  flPole.castShadow = true;
  const flShade = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.30, 0.36, 22), matCreamWood);
  flShade.position.set(-0.06, 2.08, 0.08);
  flShade.castShadow = true;
  const flBulb = new THREE.Mesh(new THREE.SphereGeometry(0.092, 12, 10), makeLampBulbMat());
  flBulb.position.set(-0.06, 1.98, 0.08);
  floorLamp.add(flBase, flPole, flShade, flBulb);
  addWarmHalo(floorLamp, -0.06, 1.92, 0.08, 1.35, 0.28);
  room.add(floorLamp);

  // ---------- 6. 咖啡吧升级：咖啡机细节、杯子架、点心架、复古小冰箱、饮水机 ----------
  const coffeeBar = new THREE.Group();
  coffeeBar.position.set(6.48, 0, -2.26);
  coffeeBar.updateMatrix();
  const cbMat4 = coffeeBar.matrix.clone();
  const counterBase = new THREE.Mesh(new RoundedBoxGeometry(0.96, 0.78, 2.66, 4, 0.04), matCreamWood);
  counterBase.position.y = 0.39;
  counterBase.castShadow = true;
  counterBase.receiveShadow = true;
  const counterTop = new THREE.Mesh(new RoundedBoxGeometry(1.04, 0.078, 2.74, 4, 0.03), matDarkOak);
  counterTop.position.y = 0.81;
  counterTop.castShadow = true;
  counterTop.receiveShadow = true;
  coffeeBar.add(counterBase, counterTop);

  // 复古意式咖啡机升级（青绿机身 + 磨豆仓 + 双冲煮头 + 萃取手柄 + 蒸汽棒 + 压力表 + 顶栏温杯）
  const espresso = new THREE.Group();
  espresso.position.set(0.06, 0.85, -0.30);
  const espBody = new THREE.Mesh(new RoundedBoxGeometry(0.46, 0.44, 0.58, 4, 0.06), propAccentMats[1]);
  espBody.position.y = 0.22;
  espBody.castShadow = true;
  const espTopPlate = new THREE.Mesh(new RoundedBoxGeometry(0.42, 0.026, 0.52, 2, 0.01), matChromeWarm);
  espTopPlate.position.y = 0.445;
  const espHead = new THREE.Mesh(new RoundedBoxGeometry(0.18, 0.14, 0.42, 3, 0.03), matChromeWarm);
  espHead.position.set(-0.24, 0.31, 0);
  const espTray = new THREE.Mesh(new RoundedBoxGeometry(0.25, 0.04, 0.50, 2, 0.01), matBezel);
  espTray.position.set(-0.24, 0.02, 0);
  // 冲煮手柄 + 木柄
  const portaRing = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.042, 0.045, 12), matChromeWarm);
  portaRing.position.set(-0.26, 0.22, -0.08);
  const portaHandle = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.018, 0.14, 8), matDarkOak);
  portaHandle.rotation.z = Math.PI / 2;
  portaHandle.position.set(-0.34, 0.22, -0.08);
  // 蒸汽棒
  const steamWand = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.17, 8), matChromeWarm);
  steamWand.position.set(-0.27, 0.18, 0.16);
  steamWand.rotation.z = 0.25;
  // 圆形压力表
  const gaugeRim = new THREE.Mesh(new THREE.CylinderGeometry(0.040, 0.040, 0.018, 14), matBrassWarm);
  gaugeRim.rotation.z = Math.PI / 2;
  gaugeRim.position.set(-0.235, 0.37, 0.16);
  const gaugeFace = new THREE.Mesh(new THREE.CircleGeometry(0.032, 12), paperMat);
  gaugeFace.rotation.y = -Math.PI / 2;
  gaugeFace.position.set(-0.246, 0.37, 0.16);
  // 顶部咖啡豆仓（琥珀透明罩 + 深烘咖啡豆）
  const beanHopper = new THREE.Mesh(
    new THREE.CylinderGeometry(0.095, 0.062, 0.15, 14),
    new THREE.MeshStandardMaterial({ color: 0xdcb98a, transparent: true, opacity: 0.42, roughness: 0.2 }),
  );
  beanHopper.position.set(0.04, 0.53, -0.14);
  const beanFill = new THREE.Mesh(new THREE.CylinderGeometry(0.080, 0.056, 0.09, 12), matCoffeeLiquid);
  beanFill.position.set(0.04, 0.50, -0.14);
  const hopperLid = new THREE.Mesh(new THREE.CylinderGeometry(0.10, 0.10, 0.02, 14), matBezel);
  hopperLid.position.set(0.04, 0.61, -0.14);
  // 顶部温杯区倒扣小杯 + 正在接咖啡的杯子
  const espLight = new THREE.Mesh(new THREE.SphereGeometry(0.02, 8, 8), makeLampBulbMat());
  espLight.position.set(-0.24, 0.40, -0.19);
  espresso.add(espBody, espTopPlate, espHead, espTray, portaRing, portaHandle, steamWand, gaugeRim, gaugeFace, beanHopper, beanFill, hopperLid, espLight);
  coffeeBar.add(espresso);
  // 咖啡机接杯 + 顶栏两个倒扣意式小杯（走 mug 批处理）
  mugBodyBatch.addLocal(cbMat4, -0.19, 0.93, -0.24, 0, 0.3, 0, 0.9, 0.9, 0.9, 0xf7f1e5);
  mugBodyBatch.addLocal(cbMat4, 0.08, 1.33, -0.14, Math.PI, 0, 0, 0.72, 0.72, 0.72, 0xdc6a4d);
  mugBodyBatch.addLocal(cbMat4, 0.08, 1.33, -0.02, Math.PI, 0, 0, 0.72, 0.72, 0.72, 0xebb94d);

  // 开放式双层木质杯子架（精巧立柱 + 清晰可见的 6 个彩色杯子）
  const mugRack = new THREE.Group();
  mugRack.position.set(0.14, 0.85, 0.68);
  for (const rz of [-0.36, 0.36]) {
    const post = new THREE.Mesh(new RoundedBoxGeometry(0.18, 0.42, 0.032, 2, 0.01), matDarkOak);
    post.position.set(0.05, 0.21, rz);
    post.castShadow = true;
    mugRack.add(post);
  }
  for (const ry of [0.21, 0.40]) {
    const tier = new THREE.Mesh(new RoundedBoxGeometry(0.24, 0.028, 0.76, 2, 0.01), matDeskTop);
    tier.position.set(0.02, ry, 0);
    tier.castShadow = true;
    mugRack.add(tier);
  }
  coffeeBar.add(mugRack);
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 3; col++) {
      const mx = 0.07;
      const my = 0.85 + (row === 0 ? 0.042 : 0.268);
      const mz = 0.46 + col * 0.22;
      const cHex = propAccentHex[(row * 3 + col) % propAccentHex.length];
      mugBodyBatch.addLocal(cbMat4, mx, my, mz, 0, -Math.PI / 2, 0, 0.94, 0.94, 0.94, cHex);
      mugHandleBatch.addLocal(cbMat4, mx, my, mz + 0.038, 0, -Math.PI / 2, -Math.PI / 2, 0.94, 0.94, 0.94, cHex);
    }
  }

  // 点心玻璃罩 + 饼干罐 + 糖包小盒
  const pastryBase = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.19, 0.028, 18), matDeskTop);
  pastryBase.position.set(-0.08, 0.862, -1.00);
  const pastryDome = new THREE.Mesh(
    new THREE.SphereGeometry(0.165, 16, 12, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.34, roughness: 0.15 }),
  );
  pastryDome.position.set(-0.08, 0.874, -1.00);
  const domeKnob = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 8), matDarkOak);
  domeKnob.position.set(-0.08, 1.045, -1.00);
  const muffin1 = new THREE.Mesh(new THREE.SphereGeometry(0.062, 12, 10), matDarkOak);
  muffin1.position.set(-0.12, 0.915, -1.03);
  const muffin2 = new THREE.Mesh(new THREE.SphereGeometry(0.056, 12, 10), matOchrePot);
  muffin2.position.set(-0.03, 0.910, -0.96);
  const syrupBottle = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.036, 0.19, 10), propAccentMats[0]);
  syrupBottle.position.set(0.24, 0.945, -0.95);
  coffeeBar.add(pastryBase, pastryDome, domeKnob, muffin1, muffin2, syrupBottle);
  room.add(coffeeBar);

  // 复古圆角小冰箱 + 顶置小零食架（紧贴咖啡吧前侧 (6.56, 0, -0.34)，距主过道 > 1.1m 零阻挡）
  const miniFridge = new THREE.Group();
  miniFridge.position.set(6.56, 0, -0.34);
  const matFridge = new THREE.MeshStandardMaterial({ color: 0xd4e2d5, roughness: 0.56, metalness: 0.04 }); // 柔和奶油薄荷
  const frBody = new THREE.Mesh(new RoundedBoxGeometry(0.58, 0.86, 0.56, 4, 0.06), matFridge);
  frBody.position.y = 0.45;
  frBody.castShadow = true;
  frBody.receiveShadow = true;
  const frSeam = new THREE.Mesh(new RoundedBoxGeometry(0.015, 0.016, 0.52, 2, 0.004), matBaseboardCap);
  frSeam.position.set(-0.292, 0.66, 0);
  const frHandle1 = new THREE.Mesh(new RoundedBoxGeometry(0.032, 0.18, 0.026, 2, 0.01), matChromeWarm);
  frHandle1.position.set(-0.308, 0.48, -0.18);
  const frHandle2 = new THREE.Mesh(new RoundedBoxGeometry(0.032, 0.10, 0.026, 2, 0.01), matChromeWarm);
  frHandle2.position.set(-0.308, 0.76, -0.18);
  // 冰箱门可爱小磁贴
  const mag1 = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.012, 10), propAccentMats[2]);
  mag1.rotation.z = Math.PI / 2;
  mag1.position.set(-0.294, 0.76, 0.08);
  const mag2 = new THREE.Mesh(new THREE.CylinderGeometry(0.020, 0.020, 0.012, 10), propAccentMats[0]);
  mag2.rotation.z = Math.PI / 2;
  mag2.position.set(-0.294, 0.55, 0.11);
  // 小冰箱顶部木质零食篮/小零食架（放满彩色零食袋与小盒）
  const snackCrate = new THREE.Mesh(new RoundedBoxGeometry(0.42, 0.09, 0.44, 3, 0.018), matDeskTop);
  snackCrate.position.set(0, 0.925, 0);
  snackCrate.castShadow = true;
  const snackItems: Array<[number, number, number, number, number, number, number]> = [
    [-0.08, 1.03, -0.10, 0.08, 0.16, 0.11, 2],
    [0.06, 1.04, -0.08, 0.09, 0.18, 0.10, 0],
    [-0.05, 1.02, 0.08, 0.10, 0.14, 0.12, 1],
    [0.08, 1.01, 0.10, 0.08, 0.13, 0.09, 4],
  ];
  for (const [sx, sy, sz, sw, sh, sd, cIdx] of snackItems) {
    const box = new THREE.Mesh(new RoundedBoxGeometry(sw, sh, sd, 2, 0.014), propAccentMats[cIdx]);
    box.position.set(sx, sy, sz);
    box.rotation.y = (cIdx - 1.5) * 0.14;
    miniFridge.add(box);
  }
  miniFridge.add(frBody, frSeam, frHandle1, frHandle2, mag1, mag2, snackCrate);
  room.add(miniFridge);

  // 饮水机 + 经典淡蓝大水桶（靠后墙 (5.62, 0, -4.88)，在书架与右后绿植之间，完全不占过道）
  const dispenser = new THREE.Group();
  dispenser.position.set(5.62, 0, -4.88);
  const wdBody = new THREE.Mesh(new RoundedBoxGeometry(0.42, 0.92, 0.42, 4, 0.04), matMouse);
  wdBody.position.y = 0.46;
  wdBody.castShadow = true;
  wdBody.receiveShadow = true;
  const wdRecess = new THREE.Mesh(new RoundedBoxGeometry(0.28, 0.24, 0.08, 2, 0.012), matCreamWood);
  wdRecess.position.set(0, 0.68, 0.185);
  const wdTray = new THREE.Mesh(new RoundedBoxGeometry(0.30, 0.032, 0.12, 2, 0.008), matBezel);
  wdTray.position.set(0, 0.56, 0.21);
  const tapHot = new THREE.Mesh(new RoundedBoxGeometry(0.036, 0.042, 0.038, 2, 0.008), propAccentMats[0]);
  tapHot.position.set(-0.065, 0.74, 0.22);
  const tapCold = new THREE.Mesh(new RoundedBoxGeometry(0.036, 0.042, 0.038, 2, 0.008), propAccentMats[5]);
  tapCold.position.set(0.065, 0.74, 0.22);
  // 顶部大水桶（通透淡蓝塑料桶 + 桶内水体 + 加强筋环）
  const matJugGlass = new THREE.MeshStandardMaterial({
    color: 0x9cd2f5,
    transparent: true,
    opacity: 0.48,
    roughness: 0.18,
    metalness: 0.02,
  });
  const matWaterInner = new THREE.MeshStandardMaterial({
    color: 0x7bc2f0,
    transparent: true,
    opacity: 0.44,
    roughness: 0.14,
  });
  const jugCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.07, 16), matCreamWood);
  jugCollar.position.y = 0.95;
  const jugBody = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.44, 20), matJugGlass);
  jugBody.position.y = 1.22;
  jugBody.castShadow = true;
  const jugDome = new THREE.Mesh(new THREE.SphereGeometry(0.17, 18, 12, 0, Math.PI * 2, 0, Math.PI / 2), matJugGlass);
  jugDome.position.y = 1.44;
  const jugWater = new THREE.Mesh(new THREE.CylinderGeometry(0.155, 0.155, 0.30, 16), matWaterInner);
  jugWater.position.y = 1.15;
  const jugRing = new THREE.Mesh(new THREE.TorusGeometry(0.171, 0.011, 6, 20), matJugGlass);
  jugRing.rotation.x = Math.PI / 2;
  jugRing.position.y = 1.24;
  // 侧面挂着一筒纸杯
  const cupTube = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.28, 12), propAccentMats[3]);
  cupTube.position.set(-0.24, 0.72, 0.04);
  dispenser.add(wdBody, wdRecess, wdTray, tapHot, tapCold, jugCollar, jugBody, jugDome, jugWater, jugRing, cupTube);
  room.add(dispenser);

  // ---------- 7. 书架（InstancedMesh 彩色书脊 + 顶部多盆绿植与垂吊藤蔓） ----------
  const shelf = new THREE.Group();
  shelf.position.set(4.10, 0, -ROOM_HALF_Z + 0.26);
  shelf.updateMatrix();
  const shelfMat4 = shelf.matrix.clone();
  const shelfW = 1.62;
  const shelfH = 2.15;
  const shelfD = 0.44;
  const shelfBack = new THREE.Mesh(new RoundedBoxGeometry(shelfW, shelfH, 0.05, 2, 0.015), matDeskLeg);
  shelfBack.position.set(0, shelfH / 2, -shelfD / 2 + 0.03);
  shelfBack.receiveShadow = true;
  shelf.add(shelfBack);
  for (const sx of [-shelfW / 2 + 0.04, shelfW / 2 - 0.04]) {
    const side = new THREE.Mesh(new RoundedBoxGeometry(0.08, shelfH, shelfD, 3, 0.02), matDarkOak);
    side.position.set(sx, shelfH / 2, 0);
    side.castShadow = true;
    side.receiveShadow = true;
    shelf.add(side);
  }
  const bookHex = [0xd9684c, 0xe8b64d, 0x56a3a2, 0x6f8bc2, 0x8db07c, 0xc98ab4, 0xf2e7d2, 0xb8764f];
  const shelfYs = [0.10, 0.62, 1.14, 1.66, shelfH - 0.04];
  shelfYs.forEach((sy, rowIdx) => {
    const plank = new THREE.Mesh(new RoundedBoxGeometry(shelfW, 0.06, shelfD, 2, 0.015), matDarkOak);
    plank.position.y = sy;
    plank.castShadow = true;
    plank.receiveShadow = true;
    shelf.add(plank);
    if (rowIdx < 4) {
      let bx = -shelfW / 2 + 0.13;
      let idx = rowIdx * 7;
      while (bx < shelfW / 2 - 0.16) {
        const bw = 0.065 + ((idx * 17) % 4) * 0.014;
        const bh = 0.26 + ((idx * 23) % 5) * 0.032;
        bookBatch.addLocal(
          shelfMat4,
          bx + bw / 2,
          sy + 0.03 + bh / 2,
          0.02,
          0,
          0,
          idx % 11 === 4 ? -0.09 : 0,
          bw,
          bh,
          0.28,
          bookHex[idx % bookHex.length],
        );
        bx += bw + 0.014 + (idx % 5 === 3 ? 0.08 : 0);
        idx++;
      }
    }
  });
  // 书架顶：3 盆不同绿植（左大叶小盆、中多肉、右垂吊绿萝顺书架边自然垂下）+ 小收纳盒
  addSmallLeafyPot(shelf, -0.52, shelfH, 0.04, 0.78, matTerracotta, matSoil, [matLeafDeep, matLeafFresh], false);
  addSucculentPot(shelf, 0.02, shelfH, 0.06, 0.62, matCreamWood, matSoil, matSucculent, matSucculentLight);
  const shelfBox = new THREE.Mesh(new RoundedBoxGeometry(0.28, 0.16, 0.24, 3, 0.016), matSagePot);
  shelfBox.position.set(-0.24, shelfH + 0.08, 0.02);
  shelf.add(shelfBox);
  addTrailingPot(shelf, shelfMat4, 0.56, shelfH, 0.08, 0.72, matCreamWood, matSoil, [matLeafMid, matLeafFresh], vineLeafBatch, 1);
  room.add(shelf);

  // ---------- 8. 墙面生活气：白板、便签墙、5 幅海报/相框、2 组置物架、空调挂机、挂钟 ----------
  const wbGroup = new THREE.Group();
  wbGroup.position.set(-3.92, 1.92, -ROOM_HALF_Z + 0.04);
  const wbFrame = new THREE.Mesh(new RoundedBoxGeometry(2.46, 1.24, 0.07, 3, 0.025), matDarkOak);
  wbFrame.castShadow = true;
  const wbFace = new THREE.Mesh(
    new THREE.PlaneGeometry(2.30, 1.08),
    new THREE.MeshStandardMaterial({ map: wbTex, roughness: 0.72 }),
  );
  wbFace.position.z = 0.038;
  const wbTray = new THREE.Mesh(new RoundedBoxGeometry(1.4, 0.045, 0.12, 2, 0.012), matDarkOak);
  wbTray.position.set(0, -0.62, 0.05);
  wbGroup.add(wbFrame, wbFace, wbTray);
  room.add(wbGroup);

  // 便签墙（位于白板与海报之间 X = -1.78，软木底板 + 一簇 26 张彩色微旋转便签）
  const stickyWall = new THREE.Group();
  stickyWall.position.set(-1.78, 1.98, -ROOM_HALF_Z + 0.035);
  stickyWall.updateMatrix();
  const swMat4 = stickyWall.matrix.clone();
  const swFrame = new THREE.Mesh(new RoundedBoxGeometry(1.26, 0.90, 0.045, 2, 0.015), matDarkOak);
  swFrame.castShadow = true;
  const swBoard = new THREE.Mesh(new RoundedBoxGeometry(1.16, 0.80, 0.052, 2, 0.01), matCork);
  stickyWall.add(swFrame, swBoard);
  room.add(stickyWall);

  const swRng = makeSeededRng(8842);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 7; col++) {
      // 留少量空白形成自然成簇感
      if ((row === 0 && col === 6) || (row === 3 && col === 0)) continue;
      const nx = -0.45 + col * 0.148 + (swRng() - 0.5) * 0.032;
      const ny = 0.25 - row * 0.172 + (swRng() - 0.5) * 0.028;
      const rotZ = (swRng() - 0.5) * 0.24;
      const scale = 1.24 + (swRng() - 0.5) * 0.14;
      stickyBatch.addLocal(
        swMat4,
        nx,
        ny,
        0.031 + (row * 7 + col) * 0.0002,
        0,
        0,
        rotZ,
        scale,
        scale,
        1,
        stickyHex[Math.floor(swRng() * stickyHex.length)],
      );
    }
  }

  // 后墙三幅主海报（中后墙）
  const posterXs = [-0.55, 0.55, 1.65];
  posterXs.forEach((px, i) => {
    const pf = new THREE.Group();
    pf.position.set(px, 2.08 + (i === 1 ? 0.10 : -0.02), -ROOM_HALF_Z + 0.04);
    const frame = new THREE.Mesh(new RoundedBoxGeometry(0.82, 1.02, 0.055, 2, 0.018), matDarkOak);
    frame.castShadow = true;
    const art = new THREE.Mesh(
      new THREE.PlaneGeometry(0.70, 0.90),
      new THREE.MeshStandardMaterial({ map: makePosterTexture(i), roughness: 0.85 }),
    );
    art.position.z = 0.03;
    pf.add(frame, art);
    room.add(pf);
  });

  // 额外两幅海报/相框（左墙窗两侧，与墙角垂吊植物留出清晰呼吸间距，零遮挡）
  const leftPosters: Array<{ z: number; y: number; w: number; h: number; kind: number }> = [
    { z: -4.05, y: 2.06, w: 0.78, h: 0.96, kind: 3 },
    { z: 3.64, y: 2.08, w: 0.80, h: 0.98, kind: 4 },
  ];
  for (const lp of leftPosters) {
    const pf = new THREE.Group();
    pf.position.set(-ROOM_HALF_X + 0.04, lp.y, lp.z);
    pf.rotation.y = Math.PI / 2;
    const frame = new THREE.Mesh(new RoundedBoxGeometry(lp.w, lp.h, 0.05, 2, 0.016), matDarkOak);
    frame.castShadow = true;
    const art = new THREE.Mesh(
      new THREE.PlaneGeometry(lp.w - 0.11, lp.h - 0.11),
      new THREE.MeshStandardMaterial({ map: makePosterTexture(lp.kind), roughness: 0.85 }),
    );
    art.position.z = 0.028;
    pf.add(frame, art);
    room.add(pf);
  }

  // 圆木挂钟（带实时指针）
  const clockGroup = new THREE.Group();
  clockGroup.position.set(2.75, 2.38, -ROOM_HALF_Z + 0.05);
  const clockRim = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.07, 28), matDarkOak);
  clockRim.rotation.x = Math.PI / 2;
  clockRim.castShadow = true;
  const clockFace = new THREE.Mesh(
    new THREE.CylinderGeometry(0.31, 0.31, 0.078, 28),
    new THREE.MeshStandardMaterial({ color: 0xfbf6ec, roughness: 0.85 }),
  );
  clockFace.rotation.x = Math.PI / 2;
  const hourPivot = new THREE.Group();
  hourPivot.position.z = 0.046;
  const hourMesh = new THREE.Mesh(new RoundedBoxGeometry(0.032, 0.16, 0.014, 2, 0.005), matBezel);
  hourMesh.position.y = 0.065;
  hourPivot.add(hourMesh);
  const minPivot = new THREE.Group();
  minPivot.position.z = 0.052;
  const minMesh = new THREE.Mesh(new RoundedBoxGeometry(0.022, 0.23, 0.012, 2, 0.005), propAccentMats[0]);
  minMesh.position.y = 0.095;
  minPivot.add(minMesh);
  const centerPin = new THREE.Mesh(new THREE.SphereGeometry(0.024, 10, 8), matDarkOak);
  centerPin.position.z = 0.058;
  clockGroup.add(clockRim, clockFace, hourPivot, minPivot, centerPin);
  room.add(clockGroup);

  // 墙面置物架 #1（挂钟下方，放小收纳盒 + 几本小书 + 小绿植）
  const wallShelf1 = new THREE.Group();
  wallShelf1.position.set(2.75, 1.50, -ROOM_HALF_Z + 0.14);
  wallShelf1.updateMatrix();
  const ws1Mat4 = wallShelf1.matrix.clone();
  const ws1Plank = new THREE.Mesh(new RoundedBoxGeometry(0.92, 0.045, 0.24, 2, 0.012), matDarkOak);
  ws1Plank.castShadow = true;
  ws1Plank.receiveShadow = true;
  wallShelf1.add(ws1Plank);
  for (const bx of [-0.32, 0.32]) {
    const bracket = new THREE.Mesh(new RoundedBoxGeometry(0.036, 0.10, 0.16, 2, 0.008), matDarkOak);
    bracket.position.set(bx, -0.065, -0.02);
    wallShelf1.add(bracket);
  }
  const ws1Box = new THREE.Mesh(new RoundedBoxGeometry(0.24, 0.15, 0.18, 3, 0.016), propAccentMats[2]);
  ws1Box.position.set(-0.28, 0.098, 0.01);
  wallShelf1.add(ws1Box);
  for (let b = 0; b < 3; b++) {
    bookBatch.addLocal(ws1Mat4, -0.04 + b * 0.062, 0.135, 0.01, 0, 0, b === 2 ? -0.14 : 0, 0.048, 0.22 - b * 0.015, 0.17, bookHex[(b + 2) % bookHex.length]);
  }
  addSucculentPot(wallShelf1, 0.28, 0.022, 0.01, 0.56, matTerracotta, matSoil, matSucculent, matSucculentLight);
  room.add(wallShelf1);

  // 墙面置物架 #2（饮水机与咖啡角上方，放咖啡罐 + 收纳盒 + 书 + 小绿植）
  const wallShelf2 = new THREE.Group();
  wallShelf2.position.set(6.02, 2.12, -ROOM_HALF_Z + 0.14);
  wallShelf2.updateMatrix();
  const ws2Mat4 = wallShelf2.matrix.clone();
  const ws2Plank = new THREE.Mesh(new RoundedBoxGeometry(1.22, 0.045, 0.24, 2, 0.012), matDarkOak);
  ws2Plank.castShadow = true;
  ws2Plank.receiveShadow = true;
  wallShelf2.add(ws2Plank);
  for (const bx of [-0.46, 0.46]) {
    const bracket = new THREE.Mesh(new RoundedBoxGeometry(0.036, 0.10, 0.16, 2, 0.008), matDarkOak);
    bracket.position.set(bx, -0.065, -0.02);
    wallShelf2.add(bracket);
  }
  const ws2Box = new THREE.Mesh(new RoundedBoxGeometry(0.28, 0.16, 0.18, 3, 0.016), propAccentMats[3]);
  ws2Box.position.set(-0.40, 0.102, 0.01);
  const can1 = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.056, 0.16, 12), propAccentMats[1]);
  can1.position.set(-0.14, 0.102, 0.01);
  const can2 = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.13, 12), propAccentMats[0]);
  can2.position.set(-0.01, 0.088, 0.02);
  for (let b = 0; b < 3; b++) {
    bookBatch.addLocal(ws2Mat4, 0.16 + b * 0.056, 0.132, 0.01, 0, 0, 0, 0.046, 0.21, 0.17, bookHex[(b + 4) % bookHex.length]);
  }
  addSmallLeafyPot(wallShelf2, 0.45, 0.022, 0.01, 0.62, matOchrePot, matSoil, [matLeafMid, matLeafBright], true);
  wallShelf2.add(ws2Box, can1, can2);
  room.add(wallShelf2);

  // 墙面空调挂机（后墙右上方 X = 5.90, Y = 3.04，经典圆润暖白造型）
  const acUnit = new THREE.Group();
  acUnit.position.set(5.90, 3.04, -ROOM_HALF_Z + 0.13);
  const acBody = new THREE.Mesh(new RoundedBoxGeometry(1.36, 0.34, 0.25, 4, 0.055), matMouse);
  acBody.castShadow = true;
  acBody.receiveShadow = true;
  const acVentSlot = new THREE.Mesh(new RoundedBoxGeometry(1.18, 0.058, 0.04, 2, 0.01), matBezel);
  acVentSlot.position.set(0, -0.095, 0.115);
  const acLouver = new THREE.Mesh(new RoundedBoxGeometry(1.16, 0.022, 0.045, 2, 0.006), matCreamWood);
  acLouver.position.set(0, -0.105, 0.132);
  acLouver.rotation.x = 0.35;
  const acSeam = new THREE.Mesh(new RoundedBoxGeometry(1.26, 0.010, 0.02, 2, 0.003), matBaseboardCap);
  acSeam.position.set(0, 0.04, 0.122);
  const acLed = new THREE.Mesh(new THREE.SphereGeometry(0.014, 8, 8), new THREE.MeshBasicMaterial({ color: 0x5cd896 }));
  acLed.position.set(0.54, 0.02, 0.128);
  acUnit.add(acBody, acVentSlot, acLouver, acSeam, acLed);
  room.add(acUnit);

  // ---------- 9. 绿植多样化：大叶落地植物（告别绿球）+ 墙角垂吊植物 ----------
  // 四角落地大叶植物（两种不同叶型：宽阔龟背/琴叶大叶 & 舒展羽状多茎大叶，4 级叶色层次）
  addBroadLeafFloorPlant(room, -6.88, 0, -4.78, 1.04, matTerracotta, matSoil, matTrunk, leafPalette, 0);
  addBroadLeafFloorPlant(room, 6.68, 0, -4.64, 0.94, matCreamWood, matSoil, matTrunk, leafPalette, 1);
  addBroadLeafFloorPlant(room, -6.92, 0, 4.80, 1.08, matTerracotta, matSoil, matTrunk, leafPalette, 1);
  addBroadLeafFloorPlant(room, 6.72, 0, 4.40, 1.02, matSagePot, matSoil, matTrunk, leafPalette, 0);

  // 墙角垂吊植物（左后窗角 & 左前墙角，木支架吊盆 + 多股叶色错落藤蔓，避开左墙海报）
  addHangingCornerPlant(room, -6.92, 2.74, -4.86, matCreamWood, matSoil, matDarkOak, [matLeafMid, matLeafFresh], vineLeafBatch);
  addHangingCornerPlant(room, -7.02, 2.86, 4.74, matTerracotta, matSoil, matDarkOak, [matLeafDeep, matLeafBright], vineLeafBatch);

  // ---------- 10. 灯光氛围：3 盏暖光吊灯（避开视线中心与名牌，吊线收口在墙顶廓内不穿出） ----------
  const lampLights: THREE.PointLight[] = [];
  const lampBaseIntensities: number[] = [];
  const registerWarmPoint = (x: number, y: number, z: number, color: number, intensity: number, distance: number) => {
    const p = makeWarmPoint(scene, x, y, z, color, intensity, distance);
    lampLights.push(p);
    lampBaseIntensities.push(intensity);
    return p;
  };

  // 3 盏暖光吊灯：后区两盏略抬高避开海报顶框，第三盏居中于咖啡吧上方，吊线顶端带黄铜吸顶盘齐平墙顶
  const pendantSpecs: Array<{ x: number; y: number; z: number; cordLen: number; shadeMat: THREE.Material; lightIntensity: number }> = [
    { x: -3.45, y: 3.38, z: -3.72, cordLen: 0.62, shadeMat: matCreamWood, lightIntensity: 2.2 },
    { x: 1.68, y: 3.42, z: -3.72, cordLen: 0.58, shadeMat: matCreamWood, lightIntensity: 2.2 },
    { x: 6.32, y: 3.16, z: -2.18, cordLen: 1.18, shadeMat: propAccentMats[0], lightIntensity: 2.6 },
  ];
  const pendantCordGeo = new THREE.CylinderGeometry(0.011, 0.011, 1.0, 8);
  const pendantCanopyGeo = new THREE.CylinderGeometry(0.072, 0.072, 0.026, 14);
  const pendantCapGeo = new THREE.CylinderGeometry(0.055, 0.075, 0.06, 14);
  const pendantShadeGeo = new THREE.CylinderGeometry(0.085, 0.24, 0.18, 22, 1, false);
  const pendantRimGeo = new THREE.TorusGeometry(0.236, 0.014, 8, 24);
  const pendantBulbGeo = new THREE.SphereGeometry(0.062, 12, 10);

  for (const ps of pendantSpecs) {
    const pg = new THREE.Group();
    pg.position.set(ps.x, ps.y, ps.z);
    const cord = new THREE.Mesh(pendantCordGeo, matBezel);
    cord.scale.y = ps.cordLen;
    cord.position.y = 0.12 + ps.cordLen * 0.5;
    const canopy = new THREE.Mesh(pendantCanopyGeo, matBrassWarm);
    canopy.position.y = 0.12 + ps.cordLen;
    const cap = new THREE.Mesh(pendantCapGeo, matBrassWarm);
    cap.position.y = 0.11;
    const shade = new THREE.Mesh(pendantShadeGeo, ps.shadeMat);
    shade.castShadow = false;
    const rim = new THREE.Mesh(pendantRimGeo, matBrassWarm);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = -0.09;
    const bulb = new THREE.Mesh(pendantBulbGeo, pendantBulbMat);
    bulb.position.y = -0.07;
    pg.add(cord, canopy, cap, shade, rim, bulb);
    addWarmHalo(pg, 0, -0.14, 0, 1.25, 0.24);
    room.add(pg);
    registerWarmPoint(ps.x, ps.y - 0.35, ps.z, 0xffb358, ps.lightIntensity, 6.8);
  }

  // 主照明体系（左窗冷蓝日光 vs 室内暖光）
  const hemiLight = new THREE.HemisphereLight(0xbce0ff, 0xcf8540, 0.82);
  scene.add(hemiLight);

  const windowSun = new THREE.DirectionalLight(0xaad5ff, 1.85);
  windowSun.position.set(-15.2, 10.2, 2.4);
  windowSun.target.position.set(1.5, 0, -0.15);
  windowSun.castShadow = true;
  // 降载：1024 阴影贴图 GPU 填充约降为 1/4，边缘略柔化
  windowSun.shadow.mapSize.set(1024, 1024);
  windowSun.shadow.camera.near = 2;
  windowSun.shadow.camera.far = 36;
  windowSun.shadow.camera.left = -11.5;
  windowSun.shadow.camera.right = 11.5;
  windowSun.shadow.camera.top = 10.5;
  windowSun.shadow.camera.bottom = -10.5;
  windowSun.shadow.bias = -0.00045;
  windowSun.shadow.normalBias = 0.032;
  windowSun.shadow.radius = 2.8;
  scene.add(windowSun, windowSun.target);

  const warmFill = new THREE.DirectionalLight(0xffc680, 0.50);
  warmFill.position.set(10.5, 7.2, 8.5);
  scene.add(warmFill);

  // 暖色点光（落地灯 / 咖啡角 / 桌面台灯暖光池，不投阴影）
  registerWarmPoint(5.95, 1.95, 1.05, 0xff9e3c, 4.4, 9.8);
  registerWarmPoint(5.75, 2.00, -2.25, 0xffae4e, 3.0, 8.0);
  registerWarmPoint(1.35, 1.55, 0.15, 0xffb35a, 3.2, 8.4);
  registerWarmPoint(-2.85, 1.45, 2.25, 0xffb862, 2.2, 6.6);

  // ---------- 10.5 提交全部 InstancedMesh 批处理（大幅降低 draw call） ----------
  deskLegBatch.flush(room, deskLegGeo, matDeskLeg, true, true);
  stickyBatch.flush(room, stickyGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92 }), false, false);
  bookBatch.flush(
    room,
    new RoundedBoxGeometry(1, 1, 1, 2, 0.08),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.84 }),
    true,
    false,
  );
  penBatch.flush(room, penGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.72 }), false, false);
  const instMugMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.74 });
  mugBodyBatch.flush(room, mugGeo, instMugMat, true, false);
  mugHandleBatch.flush(room, mugHandleGeo, instMugMat, false, false);
  mugLiquidBatch.flush(room, mugLiquidGeo, matCoffeeLiquid, false, false);
  vineLeafBatch.flush(
    room,
    new THREE.SphereGeometry(0.055, 8, 6),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 }),
    false,
    false,
  );

  // ---------- 11. 窗边柔和微尘粒子（轻量单次 Points） ----------
  const dustCount = 46;
  const dustPos = new Float32Array(dustCount * 3);
  const dustBase = new Float32Array(dustCount * 3);
  for (let i = 0; i < dustCount; i++) {
    const x = rand(-6.6, 0.8);
    const y = rand(0.45, 3.3);
    const z = rand(-3.5, 3.2);
    dustPos[i * 3] = x;
    dustPos[i * 3 + 1] = y;
    dustPos[i * 3 + 2] = z;
    dustBase[i * 3] = x;
    dustBase[i * 3 + 1] = y;
    dustBase[i * 3 + 2] = z;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute("position", new THREE.BufferAttribute(dustPos, 3));
  const dustMat = new THREE.PointsMaterial({
    map: makeSoftDotTexture(),
    size: 0.14,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    color: 0xeef6ff,
  });
  const dustPoints = new THREE.Points(dustGeo, dustMat);
  scene.add(dustPoints);

  return {
    hourHand: hourPivot,
    minuteHand: minPivot,
    dustPoints,
    dustBase,
    chairs,
    windowSkyMat,
    windowFloorMat,
    hemiLight,
    windowSun,
    warmFill,
    lampLights,
    lampBaseIntensities,
    lampBulbMats,
    lampHaloMats,
    lampHaloBaseOpacities,
    screenMats,
    screenBaseEmissive,
  };
}

function makeWarmPoint(
  scene: THREE.Scene,
  x: number,
  y: number,
  z: number,
  color: number,
  intensity: number,
  distance: number,
): THREE.PointLight {
  const p = new THREE.PointLight(color, intensity, distance, 1.45);
  p.position.set(x, y, z);
  p.castShadow = false;
  scene.add(p);
  return p;
}

// 共享植物基础几何体（避免重复创建）
const SHARED_SMALL_POT_GEO = new THREE.CylinderGeometry(0.14, 0.105, 0.18, 14);
const SHARED_SMALL_SOIL_GEO = new THREE.CylinderGeometry(0.126, 0.126, 0.02, 12);
const SHARED_SUCC_PETAL_GEO = new THREE.SphereGeometry(0.055, 10, 8);
const SHARED_BROAD_LEAF_GEO = new THREE.SphereGeometry(0.24, 14, 10);
const SHARED_STEM_GEO = new THREE.CylinderGeometry(0.012, 0.018, 1.0, 8);
const SHARED_FLOOR_POT_GEO = new THREE.CylinderGeometry(0.28, 0.21, 0.42, 18);
const SHARED_FLOOR_RIM_GEO = new THREE.TorusGeometry(0.275, 0.032, 8, 20);
const SHARED_FLOOR_SOIL_GEO = new THREE.CylinderGeometry(0.26, 0.26, 0.03, 14);

function addSucculentPot(
  parent: THREE.Object3D,
  x: number,
  y: number,
  z: number,
  scale: number,
  potMat: THREE.Material,
  soilMat: THREE.Material,
  outerMat: THREE.Material,
  innerMat: THREE.Material,
): void {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.scale.setScalar(scale);
  const pot = new THREE.Mesh(SHARED_SMALL_POT_GEO, potMat);
  pot.position.y = 0.09;
  pot.castShadow = true;
  const soil = new THREE.Mesh(SHARED_SMALL_SOIL_GEO, soilMat);
  soil.position.y = 0.175;
  g.add(pot, soil);
  // 莲座型多层肉嘟嘟叶片
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const petal = new THREE.Mesh(SHARED_SUCC_PETAL_GEO, outerMat);
    petal.position.set(Math.cos(a) * 0.068, 0.212, Math.sin(a) * 0.068);
    petal.rotation.set(Math.sin(a) * 0.55, -a, -Math.cos(a) * 0.55);
    petal.scale.set(1.35, 0.55, 0.85);
    g.add(petal);
  }
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.4;
    const petal = new THREE.Mesh(SHARED_SUCC_PETAL_GEO, innerMat);
    petal.position.set(Math.cos(a) * 0.034, 0.242, Math.sin(a) * 0.034);
    petal.rotation.set(Math.sin(a) * 0.3, -a, -Math.cos(a) * 0.3);
    petal.scale.set(0.95, 0.62, 0.72);
    g.add(petal);
  }
  parent.add(g);
}

function addSmallLeafyPot(
  parent: THREE.Object3D,
  x: number,
  y: number,
  z: number,
  scale: number,
  potMat: THREE.Material,
  soilMat: THREE.Material,
  leafMats: THREE.Material[],
  uprightBlades: boolean,
): void {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.scale.setScalar(scale);
  const pot = new THREE.Mesh(SHARED_SMALL_POT_GEO, potMat);
  pot.position.y = 0.09;
  pot.castShadow = true;
  const soil = new THREE.Mesh(SHARED_SMALL_SOIL_GEO, soilMat);
  soil.position.y = 0.175;
  g.add(pot, soil);
  const count = uprightBlades ? 5 : 6;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + 0.3;
    const leaf = new THREE.Mesh(SHARED_SUCC_PETAL_GEO, leafMats[i % leafMats.length]);
    if (uprightBlades) {
      // 挺立虎皮兰/香草长叶
      leaf.position.set(Math.cos(a) * 0.036, 0.29 + (i % 2) * 0.04, Math.sin(a) * 0.036);
      leaf.rotation.set(Math.sin(a) * 0.18, -a, -Math.cos(a) * 0.18);
      leaf.scale.set(0.55, 2.35, 0.28);
    } else {
      // 舒展小阔叶丛
      leaf.position.set(Math.cos(a) * 0.068, 0.24 + (i % 3) * 0.032, Math.sin(a) * 0.068);
      leaf.rotation.set(Math.sin(a) * 0.65, -a, -Math.cos(a) * 0.65);
      leaf.scale.set(1.45, 0.36, 1.05);
    }
    leaf.castShadow = true;
    g.add(leaf);
  }
  parent.add(g);
}

function addTrailingPot(
  parent: THREE.Object3D,
  parentMat4: THREE.Matrix4 | null,
  x: number,
  y: number,
  z: number,
  scale: number,
  potMat: THREE.Material,
  soilMat: THREE.Material,
  leafMats: THREE.Material[],
  vineBatch: InstancedBatch,
  drapeDirX: number,
): void {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.scale.setScalar(scale);
  const pot = new THREE.Mesh(SHARED_SMALL_POT_GEO, potMat);
  pot.position.y = 0.09;
  pot.castShadow = true;
  const soil = new THREE.Mesh(SHARED_SMALL_SOIL_GEO, soilMat);
  soil.position.y = 0.175;
  g.add(pot, soil);
  // 顶部小丛叶
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    const leaf = new THREE.Mesh(SHARED_SUCC_PETAL_GEO, leafMats[i % leafMats.length]);
    leaf.position.set(Math.cos(a) * 0.055, 0.22, Math.sin(a) * 0.055);
    leaf.scale.set(1.2, 0.42, 0.9);
    g.add(leaf);
  }
  parent.add(g);

  // 3 股顺边缘垂下的绿萝藤蔓叶片（InstancedMesh 批处理）
  const vineColors = [0x4c7c4e, 0x65995e, 0x82b270];
  for (let s = 0; s < 3; s++) {
    const zOff = (s - 1) * 0.075;
    const steps = 6 + s;
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const lx = x + drapeDirX * (0.11 + t * 0.16 + Math.sin(k * 1.1 + s) * 0.025);
      const ly = y + 0.13 - t * 0.62;
      const lz = z + zOff + 0.08 + Math.cos(k * 0.9 + s) * 0.03;
      vineBatch.addLocal(
        parentMat4,
        lx,
        ly,
        lz,
        0.5 + t * 0.3,
        k * 0.7,
        0.3 * drapeDirX,
        1.15 - t * 0.25,
        0.36,
        0.88 - t * 0.2,
        vineColors[(k + s) % vineColors.length],
      );
    }
  }
}

function addHangingCornerPlant(
  parent: THREE.Object3D,
  x: number,
  y: number,
  z: number,
  potMat: THREE.Material,
  soilMat: THREE.Material,
  woodMat: THREE.Material,
  leafMats: THREE.Material[],
  vineBatch: InstancedBatch,
): void {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  // 顶吊麻绳 + 挂钩收口 + 圆润垂吊盆
  const hook = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), woodMat);
  hook.position.y = 0.80;
  g.add(hook);
  for (const ang of [0, (Math.PI * 2) / 3, (Math.PI * 4) / 3]) {
    const rope = new THREE.Mesh(SHARED_STEM_GEO, woodMat);
    rope.position.set(Math.cos(ang) * 0.075, 0.44, Math.sin(ang) * 0.075);
    rope.scale.set(0.5, 0.72, 0.5);
    rope.rotation.set(-Math.sin(ang) * 0.16, 0, Math.cos(ang) * 0.16);
    g.add(rope);
  }
  const pot = new THREE.Mesh(SHARED_SMALL_POT_GEO, potMat);
  pot.scale.set(1.22, 1.05, 1.22);
  pot.castShadow = true;
  const soil = new THREE.Mesh(SHARED_SMALL_SOIL_GEO, soilMat);
  soil.position.y = 0.095;
  soil.scale.setScalar(1.2);
  g.add(pot, soil);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const topLeaf = new THREE.Mesh(SHARED_SUCC_PETAL_GEO, leafMats[i % leafMats.length]);
    topLeaf.position.set(Math.cos(a) * 0.11, 0.13, Math.sin(a) * 0.11);
    topLeaf.scale.set(1.4, 0.42, 1.05);
    g.add(topLeaf);
  }
  parent.add(g);

  // 5 股四周自然垂坠藤蔓叶片（InstancedMesh）
  const vineColors = [0x3e6b44, 0x5c8f57, 0x7aad6a, 0x93bc76];
  for (let s = 0; s < 5; s++) {
    const ang = (s / 5) * Math.PI * 2 + 0.4;
    const steps = 6 + (s % 3) * 2;
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const rad = 0.16 + Math.sin(t * Math.PI) * 0.06;
      const lx = x + Math.cos(ang) * rad + Math.sin(k * 1.3 + s) * 0.025;
      const ly = y + 0.04 - t * (0.62 + (s % 2) * 0.18);
      const lz = z + Math.sin(ang) * rad + Math.cos(k * 1.1 + s) * 0.025;
      vineBatch.addLocal(
        null,
        lx,
        ly,
        lz,
        0.45,
        ang + k * 0.5,
        0.25,
        1.15 - t * 0.25,
        0.34,
        0.92 - t * 0.2,
        vineColors[(k + s) % vineColors.length],
      );
    }
  }
}

function addBroadLeafFloorPlant(
  parent: THREE.Object3D,
  x: number,
  y: number,
  z: number,
  scale: number,
  potMat: THREE.Material,
  soilMat: THREE.Material,
  trunkMat: THREE.Material,
  leafMats: THREE.Material[],
  species: number,
): void {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.scale.setScalar(scale);

  const pot = new THREE.Mesh(SHARED_FLOOR_POT_GEO, potMat);
  pot.position.y = 0.21;
  pot.castShadow = true;
  pot.receiveShadow = true;
  const rim = new THREE.Mesh(SHARED_FLOOR_RIM_GEO, potMat);
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.41;
  const soil = new THREE.Mesh(SHARED_FLOOR_SOIL_GEO, soilMat);
  soil.position.y = 0.40;
  g.add(pot, rim, soil);

  if (species === 0) {
    // 物种 0：舒展大阔叶落地植物（天堂鸟 / 琴叶榕质感，多茎外展 + 分层大阔叶）
    const fronds: Array<{ ang: number; tilt: number; len: number; leafScale: [number, number, number]; matIdx: number }> = [
      { ang: 0.2, tilt: 0.24, len: 0.92, leafScale: [1.18, 0.16, 1.68], matIdx: 2 },
      { ang: 1.35, tilt: 0.34, len: 0.84, leafScale: [1.12, 0.16, 1.56], matIdx: 1 },
      { ang: 2.55, tilt: 0.38, len: 0.76, leafScale: [1.05, 0.15, 1.48], matIdx: 0 },
      { ang: 3.70, tilt: 0.30, len: 0.88, leafScale: [1.15, 0.16, 1.60], matIdx: 1 },
      { ang: 4.85, tilt: 0.36, len: 0.78, leafScale: [1.08, 0.15, 1.50], matIdx: 0 },
      { ang: 0.80, tilt: 0.52, len: 0.58, leafScale: [0.95, 0.14, 1.32], matIdx: 0 },
      { ang: 2.00, tilt: 0.56, len: 0.56, leafScale: [0.92, 0.14, 1.28], matIdx: 2 },
      { ang: 3.18, tilt: 0.54, len: 0.60, leafScale: [0.98, 0.14, 1.35], matIdx: 3 },
      { ang: 4.32, tilt: 0.50, len: 0.62, leafScale: [0.96, 0.14, 1.30], matIdx: 1 },
      { ang: 5.55, tilt: 0.48, len: 0.64, leafScale: [1.02, 0.15, 1.40], matIdx: 3 },
      // 中央新生嫩叶
      { ang: 1.80, tilt: 0.12, len: 0.96, leafScale: [0.82, 0.14, 1.25], matIdx: 3 },
    ];
    for (const f of fronds) {
      const stemPivot = new THREE.Group();
      stemPivot.position.set(0, 0.40, 0);
      stemPivot.rotation.y = f.ang;
      stemPivot.rotation.x = f.tilt;
      const stem = new THREE.Mesh(SHARED_STEM_GEO, trunkMat);
      stem.scale.set(1.0, f.len, 1.0);
      stem.position.y = f.len * 0.5;
      stem.castShadow = true;
      const leaf = new THREE.Mesh(SHARED_BROAD_LEAF_GEO, leafMats[f.matIdx % leafMats.length]);
      leaf.position.set(0, f.len + 0.06, 0.15);
      leaf.rotation.x = 0.52;
      leaf.scale.set(f.leafScale[0], f.leafScale[1], f.leafScale[2]);
      leaf.castShadow = true;
      leaf.receiveShadow = true;
      stemPivot.add(stem, leaf);
      g.add(stemPivot);
    }
  } else {
    // 物种 1：多枝疏朗小乔木/散尾阔叶（3 根分叉暖木枝干 + 错落大叶片簇，拒绝单一大绿球）
    const branches: Array<{ rx: number; rz: number; h: number; leaves: number }> = [
      { rx: 0.10, rz: -0.14, h: 0.82, leaves: 5 },
      { rx: -0.14, rz: 0.12, h: 0.68, leaves: 4 },
      { rx: 0.12, rz: 0.15, h: 0.56, leaves: 4 },
    ];
    branches.forEach((br, bIdx) => {
      const bp = new THREE.Group();
      bp.position.set((bIdx - 1) * 0.05, 0.38, (bIdx % 2 === 0 ? 0.03 : -0.03));
      bp.rotation.set(br.rx, bIdx * 1.1, br.rz);
      const trunk = new THREE.Mesh(SHARED_STEM_GEO, trunkMat);
      trunk.scale.set(1.85, br.h, 1.85);
      trunk.position.y = br.h * 0.5;
      trunk.castShadow = true;
      bp.add(trunk);
      for (let i = 0; i < br.leaves; i++) {
        const a = (i / br.leaves) * Math.PI * 2 + bIdx * 0.6;
        const leafHolder = new THREE.Group();
        leafHolder.position.set(0, br.h * (0.72 + (i % 2) * 0.24), 0);
        leafHolder.rotation.y = a;
        const leaf = new THREE.Mesh(SHARED_BROAD_LEAF_GEO, leafMats[(i + bIdx) % leafMats.length]);
        leaf.position.set(0, 0.06, 0.20);
        leaf.rotation.x = 0.35 + (i % 2) * 0.22;
        leaf.scale.set(0.86, 0.16, 1.38);
        leaf.castShadow = true;
        leaf.receiveShadow = true;
        leafHolder.add(leaf);
        bp.add(leafHolder);
      }
      g.add(bp);
    });
  }

  parent.add(g);
}

// ---------- 主 3D 引擎单例（视图重渲染时无缝复用 canvas） ----------
class Office3DEngine {
  readonly mountRoot: HTMLDivElement;
  readonly labelsEl: HTMLDivElement;
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly roomParts: DynamicRoomParts;
  readonly museAssets: MuseSharedAssets;
  readonly rigs = new Map<string, MuseRig>();

  private hostEl: HTMLElement | null = null;
  private resizeObs: ResizeObserver | null = null;
  private themeObs: MutationObserver | null = null;
  private rafId = 0;
  private running = false;
  private lastTime = 0;
  /** 30fps 节流用；跳帧时不更新 lastTime，保证 dt 按真实间隔累计 */
  private lastFpsGate = 0;
  private static readonly FRAME_MIN_MS = 1000 / 30;
  /** 实际 render 帧计数，用于阴影隔帧更新（约 15Hz） */
  private renderFrameCount = 0;
  /** 悬停射线隔帧（走动时角色会移入光标下） */
  private hoverRaycastTick = 0;
  private width = 960;
  private height = 540;

  // 相机等距基位 + 轻视差（拉近并略压低俯角，更贴近室内游戏视感，±1.4° 内）
  private readonly camTarget = new THREE.Vector3(0.32, 0.78, 0.14);
  private camDistance = 19.6;
  private readonly baseAzimuth = THREE.MathUtils.degToRad(39.5);
  private readonly baseElevation = THREE.MathUtils.degToRad(28.0);
  private parallaxX = 0;
  private parallaxY = 0;
  private parallaxTX = 0;
  private parallaxTY = 0;

  // 射线拾取（无每帧分配）
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2(-99, -99);
  private readonly projVec = new THREE.Vector3();
  private readonly activeChairSwivel = new Map<number, number>();
  private readonly activeEggChairSpin = new Map<number, number>();
  private lastClockUpdate = 0;
  private pointerInside = false;
  private pointerDownPos = { x: 0, y: 0 };
  private hoveredKey: string | null = null;
  private hitTargets: THREE.Object3D[] = [];
  private reducedMotion = false;

  constructor() {
    this.mountRoot = document.createElement("div");
    this.mountRoot.className = "office-stage-mount";

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      // 不传 powerPreference，让系统优先核显/平衡策略，降低独显功耗与风扇
    });
    this.renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio || 1));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.03;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // 手动隔帧刷新阴影贴图，避免每帧全量 shadow pass
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.domElement.className = "office-webgl";

    const vignette = document.createElement("div");
    vignette.className = "office-vignette";
    const windowBloom = document.createElement("div");
    windowBloom.className = "office-window-bloom";
    this.labelsEl = document.createElement("div");
    this.labelsEl.className = "office-labels";

    this.mountRoot.appendChild(this.renderer.domElement);
    this.mountRoot.appendChild(windowBloom);
    this.mountRoot.appendChild(vignette);
    this.mountRoot.appendChild(this.labelsEl);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xeae1d3);
    this.scene.fog = new THREE.FogExp2(0xeae1d3, 0.0095);

    this.camera = new THREE.PerspectiveCamera(33, 16 / 9, 0.5, 90);

    this.roomParts = buildOfficeRoom(this.scene);
    this.museAssets = createMuseSharedAssets(makeContactShadowTexture());

    this.bindEvents();
    this.applyTheme(document.documentElement.dataset.theme === "dark");
    this.updateCameraTransform();
  }

  private bindEvents(): void {
    const canvas = this.renderer.domElement;

    canvas.addEventListener("pointermove", (ev) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -(((ev.clientY - rect.top) / rect.height) * 2 - 1);
      this.pointerNdc.set(nx, ny);
      this.pointerInside = true;
      // 最大 ±1.4° 轻视差（约束在 ±1.5° 内）
      this.parallaxTX = nx * THREE.MathUtils.degToRad(1.35);
      this.parallaxTY = ny * THREE.MathUtils.degToRad(0.95);
      this.updateHover();
    });

    canvas.addEventListener("pointerleave", () => {
      this.pointerInside = false;
      this.parallaxTX = 0;
      this.parallaxTY = 0;
      this.setHovered(null);
    });

    canvas.addEventListener("pointerdown", (ev) => {
      this.pointerDownPos.x = ev.clientX;
      this.pointerDownPos.y = ev.clientY;
    });

    canvas.addEventListener("pointerup", (ev) => {
      if (ev.button !== 0) return;
      const moved = Math.hypot(ev.clientX - this.pointerDownPos.x, ev.clientY - this.pointerDownPos.y);
      if (moved > 8) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      this.pointerNdc.set(
        ((ev.clientX - rect.left) / rect.width) * 2 - 1,
        -(((ev.clientY - rect.top) / rect.height) * 2 - 1),
      );
      const hitKey = this.pickAgentKey();
      if (hitKey) {
        const selector = `.office-hotspot[data-office-key="${CSS.escape(hitKey)}"]`;
        document.querySelector<HTMLButtonElement>(selector)?.click();
      }
    });

    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (mq) {
      this.reducedMotion = mq.matches;
      mq.addEventListener?.("change", (e) => {
        this.reducedMotion = e.matches;
        if (this.reducedMotion) {
          const now = performance.now();
          for (const st of agentStates.values()) seatDirectly(st, now);
        }
      });
    }

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.stopLoop();
      } else if (this.hostEl?.isConnected) {
        this.startLoop();
      }
    });

    this.themeObs = new MutationObserver(() => {
      this.applyTheme(document.documentElement.dataset.theme === "dark");
    });
    this.themeObs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
  }

  private applyTheme(isDark: boolean): void {
    const bgHex = isDark ? 0x241e19 : 0xebe3d5;
    (this.scene.background as THREE.Color).setHex(bgHex);
    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.setHex(bgHex);
      this.scene.fog.density = isDark ? 0.0115 : 0.0092;
    }

    // 暗色模式仅温柔压暗并增强暖灯氛围，房间保持暖光、绝不变成夜店风
    this.renderer.toneMappingExposure = isDark ? 0.88 : 1.02;
    this.roomParts.hemiLight.intensity = isDark ? 0.56 : 0.82;
    this.roomParts.windowSun.intensity = isDark ? 1.05 : 1.85;
    this.roomParts.windowSun.color.setHex(isDark ? 0x8cb8e8 : 0xaad5ff);
    this.roomParts.warmFill.intensity = isDark ? 0.54 : 0.50;
    this.roomParts.windowSkyMat.color.setHex(isDark ? 0x7a96bc : 0xffffff);
    this.roomParts.windowFloorMat.opacity = isDark ? 0.44 : 0.90;

    const lampBoost = isDark ? 1.48 : 1.0;
    this.roomParts.lampLights.forEach((l, i) => {
      const base = this.roomParts.lampBaseIntensities[i] ?? 2.4;
      l.intensity = base * lampBoost;
    });
    this.roomParts.lampBulbMats.forEach((m) => {
      m.emissiveIntensity = isDark ? 2.05 : 1.55;
    });
    const haloBoost = isDark ? 1.55 : 1.0;
    this.roomParts.lampHaloMats.forEach((m, i) => {
      const baseOp = this.roomParts.lampHaloBaseOpacities[i] ?? 0.24;
      m.opacity = Math.min(0.65, baseOp * haloBoost);
    });
    const screenBoost = isDark ? 1.24 : 1.0;
    this.roomParts.screenMats.forEach((m, i) => {
      const baseEm = this.roomParts.screenBaseEmissive[i] ?? 0.68;
      m.emissiveIntensity = baseEm * screenBoost;
    });

    this.mountRoot.classList.toggle("is-dark", isDark);
  }

  attach(el: HTMLElement): void {
    if (this.hostEl !== el) {
      this.resizeObs?.disconnect();
      el.appendChild(this.mountRoot);
      this.hostEl = el;
      this.resizeObs = new ResizeObserver(() => this.resize());
      this.resizeObs.observe(el);
    }
    this.applyTheme(document.documentElement.dataset.theme === "dark");
    this.resize();
    this.syncAgents();
    this.startLoop();
  }

  resize(): void {
    if (!this.hostEl) return;
    const rect = this.hostEl.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (w !== this.width || h !== this.height) {
      this.width = w;
      this.height = h;
      this.renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio || 1));
      this.renderer.setSize(w, h, false);
    }
    const aspect = w / h;
    this.camera.aspect = aspect;
    this.camera.fov = 33;
    this.camera.updateProjectionMatrix();

    // 根据容器宽高比自适应计算等距相机距离，贴近室内同时保证 25 工位 + 右下休息角完整入画
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const tanV = Math.tan(vFov / 2);
    const tanH = tanV * aspect;
    const needHalfW = 9.05;
    const needHalfH = 5.80;
    const distByH = needHalfH / tanV;
    const distByW = needHalfW / tanH;
    this.camDistance = clamp(Math.max(distByH, distByW), 18.0, 32.0);
    this.updateCameraTransform();
  }

  syncAgents(): void {
    const now = performance.now();
    const seen = new Set<string>();

    currentAgents.forEach((agent, idx) => {
      seen.add(agent.key);
      const st = ensureAgentState(agent, idx, now);
      if (this.reducedMotion && st.mode !== "work") {
        seatDirectly(st, now);
      }
      let rig = this.rigs.get(agent.key);
      if (!rig) {
        rig = buildMuseRig(agent, this.museAssets, this.labelsEl);
        this.rigs.set(agent.key, rig);
        this.scene.add(rig.root);
      }
      updateMusePlateHtml(rig, agent, this.hoveredKey === agent.key);
    });

    for (const [key, rig] of this.rigs) {
      if (!seen.has(key)) {
        this.scene.remove(rig.root);
        rig.labelEl.remove();
        this.rigs.delete(key);
        if (this.hoveredKey === key) this.setHovered(null);
      }
    }

    // 清理已离场员工占用的 POI 槽位（但保留 state 以便翻页/重排回来延续状态）
    for (const [poiId, ownerKey] of poiOccupants) {
      if (!seen.has(ownerKey)) {
        poiOccupants.delete(poiId);
      }
    }

    this.hitTargets = Array.from(this.rigs.values(), (r) => r.hitMesh);
  }

  private pickAgentKey(): string | null {
    if (!this.hitTargets.length) return null;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObjects(this.hitTargets, false);
    if (!hits.length) return null;
    return (hits[0].object.userData.agentKey as string) ?? null;
  }

  private updateHover(): void {
    if (!this.pointerInside) {
      this.setHovered(null);
      return;
    }
    this.setHovered(this.pickAgentKey());
  }

  private setHovered(key: string | null): void {
    if (this.hoveredKey === key) return;
    this.hoveredKey = key;
    this.renderer.domElement.style.cursor = key ? "pointer" : "";
    for (const agent of currentAgents) {
      const rig = this.rigs.get(agent.key);
      if (rig) updateMusePlateHtml(rig, agent, this.hoveredKey === agent.key);
    }
  }

  private updateCameraTransform(): void {
    const az = this.baseAzimuth + (this.reducedMotion ? 0 : this.parallaxX);
    const el = this.baseElevation + (this.reducedMotion ? 0 : this.parallaxY);
    const cosEl = Math.cos(el);
    this.camera.position.set(
      this.camTarget.x + this.camDistance * cosEl * Math.sin(az),
      this.camTarget.y + this.camDistance * Math.sin(el),
      this.camTarget.z + this.camDistance * cosEl * Math.cos(az),
    );
    this.camera.lookAt(this.camTarget);
  }

  private startLoop(): void {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    this.lastFpsGate = 0;
    this.rafId = requestAnimationFrame(this.frame);
  }

  private stopLoop(): void {
    if (!this.running) return;
    this.running = false;
    cancelAnimationFrame(this.rafId);
  }

  private readonly frame = (now: number): void => {
    if (!this.running) return;
    // 页面隐藏或视图已切走时自动停帧，节省 GPU/CPU
    if (document.hidden || !this.hostEl || !this.hostEl.isConnected) {
      this.stopLoop();
      return;
    }

    this.rafId = requestAnimationFrame(this.frame);

    // 封顶 30fps：跳过的 rAF 不更新 lastTime，dt 仍反映真实时间差
    if (this.lastFpsGate > 0 && now - this.lastFpsGate < Office3DEngine.FRAME_MIN_MS) {
      return;
    }
    this.lastFpsGate = now;

    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    // 1. 相机轻视差平滑插值
    if (!this.reducedMotion) {
      const lerpF = Math.min(1, dt * 4.2);
      this.parallaxX += (this.parallaxTX - this.parallaxX) * lerpF;
      this.parallaxY += (this.parallaxTY - this.parallaxY) * lerpF;
      this.updateCameraTransform();
    }

    // 2. 更新挂钟实时指针（每秒更新一次，热循环零对象分配）
    if (now - this.lastClockUpdate >= 1000 || this.lastClockUpdate === 0) {
      this.lastClockUpdate = now;
      const date = new Date();
      const mins = date.getMinutes() + date.getSeconds() / 60;
      const hrs = (date.getHours() % 12) + mins / 60;
      this.roomParts.minuteHand.rotation.z = -(mins / 60) * Math.PI * 2;
      this.roomParts.hourHand.rotation.z = -(hrs / 12) * Math.PI * 2;
    }

    // 3. 更新窗光微尘柔和漂浮
    if (!this.reducedMotion) {
      const posAttr = this.roomParts.dustPoints.geometry.getAttribute("position") as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      const base = this.roomParts.dustBase;
      const sec = now * 0.00045;
      for (let i = 0; i < base.length; i += 3) {
        const idx = i / 3;
        arr[i] = base[i] + Math.sin(sec + idx * 1.7) * 0.24;
        arr[i + 1] = base[i + 1] + Math.cos(sec * 0.85 + idx * 2.1) * 0.14;
        arr[i + 2] = base[i + 2] + Math.sin(sec * 0.65 + idx * 0.9) * 0.20;
      }
      posAttr.needsUpdate = true;
    }

    // 4. 更新全部 Muse 状态机、3D 姿态与 HTML 投影名牌/气泡
    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;
    const camPos = this.camera.position;
    this.activeChairSwivel.clear();
    this.activeEggChairSpin.clear();

    for (const agent of currentAgents) {
      const st = agentStates.get(agent.key);
      const rig = this.rigs.get(agent.key);
      if (!st || !rig) continue;

      if (!this.reducedMotion) {
        tickAgentState(st, now, dt, false);
      } else if (st.egg !== null) {
        clearAgentEgg(st, now, false);
      }

      if (st.transChairSeat >= 0 && (st.mode === "standup" || st.mode === "sitdown")) {
        const u = Math.sin(clamp(st.transT, 0, 1) * Math.PI);
        const dir = st.transArcX >= 0 ? 1 : -1;
        this.activeChairSwivel.set(st.transChairSeat, u * dir);
      } else if (!this.reducedMotion && st.egg === "spin") {
        this.activeEggChairSpin.set(SEATS[st.seat].id, st.eggSpinAngle);
      }

      const hovered = this.hoveredKey === agent.key;
      applyMusePose(rig, st, this.museAssets, now, dt, hovered, this.reducedMotion);

      // 将人物头顶上方坐标投影至屏幕像素（紧贴放大后兜帽/配饰上方，减少遮挡邻座）
      this.projVec.set(st.x, (1.03 + st.y) * MUSE_SCALE, st.z);
      const depthDist = this.projVec.distanceTo(camPos);
      this.projVec.project(this.camera);

      const sx = (this.projVec.x * halfW) + halfW;
      const sy = (-this.projVec.y * halfH) + halfH;
      const visible = this.projVec.z >= -1 && this.projVec.z <= 1;

      rig.labelEl.style.opacity = visible ? "1" : "0";
      rig.labelEl.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0)`;
      rig.labelEl.style.zIndex = hovered ? "900" : String(Math.max(1, Math.round(500 - depthDist * 10)));

      if (rig.lastBubble !== st.bubble) {
        rig.lastBubble = st.bubble;
        if (st.bubble) {
          rig.bubbleEl.textContent = st.bubble;
          rig.bubbleEl.classList.add("is-visible");
        } else {
          rig.bubbleEl.classList.remove("is-visible");
        }
      }
    }

    // 4.5 椅子联动：转椅子彩蛋与人物同步旋转（不后滑）；起身/坐下联动微旋与轻后滑
    const chairLerp = Math.min(1, dt * 10);
    for (const [seatId, ch] of this.roomParts.chairs) {
      const eggSpin = this.activeEggChairSpin.get(seatId);
      if (eggSpin !== undefined) {
        ch.swivelCur = 0;
        ch.group.rotation.y = ch.baseRotY + eggSpin;
        ch.group.position.z = ch.baseZ;
        ch.eggSpinActive = true;
      } else {
        if (ch.eggSpinActive) {
          ch.group.rotation.y = ch.baseRotY;
          ch.group.position.z = ch.baseZ;
          ch.eggSpinActive = false;
        }
        const targetSwivel = this.activeChairSwivel.get(seatId) ?? 0;
        if (Math.abs(targetSwivel - ch.swivelCur) > 0.001) {
          ch.swivelCur += (targetSwivel - ch.swivelCur) * chairLerp;
          ch.group.rotation.y = ch.baseRotY + ch.swivelCur * 0.58;
          ch.group.position.z = ch.baseZ + ch.sideSign * Math.abs(ch.swivelCur) * 0.14;
        }
      }
    }

    // 5. 指针在画面内时偶发刷新悬停（走动角色移入光标下）；指针移动已在 pointermove 里即时拾取
    if (this.pointerInside) {
      this.hoverRaycastTick++;
      if (this.hoverRaycastTick % 3 === 0) {
        this.updateHover();
      }
    } else {
      this.hoverRaycastTick = 0;
    }

    this.renderFrameCount++;
    // 隔一帧重算阴影（30fps 下约 15Hz），人物投影人眼几乎无感
    if (this.renderFrameCount % 2 === 0) {
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.renderer.render(this.scene, this.camera);
  };
}

let engine: Office3DEngine | null = null;

// ---------- 导出的 DOM 外壳与启动入口（保持与 main.ts 完全兼容） ----------
export function renderOfficeHtml(
  agents: OfficeAgentInput[],
  page: number,
  pageCount: number,
  total: number,
  onlineCount: number,
): string {
  currentAgents = agents;
  const now = performance.now();
  agents.forEach((agent, i) => ensureAgentState(agent, i, now));

  const hotspots = agents.map((agent) => `
    <button class="office-hotspot" data-office-key="${esc(agent.key)}"
      data-provider-id="${esc(agent.providerId)}" data-switch-uuid="${esc(agent.uuid)}"
      type="button" tabindex="-1" aria-hidden="true"></button>`).join("");

  return `
  <section class="office-wrap">
    <div class="office-head">
      <div class="office-title">办公室 <span>${total} 位员工 · ${onlineCount} 位在线</span></div>
      <div class="office-head-right">
        <span class="office-hint">点任意一位 Muse，进入他的聊天</span>
        ${pageCount > 1 ? `
          <button class="office-page-btn" data-office-page="-1" type="button" ${page <= 0 ? "disabled" : ""}>‹ 上一间</button>
          <span class="office-page-info">${page + 1} / ${pageCount}</span>
          <button class="office-page-btn" data-office-page="1" type="button" ${page >= pageCount - 1 ? "disabled" : ""}>下一间 ›</button>` : ""}
      </div>
    </div>
    <div class="office-scene">
      <div class="office-canvas"></div>
      ${agents.length ? "" : `<div class="office-empty">还没有员工入驻，先添加一个账号吧</div>`}
      ${hotspots}
    </div>
  </section>`;
}

export function startOfficeAnimations(): void {
  const el = document.querySelector<HTMLElement>(".office-canvas");
  if (!el) return;
  try {
    if (!engine) {
      engine = new Office3DEngine();
    }
    engine.attach(el);
  } catch (err) {
    // 兜底提示（如 WebGL 上下文不可用）
    console.error("[office3d] WebGL init failed:", err);
  }
}
