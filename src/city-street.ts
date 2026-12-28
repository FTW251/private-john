// SPEC-actions §28：现代化像素城市街道地图（mapId = 'city_street'）与五家店铺事件触发
// - 1024×1024 整图 / 32×32 格 / tileSize 32px；白名单制可走网格 + 4 向 A*（禁止斜穿墙角）
// - 南北出口（淡入淡出 250ms、冷却 1000ms、北出口未建兜底）
// - 五店 doorTile / triggerRect / 48px 接近提示 / E 键与点击门格触发 / 800ms 防抖 / 寻路中 E 键 200ms 排队
// - 优先级 出口 > 店铺 > 广场 ambient（同级取距脚底中心最近者）
// - 相机 lerp 0.12 + 边界钳制、树冠 0.85 半透明防遮挡、广场花瓣/落叶 ambient（最多 8 个，每 6–10s 一片）
// 本模块只做地图层表现与提示，不触碰任务/账号/对话等业务状态，也不新增 rAF（全部由既有 30 FPS 主循环驱动）。

import type { FacingDir } from "./office-layout";

// ---------- 28.1 地图接入参数 ----------
export const STREET_MAP_ID = "city_street";
export const STREET_NORTH_MAP_ID = "city_street_north";
export const STREET_RETURN_MAP_ID = "city_exterior";
export const STREET_TILE = 32;
export const STREET_COLS = 32;
export const STREET_ROWS = 32;
export const STREET_W = STREET_COLS * STREET_TILE; // 1024
export const STREET_H = STREET_ROWS * STREET_TILE; // 1024

// ---------- 28.3 出口 / 落点 / 过渡 ----------
export const STREET_EXIT_COL0 = 13;
export const STREET_EXIT_COL1 = 18;
export const STREET_NORTH_ROW = 0;
export const STREET_SOUTH_ROW = 31;
export const STREET_FADE_MS = 250; // 淡出 250ms + 淡入 250ms
export const STREET_EXIT_COOLDOWN_MS = 1000;
export const STREET_SPAWN_FROM_SOUTH = { col: 15, row: 30, facing: "up" as FacingDir };
export const STREET_SPAWN_FROM_NORTH = { col: 15, row: 1, facing: "down" as FacingDir };
export const STREET_NORTH_UNBUILT_TOAST = "下一区域建设中";

// ---------- 28.5 / 28.6 触发机制与表现 ----------
export const STREET_PROMPT_RADIUS_PX = 48; // 1.5 格
export const STREET_PROMPT_FADE_MS = 150;
export const STREET_SHOP_DEBOUNCE_MS = 800;
export const STREET_QUEUE_WINDOW_MS = 200;
export const STREET_HIGHLIGHT_MS = 300;
export const STREET_HIGHLIGHT_COLOR = "#E8B34B";
export const STREET_PROMPT_RISE_PX = 4;
export const STREET_TOAST_MS = 2000;
export const STREET_PETAL_MAX = 8;
export const STREET_PETAL_MIN_GAP_MS = 6000;
export const STREET_PETAL_MAX_GAP_MS = 10000;
export const STREET_CANOPY_ALPHA = 0.85;

// ---------- 28.7 相机 ----------
export const STREET_CAMERA_LERP = 0.12;

export type ShopId = "cafe" | "bakery" | "bookstore" | "convenience" | "florist";

export interface CellRect {
  col0: number;
  row0: number;
  col1: number; // 含
  row1: number; // 含
}

export interface ShopDef {
  id: ShopId;
  name: string;
  doorTile: { col: number; row: number };
  triggerRect: CellRect;
  /** 触发时主角需朝向（朝店门） */
  facing: FacingDir;
  /** SPEC §28.4 事件名 */
  event: string;
  /** 事件 Toast 文案（派活 #46：店铺内景未建，用治愈系小事件 Toast 呈现） */
  toast: string;
  /** 底图上店铺立面像素矩形（点击立面 = 点击店门，自动走到店门前） */
  facade: { x: number; y: number; w: number; h: number };
}

/** 五家店铺（doorTile / triggerRect / 朝向 / 事件名逐店对齐 SPEC §28.4） */
export const STREET_SHOPS: readonly ShopDef[] = [
  {
    id: "cafe",
    name: "咖啡馆",
    doorTile: { col: 11, row: 7 },
    triggerRect: { col0: 11, col1: 12, row0: 6, row1: 8 },
    facing: "left",
    event: "shop:cafe:enter",
    toast: "咖啡馆 · 咖啡师正在拉花，奶泡绽成一朵小郁金香 ☕",
    facade: { x: 40, y: 0, w: 236, h: 280 },
  },
  {
    id: "bakery",
    name: "蛋糕房",
    doorTile: { col: 20, row: 7 },
    triggerRect: { col0: 19, col1: 20, row0: 6, row1: 8 },
    facing: "right",
    event: "shop:bakery:enter",
    toast: "蛋糕房 · 新一炉蛋糕出炉啦，奶香飘了半条街 🍰",
    facade: { x: 750, y: 0, w: 236, h: 298 },
  },
  {
    id: "bookstore",
    name: "书店",
    doorTile: { col: 11, row: 16 },
    triggerRect: { col0: 11, col1: 12, row0: 15, row1: 17 },
    facing: "left",
    event: "shop:bookstore:enter",
    toast: "书店 · 书架顶上的橘猫伸了个懒腰，翻了个身继续睡 🐈",
    facade: { x: 40, y: 330, w: 236, h: 312 },
  },
  {
    id: "convenience",
    name: "便利店",
    doorTile: { col: 20, row: 16 },
    triggerRect: { col0: 19, col1: 20, row0: 15, row1: 17 },
    facing: "right",
    event: "shop:convenience:enter",
    toast: "便利店 · 关东煮咕嘟咕嘟，萝卜已经煮入味了 🍢",
    facade: { x: 750, y: 382, w: 274, h: 272 },
  },
  {
    id: "florist",
    name: "花店",
    doorTile: { col: 11, row: 25 },
    triggerRect: { col0: 11, col1: 12, row0: 24, row1: 26 },
    facing: "left",
    event: "shop:florist:enter",
    toast: "花店 · 新到的一捧向日葵，花香扑了满怀 🌻",
    facade: { x: 40, y: 700, w: 236, h: 262 },
  },
];

export const PLAZA_RECT: CellRect = { col0: 21, row0: 22, col1: 30, row1: 30 };
export const PLAZA_EVENT = "plaza:ambient";

// ---------- 28.2 可走区域与碰撞（白名单制） ----------
/** 白名单可走矩形（cost = 1）；未列出的格一律 Infinity */
const WALK_WHITELIST: readonly CellRect[] = [
  { col0: 13, row0: 0, col1: 18, row1: 31 }, // 主街路面（含 row 15–16 斑马线）
  { col0: 11, row0: 0, col1: 12, row1: 31 }, // 左人行道
  { col0: 19, row0: 0, col1: 20, row1: 31 }, // 右人行道
  PLAZA_RECT, // 右下小广场（扣除喷泉/花坛/长椅等道具格）
];

export interface StreetProp {
  id: string;
  kind: "tree" | "lamp" | "bench" | "planter" | "bike" | "vending" | "fountain" | "flowerbed" | "hedge" | "hydrant" | "bush";
  cells: CellRect;
}

/**
 * 街道道具阻挡格（cost = Infinity）：按底图实绘位置逐一标定，只贴边摆放、不堵主通道——
 * 人行道每行至少保留 1 列可走，主街 col 13–18 无任何道具。
 * 五家店铺建筑本体 / 遮阳棚 / 贩卖机 / 垃圾桶 / 店外花架位于 col 0–10 与 col 21+ 的非白名单区域，已默认 cost = Infinity。
 */
export const STREET_PROPS: readonly StreetProp[] = [
  // 左人行道（col 11）
  { id: "tree-l1", kind: "tree", cells: { col0: 11, row0: 5, col1: 11, row1: 5 } },
  { id: "lamp-l1", kind: "lamp", cells: { col0: 11, row0: 9, col1: 11, row1: 9 } },
  { id: "bike-l1", kind: "bike", cells: { col0: 11, row0: 12, col1: 11, row1: 13 } },
  { id: "tree-l2", kind: "tree", cells: { col0: 11, row0: 19, col1: 11, row1: 19 } },
  { id: "planter-l1", kind: "planter", cells: { col0: 11, row0: 20, col1: 11, row1: 21 } },
  { id: "tree-l3", kind: "tree", cells: { col0: 11, row0: 27, col1: 11, row1: 27 } },
  { id: "planter-l2", kind: "planter", cells: { col0: 11, row0: 29, col1: 11, row1: 30 } },
  // 右人行道（col 20）
  { id: "tree-r1", kind: "tree", cells: { col0: 20, row0: 5, col1: 20, row1: 5 } },
  { id: "lamp-r1", kind: "lamp", cells: { col0: 20, row0: 9, col1: 20, row1: 9 } },
  { id: "bench-r1", kind: "bench", cells: { col0: 20, row0: 13, col1: 20, row1: 14 } },
  { id: "lamp-r2", kind: "lamp", cells: { col0: 20, row0: 19, col1: 20, row1: 19 } },
  { id: "planter-r1", kind: "planter", cells: { col0: 20, row0: 20, col1: 20, row1: 21 } },
  { id: "lamp-r3", kind: "lamp", cells: { col0: 20, row0: 29, col1: 20, row1: 29 } },
  { id: "hydrant-r1", kind: "hydrant", cells: { col0: 20, row0: 30, col1: 20, row1: 30 } },
  // 右下小广场（花坛/长椅/灌木/喷泉；col 30 贴边通道与 row 22 / col 21 保证广场连通）
  { id: "flowerbed-bench", kind: "flowerbed", cells: { col0: 22, row0: 23, col1: 25, row1: 26 } },
  { id: "lamp-plaza", kind: "lamp", cells: { col0: 26, row0: 25, col1: 26, row1: 25 } },
  { id: "hedge-bench-plaza", kind: "hedge", cells: { col0: 27, row0: 23, col1: 29, row1: 25 } },
  { id: "fountain", kind: "fountain", cells: { col0: 26, row0: 27, col1: 28, row1: 28 } },
  { id: "fountain-spray", kind: "fountain", cells: { col0: 27, row0: 26, col1: 27, row1: 26 } },
  { id: "bench-plaza-2", kind: "bench", cells: { col0: 30, row0: 28, col1: 30, row1: 30 } },
  { id: "bench-plaza-3", kind: "bench", cells: { col0: 27, row0: 30, col1: 29, row1: 30 } },
  { id: "bush-plaza", kind: "bush", cells: { col0: 22, row0: 29, col1: 25, row1: 30 } },
];

/** 树冠（头顶层）：玩家脚底在树干基线上方且头部与树冠相交时，以 0.85 透明度重绘树冠防遮挡主角 */
export interface StreetCanopy {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  /** 树干基线 y：玩家脚底 y < baseY 才被树冠遮住（脚底 y 统一排序） */
  baseY: number;
}

export const STREET_CANOPIES: readonly StreetCanopy[] = [
  { cx: 377, cy: 110, rx: 46, ry: 72, baseY: 196 },
  { cx: 377, cy: 535, rx: 46, ry: 68, baseY: 620 },
  { cx: 377, cy: 796, rx: 46, ry: 76, baseY: 885 },
  { cx: 646, cy: 110, rx: 46, ry: 72, baseY: 196 },
  { cx: 990, cy: 765, rx: 42, ry: 78, baseY: 845 },
];

export interface StreetGrid {
  /** 1 = 可走（cost 1），0 = 不可走（cost Infinity） */
  walk: Uint8Array;
}

export function streetIdx(col: number, row: number): number {
  return row * STREET_COLS + col;
}

export function inStreetBounds(col: number, row: number): boolean {
  return col >= 0 && col < STREET_COLS && row >= 0 && row < STREET_ROWS;
}

export function inCellRect(rect: CellRect, col: number, row: number): boolean {
  return col >= rect.col0 && col <= rect.col1 && row >= rect.row0 && row <= rect.row1;
}

export function buildStreetGrid(): StreetGrid {
  const walk = new Uint8Array(STREET_COLS * STREET_ROWS);
  for (const r of WALK_WHITELIST) {
    for (let row = r.row0; row <= r.row1; row++) {
      for (let col = r.col0; col <= r.col1; col++) walk[streetIdx(col, row)] = 1;
    }
  }
  for (const prop of STREET_PROPS) {
    const c = prop.cells;
    for (let row = c.row0; row <= c.row1; row++) {
      for (let col = c.col0; col <= c.col1; col++) walk[streetIdx(col, row)] = 0;
    }
  }
  return { walk };
}

export function isStreetWalkable(grid: StreetGrid, col: number, row: number): boolean {
  return inStreetBounds(col, row) && grid.walk[streetIdx(col, row)] === 1;
}

export function streetCellOf(x: number, y: number): { col: number; row: number } {
  return {
    col: Math.min(STREET_COLS - 1, Math.max(0, Math.floor(x / STREET_TILE))),
    row: Math.min(STREET_ROWS - 1, Math.max(0, Math.floor(y / STREET_TILE))),
  };
}

export function streetCellCenter(col: number, row: number): { x: number; y: number } {
  return { x: col * STREET_TILE + STREET_TILE / 2, y: row * STREET_TILE + STREET_TILE / 2 };
}

// ---------- A*（四方向，路面/人行道/斑马线/广场 cost = 1，禁止斜穿墙角） ----------
const DIRS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [0, 1],
  [-1, 0],
  [1, 0],
];

/** 返回含起点与终点的格序列；不可达返回 null */
export function findStreetCellPath(
  grid: StreetGrid,
  from: { col: number; row: number },
  to: { col: number; row: number },
): Array<{ col: number; row: number }> | null {
  if (!isStreetWalkable(grid, from.col, from.row) || !isStreetWalkable(grid, to.col, to.row)) return null;
  const n = STREET_COLS * STREET_ROWS;
  const g = new Float64Array(n).fill(Infinity);
  const parent = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const open: number[] = [];
  const f = new Float64Array(n).fill(Infinity);
  const s = streetIdx(from.col, from.row);
  const t = streetIdx(to.col, to.row);
  g[s] = 0;
  f[s] = Math.abs(from.col - to.col) + Math.abs(from.row - to.row);
  open.push(s);
  while (open.length) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) {
      if (f[open[i]] < f[open[bi]]) bi = i;
    }
    const cur = open[bi];
    open.splice(bi, 1);
    if (cur === t) break;
    if (closed[cur]) continue;
    closed[cur] = 1;
    const cc = cur % STREET_COLS;
    const cr = Math.floor(cur / STREET_COLS);
    const pDir =
      parent[cur] >= 0
        ? [cc - (parent[cur] % STREET_COLS), cr - Math.floor(parent[cur] / STREET_COLS)]
        : null;
    for (const [dc, dr] of DIRS) {
      const nc = cc + dc;
      const nr = cr + dr;
      if (!isStreetWalkable(grid, nc, nr)) continue;
      const ni = streetIdx(nc, nr);
      if (closed[ni]) continue;
      // 基础代价 1；转弯附加极小惩罚，仅用于打破并列使路径走直线而非锯齿
      const turn = pDir && (pDir[0] !== dc || pDir[1] !== dr) ? 0.001 : 0;
      const ng = g[cur] + 1 + turn;
      if (ng < g[ni]) {
        g[ni] = ng;
        parent[ni] = cur;
        f[ni] = ng + Math.abs(nc - to.col) + Math.abs(nr - to.row);
        open.push(ni);
      }
    }
  }
  if (parent[t] < 0 && s !== t) return null;
  const out: Array<{ col: number; row: number }> = [];
  for (let c = t; c >= 0; c = c === s ? -1 : parent[c]) {
    out.push({ col: c % STREET_COLS, row: Math.floor(c / STREET_COLS) });
  }
  return out.reverse();
}

/** 自起点洪泛可达格（点击不可达格时用于就近改选可达落点） */
export function streetReachable(grid: StreetGrid, from: { col: number; row: number }): Uint8Array {
  const seen = new Uint8Array(STREET_COLS * STREET_ROWS);
  if (!isStreetWalkable(grid, from.col, from.row)) return seen;
  const stack = [streetIdx(from.col, from.row)];
  seen[stack[0]] = 1;
  while (stack.length) {
    const cur = stack.pop()!;
    const cc = cur % STREET_COLS;
    const cr = Math.floor(cur / STREET_COLS);
    for (const [dc, dr] of DIRS) {
      const nc = cc + dc;
      const nr = cr + dr;
      if (!isStreetWalkable(grid, nc, nr)) continue;
      const ni = streetIdx(nc, nr);
      if (seen[ni]) continue;
      seen[ni] = 1;
      stack.push(ni);
    }
  }
  return seen;
}

/** 在可达集中找离目标格（像素坐标）最近的一格 */
export function nearestReachableCell(
  reach: Uint8Array,
  px: number,
  py: number,
): { col: number; row: number } | null {
  let best: { col: number; row: number } | null = null;
  let bestD = Infinity;
  for (let i = 0; i < reach.length; i++) {
    if (!reach[i]) continue;
    const col = i % STREET_COLS;
    const row = Math.floor(i / STREET_COLS);
    const c = streetCellCenter(col, row);
    const d = Math.hypot(c.x - px, c.y - py);
    if (d < bestD) {
      bestD = d;
      best = { col, row };
    }
  }
  return best;
}

// ---------- 28.7 相机 ----------
export function clampStreetCamera(target: number, mapSize: number, viewSize: number): number {
  if (mapSize <= viewSize) return (mapSize - viewSize) / 2; // 视口 >= 地图：整图居中
  return Math.min(mapSize - viewSize, Math.max(0, target));
}

/** 相机目标（左上角）：主角居中并钳制在地图边界内 */
export function streetCameraTarget(
  px: number,
  py: number,
  viewW: number,
  viewH: number,
): { x: number; y: number } {
  return {
    x: clampStreetCamera(px - viewW / 2, STREET_W, viewW),
    y: clampStreetCamera(py - viewH / 2, STREET_H, viewH),
  };
}

// ---------- 28.5 触发解析（出口 > 店铺 > 广场，同级取最近） ----------
export type StreetTriggerKind = "exit" | "shop" | "plaza";

export interface StreetTrigger {
  kind: StreetTriggerKind;
  /** exit: 'north' | 'south'；shop: ShopId；plaza: 'plaza' */
  id: string;
  dist: number;
}

const TRIGGER_PRIORITY: Record<StreetTriggerKind, number> = { exit: 0, shop: 1, plaza: 2 };

export function shopDoorCenter(shop: ShopDef): { x: number; y: number } {
  return streetCellCenter(shop.doorTile.col, shop.doorTile.row);
}

/** 脚底中心距 doorTile 中心 <= 48px 且位于 triggerRect 内 */
export function isShopInRange(shop: ShopDef, x: number, y: number): boolean {
  const { col, row } = streetCellOf(x, y);
  if (!inCellRect(shop.triggerRect, col, row)) return false;
  const c = shopDoorCenter(shop);
  return Math.hypot(x - c.x, y - c.y) <= STREET_PROMPT_RADIUS_PX;
}

export function isInPlaza(grid: StreetGrid, x: number, y: number): boolean {
  const { col, row } = streetCellOf(x, y);
  return inCellRect(PLAZA_RECT, col, row) && isStreetWalkable(grid, col, row);
}

export function pickTopTrigger(candidates: readonly StreetTrigger[]): StreetTrigger | null {
  let best: StreetTrigger | null = null;
  for (const c of candidates) {
    if (
      !best ||
      TRIGGER_PRIORITY[c.kind] < TRIGGER_PRIORITY[best.kind] ||
      (TRIGGER_PRIORITY[c.kind] === TRIGGER_PRIORITY[best.kind] && c.dist < best.dist)
    ) {
      best = c;
    }
  }
  return best;
}

export function shopById(id: string): ShopDef | undefined {
  return STREET_SHOPS.find((s) => s.id === id);
}

/** 命中店铺立面或店门格（地图像素坐标） */
export function pickShopAtMapPoint(mx: number, my: number): ShopDef | null {
  for (const shop of STREET_SHOPS) {
    const f = shop.facade;
    if (mx >= f.x && mx <= f.x + f.w && my >= f.y && my <= f.y + f.h) return shop;
    const { col, row } = shop.doorTile;
    if (
      mx >= col * STREET_TILE &&
      mx < (col + 1) * STREET_TILE &&
      my >= row * STREET_TILE &&
      my < (row + 1) * STREET_TILE
    ) {
      return shop;
    }
  }
  return null;
}

export interface StreetPlayerView {
  x: number;
  y: number;
  facing: FacingDir;
  hasPath: boolean;
}

export interface StreetCallbacks {
  /** 暖木风 Toast（同时最多 1 条，新顶旧；由宿主 UI 实现） */
  toast?: (msg: string, durationMs: number) => void;
  /** SPEC §28.4 事件名：shop:<id>:enter / plaza:ambient */
  event?: (name: string) => void;
}

interface StreetPetal {
  x: number;
  y: number;
  vy: number;
  phase: number;
  born: number;
  leaf: boolean;
  /** 落地高度：接近时淡出，避免半空突然消失 */
  endY: number;
}

export type StreetExit = "north" | "south";

/** 街道场景运行时：相机、店铺提示、防抖/排队、出口冷却与广场粒子（纯地图层状态） */
export class StreetRuntime {
  readonly grid: StreetGrid = buildStreetGrid();
  camX = 0;
  camY = 0;
  callbacks: StreetCallbacks = {};
  readonly exitCooldownUntil: Record<StreetExit, number> = { north: 0, south: 0 };
  /** 点击店铺立面后自动走到门前，到达 triggerRect 即触发 */
  pendingShopId: ShopId | null = null;
  readonly shopLastTriggerAt: Record<ShopId, number> = {
    cafe: -Infinity,
    bakery: -Infinity,
    bookstore: -Infinity,
    convenience: -Infinity,
    florist: -Infinity,
  };
  private readonly promptAlpha: Record<ShopId, number> = {
    cafe: 0,
    bakery: 0,
    bookstore: 0,
    convenience: 0,
    florist: 0,
  };
  private readonly highlightStart: Record<ShopId, number> = {
    cafe: -Infinity,
    bakery: -Infinity,
    bookstore: -Infinity,
    convenience: -Infinity,
    florist: -Infinity,
  };
  private readonly riseAlpha: Record<ShopId, number> = {
    cafe: 0,
    bakery: 0,
    bookstore: 0,
    convenience: 0,
    florist: 0,
  };
  private queuedEAt = -Infinity;
  private plazaInside = false;
  private nextPetalAt = Infinity;
  petals: StreetPetal[] = [];
  private reach: Uint8Array | null = null;
  private reachKey = -1;

  /** 进入本图（从南进入 / 从北返回）：重置冷却、队列与相机 */
  enter(now: number, from: "south" | "north", viewW: number, viewH: number): void {
    const spawn = from === "south" ? STREET_SPAWN_FROM_SOUTH : STREET_SPAWN_FROM_NORTH;
    const c = streetCellCenter(spawn.col, spawn.row);
    this.exitCooldownUntil.north = from === "north" ? now + STREET_EXIT_COOLDOWN_MS : 0;
    this.exitCooldownUntil.south = from === "south" ? now + STREET_EXIT_COOLDOWN_MS : 0;
    this.pendingShopId = null;
    this.queuedEAt = -Infinity;
    this.plazaInside = false;
    this.nextPetalAt = Infinity;
    this.petals = [];
    this.snapCamera(c.x, c.y, viewW, viewH);
  }

  snapCamera(px: number, py: number, viewW: number, viewH: number): void {
    const t = streetCameraTarget(px, py, viewW, viewH);
    this.camX = t.x;
    this.camY = t.y;
  }

  /** 相机跟随：线性插值 0.12（按 30 FPS 帧步长归一，保证不同帧率下手感一致）+ 边界钳制 */
  updateCamera(px: number, py: number, viewW: number, viewH: number, dt: number): void {
    const t = streetCameraTarget(px, py, viewW, viewH);
    const k = 1 - Math.pow(1 - STREET_CAMERA_LERP, Math.max(0, dt) * 30);
    this.camX += (t.x - this.camX) * k;
    this.camY += (t.y - this.camY) * k;
    if (Math.abs(t.x - this.camX) < 0.01) this.camX = t.x;
    if (Math.abs(t.y - this.camY) < 0.01) this.camY = t.y;
  }

  /** 当前脚底所在位置的全部候选触发（exit 仅在未冷却时计入） */
  collectTriggers(now: number, v: StreetPlayerView): StreetTrigger[] {
    const list: StreetTrigger[] = [];
    const { col, row } = streetCellOf(v.x, v.y);
    if (col >= STREET_EXIT_COL0 && col <= STREET_EXIT_COL1) {
      if (row === STREET_NORTH_ROW && now >= this.exitCooldownUntil.north) {
        list.push({ kind: "exit", id: "north", dist: 0 });
      } else if (row === STREET_SOUTH_ROW && now >= this.exitCooldownUntil.south) {
        list.push({ kind: "exit", id: "south", dist: 0 });
      }
    }
    for (const shop of STREET_SHOPS) {
      if (!isShopInRange(shop, v.x, v.y)) continue;
      const c = shopDoorCenter(shop);
      list.push({ kind: "shop", id: shop.id, dist: Math.hypot(v.x - c.x, v.y - c.y) });
    }
    if (isInPlaza(this.grid, v.x, v.y)) list.push({ kind: "plaza", id: "plaza", dist: 0 });
    return list;
  }

  resolveTrigger(now: number, v: StreetPlayerView): StreetTrigger | null {
    return pickTopTrigger(this.collectTriggers(now, v));
  }

  /** 出口判定：朝向匹配（或已停步）才触发；返回应触发的出口 */
  checkExit(now: number, v: StreetPlayerView): StreetExit | null {
    const top = this.resolveTrigger(now, v);
    if (!top || top.kind !== "exit") return null;
    if (top.id === "north" && (v.facing === "up" || !v.hasPath)) return "north";
    if (top.id === "south" && (v.facing === "down" || !v.hasPath)) return "south";
    return null;
  }

  /** 触发店铺事件：800ms 防抖；门格暖金描边 300ms + 提示胶囊上浮 4px 淡出 + Toast */
  fireShop(shop: ShopDef, now: number): boolean {
    if (now - this.shopLastTriggerAt[shop.id] < STREET_SHOP_DEBOUNCE_MS) return false;
    this.shopLastTriggerAt[shop.id] = now;
    this.highlightStart[shop.id] = now;
    this.riseAlpha[shop.id] = Math.max(0.0001, this.promptAlpha[shop.id]);
    this.promptAlpha[shop.id] = 0;
    this.pendingShopId = null;
    this.queuedEAt = -Infinity;
    this.callbacks.event?.(shop.event);
    this.callbacks.toast?.(shop.toast, STREET_TOAST_MS);
    return true;
  }

  /** 玩家按 E：范围内直接触发；寻路中不打断寻路，仅排队一次（200ms 内有效） */
  pressInteract(now: number, v: StreetPlayerView): ShopDef | null {
    const top = this.resolveTrigger(now, v);
    if (top && top.kind === "shop") {
      const shop = shopById(top.id);
      if (shop && this.fireShop(shop, now)) return shop;
      return null;
    }
    if (v.hasPath) this.queuedEAt = now;
    return null;
  }

  /** 点击店铺立面/门格：在范围内直接触发，否则登记待触发（到达 triggerRect 后触发） */
  clickShop(shop: ShopDef, now: number, v: StreetPlayerView): ShopDef | null {
    if (isShopInRange(shop, v.x, v.y)) {
      this.pendingShopId = null;
      return this.fireShop(shop, now) ? shop : null;
    }
    this.pendingShopId = shop.id;
    return null;
  }

  /**
   * 每帧（随既有 30 FPS 主循环）：提示胶囊淡入淡出、排队 E 键、点击门格到达触发、广场 ambient。
   * `interactive=false`（场景切换淡入淡出中）时仅推进视觉，不触发事件。
   * 返回本帧触发的店铺（供宿主让主角转向店门）。
   */
  tick(
    now: number,
    dt: number,
    v: StreetPlayerView,
    reducedMotion: boolean,
    interactive: boolean,
  ): ShopDef | null {
    let fired: ShopDef | null = null;
    const top = interactive ? this.resolveTrigger(now, v) : null;
    const topShopId = top && top.kind === "shop" ? (top.id as ShopId) : null;

    if (interactive) {
      // 排队的 E：200ms 内到达范围则触发一次，超时丢弃
      if (this.queuedEAt > -Infinity) {
        if (now - this.queuedEAt > STREET_QUEUE_WINDOW_MS) {
          this.queuedEAt = -Infinity;
        } else if (topShopId) {
          const shop = shopById(topShopId);
          this.queuedEAt = -Infinity;
          if (shop && this.fireShop(shop, now)) fired = shop;
        }
      }
      // 点击店铺门格后自动走到门前，到达（路径走完）即触发
      if (!fired && this.pendingShopId) {
        const shop = shopById(this.pendingShopId);
        if (shop && isShopInRange(shop, v.x, v.y) && !v.hasPath) {
          if (this.fireShop(shop, now)) fired = shop;
        } else if (!v.hasPath) {
          this.pendingShopId = null; // 无法到达：丢弃
        }
      }
    }

    // 接近提示：淡入 150ms / 淡出 150ms
    const step = dt / (STREET_PROMPT_FADE_MS / 1000);
    for (const shop of STREET_SHOPS) {
      const want = topShopId === shop.id && now - this.highlightStart[shop.id] >= STREET_HIGHLIGHT_MS ? 1 : 0;
      const a = this.promptAlpha[shop.id];
      this.promptAlpha[shop.id] = want ? Math.min(1, a + step) : Math.max(0, a - step);
    }

    // 广场 ambient：进入触发 plaza:ambient，之后每 6–10s 飘一片花瓣/落叶，同时最多 8 个
    const inPlaza = interactive && top?.kind === "plaza";
    if (inPlaza && !this.plazaInside) {
      this.plazaInside = true;
      this.nextPetalAt = now + this.petalGap();
      this.callbacks.event?.(PLAZA_EVENT);
    } else if (!inPlaza && this.plazaInside && interactive) {
      this.plazaInside = false;
      this.nextPetalAt = Infinity;
    }
    if (this.plazaInside && !reducedMotion && now >= this.nextPetalAt) {
      if (this.petals.length < STREET_PETAL_MAX) this.spawnPetal(now);
      this.nextPetalAt = now + this.petalGap();
    }
    this.tickPetals(now, dt);
    return fired;
  }

  private petalGap(): number {
    return STREET_PETAL_MIN_GAP_MS + Math.random() * (STREET_PETAL_MAX_GAP_MS - STREET_PETAL_MIN_GAP_MS);
  }

  private spawnPetal(now: number): void {
    const x0 = PLAZA_RECT.col0 * STREET_TILE;
    const x1 = (PLAZA_RECT.col1 + 1) * STREET_TILE;
    this.petals.push({
      x: x0 + Math.random() * (x1 - x0),
      y: PLAZA_RECT.row0 * STREET_TILE - 30 + Math.random() * 20,
      vy: 14 + Math.random() * 10,
      phase: Math.random() * Math.PI * 2,
      born: now,
      leaf: Math.random() < 0.4,
      endY: (PLAZA_RECT.row0 + 2) * STREET_TILE + Math.random() * 5 * STREET_TILE,
    });
  }

  private tickPetals(now: number, dt: number): void {
    if (!this.petals.length) return;
    for (const pt of this.petals) {
      pt.y += pt.vy * dt;
      pt.x += Math.sin(pt.phase + now * 0.0022) * 10 * dt;
    }
    this.petals = this.petals.filter((pt) => pt.y < pt.endY && now - pt.born < 30000);
  }

  /** 玩家路径规划：返回像素路径（4 向，不含当前所在格中心） */
  planPath(
    px: number,
    py: number,
    activeWaypoint: readonly [number, number] | null,
    goalX: number,
    goalY: number,
  ): { path: Array<[number, number]>; goal: { x: number; y: number } } | null {
    // 在途重规划：先走完当前这一格再转向，保证只在格心转弯、不斜穿
    const startPx = activeWaypoint ?? [px, py];
    const start = streetCellOf(startPx[0], startPx[1]);
    if (!isStreetWalkable(this.grid, start.col, start.row)) return null;
    const key = streetIdx(start.col, start.row);
    if (!this.reach || this.reachKey !== key) {
      this.reach = streetReachable(this.grid, start);
      this.reachKey = key;
    }
    const gc = streetCellOf(goalX, goalY);
    const goalCell = this.reach[streetIdx(gc.col, gc.row)] ? gc : nearestReachableCell(this.reach, goalX, goalY);
    if (!goalCell) return null;
    const cells = findStreetCellPath(this.grid, start, goalCell);
    if (!cells) return null;
    const path: Array<[number, number]> = [];
    if (activeWaypoint) {
      path.push([activeWaypoint[0], activeWaypoint[1]]);
    }
    for (let i = 1; i < cells.length; i++) {
      const c = streetCellCenter(cells[i].col, cells[i].row);
      path.push([c.x, c.y]);
    }
    // 起点格中心与当前位置偏离（非整格停步）时，先回到格心再出发
    if (!activeWaypoint) {
      const c0 = streetCellCenter(start.col, start.row);
      if (Math.hypot(c0.x - px, c0.y - py) > 1.5) path.unshift([c0.x, c0.y]);
    }
    return { path, goal: streetCellCenter(goalCell.col, goalCell.row) };
  }

  // ---------- 渲染（调用前宿主已 translate(-camX, -camY)，逻辑坐标 = 地图像素） ----------
  drawBackground(ctx: CanvasRenderingContext2D, img: CanvasImageSource | null): void {
    ctx.imageSmoothingEnabled = false;
    if (img) {
      ctx.drawImage(img, 0, 0, STREET_W, STREET_H);
    } else {
      ctx.fillStyle = "#6b8e70";
      ctx.fillRect(0, 0, STREET_W, STREET_H);
      ctx.fillStyle = "#8c8c8c";
      ctx.fillRect(STREET_EXIT_COL0 * STREET_TILE, 0, 6 * STREET_TILE, STREET_H);
    }
  }

  /** 地面层提示：出口指示 + 触发店门暖金描边（位于主角之下） */
  drawGroundFx(ctx: CanvasRenderingContext2D, now: number): void {
    ctx.save();
    for (const shop of STREET_SHOPS) {
      if (now - this.highlightStart[shop.id] < STREET_HIGHLIGHT_MS) {
        const { col, row } = shop.doorTile;
        const x = col * STREET_TILE;
        const y = row * STREET_TILE;
        ctx.fillStyle = "rgba(232, 179, 75, 0.20)";
        ctx.fillRect(x, y, STREET_TILE, STREET_TILE);
        ctx.strokeStyle = STREET_HIGHLIGHT_COLOR;
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 1, y + 1, STREET_TILE - 2, STREET_TILE - 2);
      }
    }
    this.drawExitHint(ctx, "▲ 下一区域", STREET_NORTH_ROW + 1.4);
    this.drawExitHint(ctx, "▼ 回办公室", STREET_SOUTH_ROW - 0.9);
    ctx.restore();
  }

  private drawExitHint(ctx: CanvasRenderingContext2D, label: string, rowF: number): void {
    const cx = ((STREET_EXIT_COL0 + STREET_EXIT_COL1 + 1) / 2) * STREET_TILE;
    const cy = Math.round(rowF * STREET_TILE);
    ctx.font = '700 11px "PingFang SC", "Segoe UI", system-ui, sans-serif';
    const w = Math.ceil(ctx.measureText(label).width) + 16;
    ctx.globalAlpha = 0.72;
    ctx.fillStyle = "rgba(78, 47, 23, 0.84)";
    this.roundRect(ctx, Math.round(cx - w / 2), cy - 9, w, 18, 9);
    ctx.fill();
    ctx.strokeStyle = "rgba(242, 212, 162, 0.84)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = 0.95;
    ctx.fillStyle = "#fff3dc";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, Math.round(cx), cy + 0.5);
    ctx.globalAlpha = 1;
  }

  /** 头顶层：树冠半透明 0.85 防遮挡主角（脚底 y 统一排序：玩家在树干基线上方时才被树冠盖住） */
  drawOverhead(
    ctx: CanvasRenderingContext2D,
    img: CanvasImageSource | null,
    footX: number,
    footY: number,
    headH: number,
  ): void {
    if (!img) return;
    for (const c of STREET_CANOPIES) {
      if (footY >= c.baseY) continue;
      const hx0 = footX - 14;
      const hx1 = footX + 14;
      const hy0 = footY - headH;
      const hy1 = footY;
      if (hx1 < c.cx - c.rx || hx0 > c.cx + c.rx || hy1 < c.cy - c.ry || hy0 > c.cy + c.ry) continue;
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(c.cx, c.cy, c.rx, c.ry, 0, 0, Math.PI * 2);
      ctx.clip();
      ctx.globalAlpha = STREET_CANOPY_ALPHA;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, 0, 0, STREET_W, STREET_H);
      ctx.restore();
    }
  }

  /** 顶层 UI：店门提示胶囊（暖木风「E 进入」+ 店名）与广场花瓣/落叶 */
  drawTopFx(ctx: CanvasRenderingContext2D, now: number): void {
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    for (const shop of STREET_SHOPS) {
      const sinceHl = now - this.highlightStart[shop.id];
      let alpha = this.promptAlpha[shop.id];
      let rise = 0;
      if (sinceHl >= 0 && sinceHl < STREET_HIGHLIGHT_MS) {
        const u = sinceHl / STREET_HIGHLIGHT_MS;
        alpha = this.riseAlpha[shop.id] * (1 - u);
        rise = STREET_PROMPT_RISE_PX * u;
      }
      if (alpha <= 0.01) continue;
      const c = shopDoorCenter(shop);
      this.drawPromptCapsule(ctx, `E 进入 · ${shop.name}`, Math.round(c.x), Math.round(c.y - 40 - rise), alpha);
    }
    for (const pt of this.petals) {
      const a = Math.max(0, Math.min(1, (pt.endY - pt.y) / 24)) * 0.92;
      ctx.fillStyle = pt.leaf ? `rgba(217, 137, 59, ${a.toFixed(2)})` : `rgba(242, 166, 179, ${a.toFixed(2)})`;
      if (pt.leaf) ctx.fillRect(Math.round(pt.x), Math.round(pt.y), 3, 3);
      else ctx.fillRect(Math.round(pt.x), Math.round(pt.y), 3, 2);
    }
    ctx.restore();
  }

  private drawPromptCapsule(
    ctx: CanvasRenderingContext2D,
    text: string,
    cx: number,
    cy: number,
    alpha: number,
  ): void {
    ctx.save();
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.font = '700 11px "PingFang SC", "Segoe UI", system-ui, sans-serif';
    const w = Math.ceil(ctx.measureText(text).width) + 18;
    const h = 20;
    const x = Math.round(cx - w / 2);
    const y = Math.round(cy - h / 2);
    ctx.fillStyle = "rgba(78, 47, 23, 0.94)";
    this.roundRect(ctx, x, y, w, h, 10);
    ctx.fill();
    ctx.strokeStyle = "#d9a156";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#fff2d6";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, cx, y + h / 2 + 0.5);
    ctx.restore();
  }

  private roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(x, y, w, h, r);
    } else {
      ctx.rect(x, y, w, h);
    }
  }
}
