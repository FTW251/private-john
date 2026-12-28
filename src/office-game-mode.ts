// SPEC-actions §25 & §27.3–§27.4：办公室游戏模式
// - 四管理员门四态状态机（closed / opening / open / closing，240ms 三帧，opening 第 120ms 起 cost=1 放行，
//   closing 开始瞬间 cost=Infinity，门格及相邻 4 格连续 800ms 无人占用才自动关门，防夹人，手动关门 2s 冷却）
// - 增量更新 A* 寻路网格 + 在途角色路径重规划 + 门扇朝墙内开 + 按脚底 Y 统一排序
// - 主角 Muse 精灵接入 src/assets/claude-manager-sprite.png（4×5 切帧、anchor (0.5, 0.9375)、64×64 硬边显示、
//   140ms/帧位移绑定、静止锁 col1 交汇帧、bobY=-2px 与阴影呼吸、<=180ms 坐站无缝切换、加载失败静默回退旧精灵）

import cityExteriorUrl from "./assets/city-exterior.png";
import cityStreetUrl from "./assets/city-street-map.png";
import museSpriteUrl from "./assets/claude-manager-sprite.png";
import {
  officeAtlas,
  SCENE_H,
  SCENE_W,
  TILE_SIZE,
  WALK_BOB_PASSING_Y,
  WALK_SHADOW_BASE_ALPHA,
  WALK_SHADOW_BASE_SCALE,
  WALK_SHADOW_BOB_ALPHA,
  WALK_SHADOW_BOB_SCALE,
  WALK_SPEED_PX,
} from "./office-atlas";
import {
  applyGamePlayerNavOverrides,
  findNavPath,
  MANAGER_DOOR_SPECS,
  MANAGER_OFFICES,
  NAV_CELL,
  NAV_H,
  NAV_W,
  type FacingDir,
  type ManagerDoorSpec,
  type NavGrid,
  type PlacedFurniture,
} from "./office-layout";
import {
  pickShopAtMapPoint,
  STREET_FADE_MS,
  STREET_NORTH_UNBUILT_TOAST,
  STREET_SPAWN_FROM_NORTH,
  STREET_SPAWN_FROM_SOUTH,
  STREET_EXIT_COOLDOWN_MS,
  STREET_TOAST_MS,
  StreetRuntime,
  streetCellCenter,
  streetCellOf,
  type StreetCallbacks,
  type StreetPlayerView,
} from "./city-street";
import type { OfficeAgentInput } from "./office";
import type { OfficeCharacterCardTarget } from "./office-character-card";

/** office 办公室 / city 旧城市外景（街道图加载失败时的回退地图） / street SPEC §28 城市街道 city_street */
export type GameScene = "office" | "city" | "street";
export type DoorState = "closed" | "opening" | "open" | "closing";
export type DoorFrameIndex = 0 | 1 | 2;

export const CITY_WALK_SPEED_PX = 76;
export const OFFICE_EXIT_RECT = { x: 440, y: 502, w: 80, h: 28 } as const;
export const CITY_RETURN_RECT = { x: 418, y: 198, w: 124, h: 48 } as const;
export const CITY_SPAWN = { x: 480, y: 240 } as const;
/** 办公室 EXIT 默认前往的室外地图；街道图加载失败时自动回退 'city' 外景 */
export const OFFICE_EXIT_TARGET: GameScene = "street";

// SPEC §27.3 门状态机与寻路同步精密常量
export const DOOR_ANIM_DURATION_MS = 240;
export const DOOR_FRAME_STEP_MS = 80; // 240ms / 3 帧
export const DOOR_PASSABLE_AFTER_MS = 120; // opening 第 120ms 起 cost=1 放行
export const DOOR_AUTO_CLOSE_IDLE_MS = 800; // open 后门格及相邻 4 格连续 800ms 无人占用才 closing
export const DOOR_MANUAL_LOCK_MS = 2000; // 手动关门后 2s 内不被自动逻辑重开（路径必经除外）
export const DOOR_AUTO_TRIGGER_LOOKAHEAD_PX = 28; // 距门 1 格（~20px）提前触发 opening

// SPEC §27.4 主角（Muse 管理者）精灵接入精密常量
export const MUSE_SPRITE_COLS = 4;
export const MUSE_SPRITE_ROWS = 5;
export const MUSE_SPRITE_CANONICAL_W = 512;
export const MUSE_SPRITE_CANONICAL_H = 640;
export const MUSE_SPRITE_FRAME_W = 128;
export const MUSE_SPRITE_FRAME_H = 128;
export const MUSE_SPRITE_ANCHOR_X_PX = 64; // anchorX = 0.5
export const MUSE_SPRITE_ANCHOR_Y_PX = 120; // anchorY = 0.9375
export const MUSE_SPRITE_ANCHOR_X = 0.5;
export const MUSE_SPRITE_ANCHOR_Y = 0.9375;
export const MUSE_SPRITE_SCALE = 0.5;
export const MUSE_SPRITE_DISPLAY_W = 64;
export const MUSE_SPRITE_DISPLAY_H = 64;
export const MUSE_WALK_FRAME_MS = 140;
export const MUSE_WALK_CYCLE_MS = 560; // 140ms × 4
export const MUSE_IDLE_COL = 1; // 静止立即锁定 col1 交汇帧
export const MUSE_SIT_TRANS_MS = 160; // <= 180ms 坐/站平滑过渡
export const MUSE_NAMEPLATE_OFFSET_Y = 58; // 铭牌定位以锚点向上偏移 58px
export const MUSE_FACING_DEBOUNCE_MS = 100; // 80–120ms 转向防抖

// 主角工位坐/站精准坐标（配合 desk_exec 锚点 (282, 152)）
export const MUSE_DESK_EXEC_Y = 152;
export const MUSE_SEAT_POS = { x: MANAGER_OFFICES[1].deskAnchorX, y: 140 } as const;
export const MUSE_STAND_POS = { x: MANAGER_OFFICES[1].deskAnchorX, y: 124 } as const;

const PROX_CARD_ENTER = 44;
const PROX_CARD_EXIT = 64;
const PROX_DWELL_MS = 180;
const EVENT_COOLDOWN_MIN = 45_000;
const EVENT_COOLDOWN_MAX = 90_000;
const FADE_MS = 300;
const TARGET_MARKER_PHASE_MS = 900;

export interface ManagerDoorRuntime {
  readonly spec: ManagerDoorSpec;
  state: DoorState;
  stateChangedAt: number;
  frame: DoorFrameIndex;
  /** 门格寻路代价：closed / closing / opening(<120ms) = Infinity；opening(>=120ms) / open = 1 */
  navCost: number;
  emptySince: number;
  manualCloseLockUntil: number;
}

export interface ActorFootprint {
  x: number;
  y: number;
}

export interface GamePlayerState {
  x: number;
  y: number;
  facing: FacingDir;
  path: Array<[number, number]>;
  speed: number;
  stridePhase: number;
  frameIndex: number;
  pendingFacing: FacingDir | null;
  pendingFacingAt: number;
  isSeated: boolean;
  standMode: "idle" | "standup" | "sitdown";
  standT: number;
  standFromX: number;
  standFromY: number;
  standToX: number;
  standToY: number;
  pendingSitAtDesk: boolean;
  scene: GameScene;
  goalMarker: { x: number; y: number } | null;
  markerPhase: number;
  waitingDoorId: string | null;
}

export interface GameProximityCallbacks {
  showCard: (target: OfficeCharacterCardTarget, head: { x: number; y: number }) => void;
  closeCard: () => void;
  buildAgentCard: (agent: OfficeAgentInput) => OfficeCharacterCardTarget;
  buildManagerCard: (idx: number) => OfficeCharacterCardTarget;
  agentHead: (key: string) => { x: number; y: number } | null;
  managerHead: (idx: number) => { x: number; y: number } | null;
  pickAgentAt: (x: number, y: number) => string | null;
  pickManagerAt: (x: number, y: number) => number | null;
  isManagerDisabled?: (idx: number) => boolean;
}

export interface ActiveGameEvent {
  kind: string;
  label: string;
  until: number;
  x: number;
  y: number;
}

export interface DoorRenderEntry {
  id: string;
  sortY: number;
  sortX: number;
  frame: DoorFrameIndex;
  draw: (ctx: CanvasRenderingContext2D) => void;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function cloneGrid(grid: NavGrid): NavGrid {
  return {
    blocked: new Uint8Array(grid.blocked),
    cost: new Uint8Array(grid.cost),
  };
}

function markRectBlocked(blocked: Uint8Array, x0: number, y0: number, x1: number, y1: number): void {
  const gx0 = Math.max(0, Math.floor(x0 / NAV_CELL));
  const gy0 = Math.max(0, Math.floor(y0 / NAV_CELL));
  const gx1 = Math.min(NAV_W - 1, Math.floor((x1 - 1) / NAV_CELL));
  const gy1 = Math.min(NAV_H - 1, Math.floor((y1 - 1) / NAV_CELL));
  for (let gy = gy0; gy <= gy1; gy++) {
    for (let gx = gx0; gx <= gx1; gx++) {
      blocked[gy * NAV_W + gx] = 1;
    }
  }
}

function nearestWalkableGoal(grid: NavGrid, gx: number, gy: number): [number, number] | null {
  if (!grid.blocked[gy * NAV_W + gx]) return [gx, gy];
  for (let r = 1; r <= 8; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const nx = gx + dx;
        const ny = gy + dy;
        if (nx >= 0 && nx < NAV_W && ny >= 0 && ny < NAV_H && !grid.blocked[ny * NAV_W + nx]) {
          return [nx, ny];
        }
      }
    }
  }
  return null;
}

export function buildCityNavGrid(): NavGrid {
  const blocked = new Uint8Array(NAV_W * NAV_H);
  const cost = new Uint8Array(NAV_W * NAV_H);
  cost.fill(10);

  markRectBlocked(blocked, 0, 0, SCENE_W, 18);
  markRectBlocked(blocked, 0, SCENE_H - 20, SCENE_W, SCENE_H);
  markRectBlocked(blocked, 0, 0, 16, SCENE_H);
  markRectBlocked(blocked, SCENE_W - 16, 0, SCENE_W, SCENE_H);

  // 两侧楼体与上沿建筑群
  markRectBlocked(blocked, 0, 18, 300, 300);
  markRectBlocked(blocked, 660, 18, SCENE_W, 300);
  markRectBlocked(blocked, 320, 18, 640, 160);

  // 中央大门两侧柱体（留出门洞可行走带）
  markRectBlocked(blocked, 320, 160, 400, 270);
  markRectBlocked(blocked, 560, 160, 640, 270);

  // 街边长椅、花坛
  markRectBlocked(blocked, 120, 360, 200, 420);
  markRectBlocked(blocked, 760, 360, 840, 420);
  markRectBlocked(blocked, 240, 430, 310, 470);
  markRectBlocked(blocked, 650, 430, 720, 470);

  for (let gy = 1; gy < NAV_H - 1; gy++) {
    for (let gx = 1; gx < NAV_W - 1; gx++) {
      const idx = gy * NAV_W + gx;
      if (blocked[idx]) continue;
      if (blocked[idx - 1] || blocked[idx + 1] || blocked[idx - NAV_W] || blocked[idx + NAV_W]) {
        cost[idx] = 16;
      }
    }
  }

  return { blocked, cost };
}

/** 增量同步单扇门的寻路网格（不改变地图其他格碰撞） */
export function applyDoorToNavGrid(grid: NavGrid, door: ManagerDoorRuntime): void {
  const passable = Number.isFinite(door.navCost);
  const { navCol0, navCol1, navRow0, navRow1 } = door.spec;
  for (let gy = navRow0; gy <= navRow1; gy++) {
    for (let gx = navCol0; gx <= navCol1; gx++) {
      if (gx < 0 || gx >= NAV_W || gy < 0 || gy >= NAV_H) continue;
      const idx = gy * NAV_W + gx;
      if (passable) {
        grid.blocked[idx] = 0;
        grid.cost[idx] = 1;
      } else {
        grid.blocked[idx] = 1;
        grid.cost[idx] = 255;
      }
    }
  }
}

/** 判定某点（脚底逻辑坐标）是否占用门格本身（防夹人判定区） */
export function isPointInDoorCell(spec: ManagerDoorSpec, x: number, y: number): boolean {
  const x0 = spec.navCol0 * NAV_CELL - 2;
  const x1 = (spec.navCol1 + 1) * NAV_CELL + 2;
  const y0 = spec.navRow0 * NAV_CELL - 2;
  const y1 = (spec.navRow1 + 1) * NAV_CELL + 2;
  return x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

/** 判定某点是否占用门格或其上/下/左/右相邻 4 格（每格 1 TILE_SIZE = 20px） */
export function isPointInDoorOrAdjacent4(spec: ManagerDoorSpec, x: number, y: number): boolean {
  const x0 = spec.navCol0 * NAV_CELL;
  const x1 = (spec.navCol1 + 1) * NAV_CELL;
  const y0 = spec.navRow0 * NAV_CELL;
  const y1 = (spec.navRow1 + 1) * NAV_CELL;
  const pad = TILE_SIZE;
  // 门格本身
  if (x >= x0 - 2 && x <= x1 + 2 && y >= y0 - 2 && y <= y1 + 2) return true;
  // 北 / 南相邻格
  if (x >= x0 && x <= x1 && ((y >= y0 - pad && y < y0) || (y > y1 && y <= y1 + pad))) return true;
  // 西 / 东相邻格
  if (y >= y0 && y <= y1 && ((x >= x0 - pad && x < x0) || (x > x1 && x <= x1 + pad))) return true;
  return false;
}

/** 判定折线段 (x0,y0)->(x1,y1) 是否穿过指定门格 */
function segmentTouchesDoorCell(
  spec: ManagerDoorSpec,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): boolean {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(2, Math.ceil(dist / 6));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    if (isPointInDoorCell(spec, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)) {
      return true;
    }
  }
  return false;
}

/** SPEC §27.4：方向映射到精灵表行序（row0下 / row1上 / row2左 / row3右） */
export function museWalkRowForFacing(facing: FacingDir): 0 | 1 | 2 | 3 {
  switch (facing) {
    case "down":
      return 0;
    case "up":
      return 1;
    case "left":
      return 2;
    case "right":
      return 3;
  }
}

/** SPEC §27.4：坐姿 row4 对应朝向列序（col0下 / col1上 / col2左 / col3右） */
export function museSitColForFacing(facing: FacingDir): 0 | 1 | 2 | 3 {
  switch (facing) {
    case "down":
      return 0;
    case "up":
      return 1;
    case "left":
      return 2;
    case "right":
      return 3;
  }
}

/** SPEC §27.4：位移绑定的主角 4 帧步幅推进（140ms/帧、560ms/循环；静止锁 col1 交汇帧） */
export function advanceMuseWalkStride(
  prevPhase: number,
  distPx: number,
  speedPxPerSec: number,
  nominalSpeedPxPerSec: number,
): { stridePhase: number; frameIndex: number; moving: boolean } {
  if (distPx > 0.01 && speedPxPerSec > 0.5) {
    const stepPx = Math.max(4, nominalSpeedPxPerSec * (MUSE_WALK_FRAME_MS / 1000));
    const raw = (prevPhase + distPx / stepPx) % 4;
    let stridePhase = raw < 0 ? raw + 4 : raw;
    if (stridePhase >= 4 - 1e-7) stridePhase = 0;
    return {
      stridePhase,
      frameIndex: Math.floor(stridePhase + 1e-7) % 4,
      moving: true,
    };
  }
  return { stridePhase: MUSE_IDLE_COL, frameIndex: MUSE_IDLE_COL, moving: false };
}

function legacyMuseMoveFrameId(facing: FacingDir, frameIndex: number): string {
  const map: Record<FacingDir, string> = { down: "d", up: "u", left: "l", right: "r" };
  const fi = ((frameIndex % 4) + 4) % 4;
  const id = `muse_walk_${map[facing]}${fi}`;
  if (officeAtlas.getFrame("managers", id)) return id;
  return `muse_idle_${facing}`;
}

export class OfficeGameController {
  readonly player: GamePlayerState;
  private active = false;
  private officeGridBase: NavGrid | null = null;
  private cityGrid: NavGrid | null = null;
  private navWorking: NavGrid | null = null;
  private navIntent: NavGrid | null = null;
  private navDirty = true;
  private readonly doors: ManagerDoorRuntime[];
  private fade = 0;
  private fadeDir: 0 | 1 | -1 = 0;
  private pendingScene: GameScene | null = null;
  private cityImage: HTMLImageElement | null = null;
  private cityReady = false;
  private readonly street = new StreetRuntime();
  private streetImage: HTMLImageElement | null = null;
  private streetReady = false;
  private fadeMs = FADE_MS;
  private pendingStreetFrom: "south" | "north" = "south";
  private museSpriteImg: HTMLImageElement | null = null;
  private museSpriteReady = false;
  private museSpriteFailed = false;
  private proxKey: string | null = null;
  private proxMgrIdx: number | null = null;
  private proxSince = 0;
  private proxCardOpen = false;
  private nextEventAt = 0;
  private event: ActiveGameEvent | null = null;
  private petals: Array<{ x: number; y: number; vy: number; phase: number }> = [];
  private callbacks: GameProximityCallbacks | null = null;
  private agents: OfficeAgentInput[] = [];
  private layoutItems: readonly PlacedFurniture[] = [];
  private hoveredDoorId: string | null = null;

  constructor() {
    this.player = {
      x: MUSE_SEAT_POS.x,
      y: MUSE_SEAT_POS.y,
      facing: "down",
      path: [],
      speed: 0,
      stridePhase: MUSE_IDLE_COL,
      frameIndex: MUSE_IDLE_COL,
      pendingFacing: null,
      pendingFacingAt: 0,
      isSeated: true,
      standMode: "idle",
      standT: 0,
      standFromX: MUSE_SEAT_POS.x,
      standFromY: MUSE_SEAT_POS.y,
      standToX: MUSE_STAND_POS.x,
      standToY: MUSE_STAND_POS.y,
      pendingSitAtDesk: false,
      scene: "office",
      goalMarker: null,
      markerPhase: 0,
      waitingDoorId: null,
    };
    this.doors = MANAGER_DOOR_SPECS.map((spec) => ({
      spec,
      state: "closed",
      stateChangedAt: 0,
      frame: 0,
      navCost: Infinity,
      emptySince: 0,
      manualCloseLockUntil: 0,
    }));
    void this.loadCityImage();
    void this.loadStreetImage();
    this.preloadMuseSprite(museSpriteUrl);
  }

  private async loadCityImage(): Promise<void> {
    if (typeof Image === "undefined") return;
    const img = new Image();
    img.decoding = "async";
    img.src = cityExteriorUrl;
    try {
      await img.decode();
      this.cityImage = img;
      this.cityReady = true;
    } catch {
      this.cityImage = img;
      this.cityReady = false;
    }
  }

  /** SPEC §28.1：预加载街道整图；加载失败不白屏不弹窗，办公室出口自动回退旧外景 */
  private async loadStreetImage(): Promise<void> {
    if (typeof Image === "undefined") return;
    const img = new Image();
    img.decoding = "async";
    img.src = cityStreetUrl;
    try {
      await img.decode();
      this.streetImage = img;
      this.streetReady = true;
    } catch {
      this.streetImage = null;
      this.streetReady = false;
    }
  }

  get isStreetReady(): boolean {
    return this.streetReady && Boolean(this.streetImage);
  }

  /** 当前是否处于室外地图（旧外景或街道）——此时办公室角色/管理者/门均不参与交互 */
  get isOutdoors(): boolean {
    return this.player.scene !== "office";
  }

  get streetRuntime(): StreetRuntime {
    return this.street;
  }

  setStreetCallbacks(cb: StreetCallbacks): void {
    this.street.callbacks = cb;
  }

  /** SPEC §28.5：玩家按 E 触发店铺事件（仅主角；寻路中不打断，200ms 内排队一次） */
  pressInteract(now = performance.now()): void {
    if (!this.active || this.player.scene !== "street" || this.fadeDir !== 0) return;
    const shop = this.street.pressInteract(now, this.streetView());
    if (shop) this.player.facing = shop.facing;
  }

  /** 悬停/点击命中店铺立面（地图像素 = 视口坐标 + 相机偏移） */
  isStreetShopAt(sx: number, sy: number): boolean {
    if (this.player.scene !== "street") return false;
    return pickShopAtMapPoint(sx + this.street.camX, sy + this.street.camY) !== null;
  }

  private streetView(): StreetPlayerView {
    const p = this.player;
    return { x: p.x, y: p.y, facing: p.facing, hasPath: p.path.length > 0 };
  }

  /** 预加载主角精灵 PNG；加载失败静默回退旧精灵，不白屏不报错弹窗 */
  preloadMuseSprite(url: string): void {
    this.museSpriteReady = false;
    this.museSpriteFailed = false;
    if (typeof Image === "undefined") {
      this.museSpriteFailed = true;
      return;
    }
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        this.museSpriteImg = img;
        this.museSpriteReady = true;
        this.museSpriteFailed = false;
      } else {
        this.museSpriteReady = false;
        this.museSpriteFailed = true;
      }
    };
    img.onerror = () => {
      this.museSpriteImg = null;
      this.museSpriteReady = false;
      this.museSpriteFailed = true;
    };
    img.src = url;
  }

  get isMuseSpriteReady(): boolean {
    return this.museSpriteReady && !this.museSpriteFailed && Boolean(this.museSpriteImg);
  }

  get isActive(): boolean {
    return this.active;
  }

  get fadeAlpha(): number {
    return this.fade;
  }

  get currentEvent(): ActiveGameEvent | null {
    return this.event;
  }

  getDoorStates(): readonly ManagerDoorRuntime[] {
    return this.doors;
  }

  getDoorById(id: string): ManagerDoorRuntime | undefined {
    return this.doors.find((d) => d.spec.id === id);
  }

  setHoveredDoor(id: string | null): void {
    this.hoveredDoorId = id;
  }

  bindCallbacks(cb: GameProximityCallbacks): void {
    this.callbacks = cb;
  }

  setAgents(agents: OfficeAgentInput[]): void {
    this.agents = agents;
  }

  setOfficeNavGrid(grid: NavGrid): void {
    this.officeGridBase = grid;
    this.navDirty = true;
  }

  setLayoutItems(items: readonly PlacedFurniture[]): void {
    this.layoutItems = items;
    this.navDirty = true;
  }

  activate(): void {
    this.active = true;
    const p = this.player;
    p.x = MUSE_SEAT_POS.x;
    p.y = MUSE_SEAT_POS.y;
    p.facing = "down";
    p.path = [];
    p.speed = 0;
    p.stridePhase = MUSE_IDLE_COL;
    p.frameIndex = MUSE_IDLE_COL;
    p.pendingFacing = null;
    p.pendingFacingAt = 0;
    p.isSeated = true;
    p.standMode = "idle";
    p.standT = 0;
    p.pendingSitAtDesk = false;
    p.scene = "office";
    p.goalMarker = null;
    p.waitingDoorId = null;
    this.fade = 0;
    this.fadeDir = 0;
    this.pendingScene = null;
    this.proxKey = null;
    this.proxMgrIdx = null;
    this.proxCardOpen = false;
    this.nextEventAt = performance.now() + rand(EVENT_COOLDOWN_MIN, EVENT_COOLDOWN_MAX);
    if (!this.cityGrid) this.cityGrid = buildCityNavGrid();
    // 进入游戏模式时四门默认复位为关闭态（cost = Infinity）
    for (const door of this.doors) {
      door.state = "closed";
      door.stateChangedAt = 0;
      door.frame = 0;
      door.navCost = Infinity;
      door.emptySince = 0;
      door.manualCloseLockUntil = 0;
    }
    this.navDirty = true;
    this.ensureOfficeNavGrids();
  }

  deactivate(): void {
    this.active = false;
    this.callbacks?.closeCard();
    this.proxCardOpen = false;
    this.event = null;
    this.hoveredDoorId = null;
  }

  /** 构建或复用实时寻路网格（按需重建，平时仅增量修补变化门格） */
  private ensureOfficeNavGrids(): NavGrid | null {
    if (!this.officeGridBase) return null;
    if (!this.navWorking || !this.navIntent || this.navDirty) {
      this.navWorking = cloneGrid(this.officeGridBase);
      applyGamePlayerNavOverrides(this.navWorking, this.layoutItems);
      this.navIntent = cloneGrid(this.navWorking);
      for (const door of this.doors) {
        applyDoorToNavGrid(this.navWorking, door);
        // intent 网格用于判断是否需要经由关闭的门绕行（只允许合法门洞，墙体/家具仍严格阻挡）
        const { navCol0, navCol1, navRow0, navRow1 } = door.spec;
        for (let gy = navRow0; gy <= navRow1; gy++) {
          for (let gx = navCol0; gx <= navCol1; gx++) {
            const idx = gy * NAV_W + gx;
            this.navIntent.blocked[idx] = 0;
            this.navIntent.cost[idx] = 12;
          }
        }
      }
      this.navDirty = false;
    }
    return this.navWorking;
  }

  private getActiveLiveNavGrid(): NavGrid | null {
    if (this.player.scene === "city") {
      if (!this.cityGrid) this.cityGrid = buildCityNavGrid();
      return this.cityGrid;
    }
    if (this.player.scene === "street") return null; // 街道使用独立 32×32 白名单网格（city-street.ts）
    return this.ensureOfficeNavGrids();
  }

  /** 命中检测：玩家点击/悬停门格整格热区 */
  pickDoorAt(sx: number, sy: number): ManagerDoorRuntime | null {
    if (this.active && this.player.scene !== "office") return null;
    for (const door of this.doors) {
      const r = door.spec.hitRect;
      if (sx >= r.x && sx <= r.x + r.w && sy >= r.y && sy <= r.y + r.h) {
        return door;
      }
    }
    return null;
  }

  /** 手动点击开关门（防夹人 + 手动关门 2s 冷却） */
  toggleDoorManual(
    doorId: string,
    now = performance.now(),
    extraActors: readonly ActorFootprint[] = [],
  ): boolean {
    const door = this.getDoorById(doorId);
    if (!door) return false;
    if (door.state === "closed" || door.state === "closing") {
      return this.requestOpenDoor(door, now, true);
    }
    const actors = this.collectAllActors(extraActors);
    return this.requestCloseDoor(door, now, true, actors);
  }

  private collectAllActors(extraActors: readonly ActorFootprint[] = []): ActorFootprint[] {
    const list: ActorFootprint[] = [];
    if (this.active && this.player.scene === "office") {
      list.push({ x: this.player.x, y: this.player.y });
    }
    for (let i = 0; i < extraActors.length; i++) {
      list.push(extraActors[i]);
    }
    return list;
  }

  private isDoorOccupied(door: ManagerDoorRuntime, actors: readonly ActorFootprint[]): boolean {
    for (let i = 0; i < actors.length; i++) {
      if (isPointInDoorCell(door.spec, actors[i].x, actors[i].y)) return true;
    }
    return false;
  }

  private isDoorOrAdjacentOccupied(door: ManagerDoorRuntime, actors: readonly ActorFootprint[]): boolean {
    for (let i = 0; i < actors.length; i++) {
      if (isPointInDoorOrAdjacent4(door.spec, actors[i].x, actors[i].y)) return true;
    }
    return false;
  }

  /** 触发门进入 opening（支持从 closing 中途无缝反向） */
  requestOpenDoor(door: ManagerDoorRuntime, now: number, forcedByPath: boolean): boolean {
    if (door.state === "open") {
      door.emptySince = 0;
      return true;
    }
    if (door.state === "opening") {
      door.emptySince = 0;
      if (forcedByPath) door.manualCloseLockUntil = 0;
      return true;
    }
    if (!forcedByPath && now < door.manualCloseLockUntil) {
      return false;
    }

    const prevCost = door.navCost;
    if (door.state === "closing") {
      const closeElapsed = clamp(now - door.stateChangedAt, 0, DOOR_ANIM_DURATION_MS);
      const equivOpenElapsed = DOOR_ANIM_DURATION_MS - closeElapsed;
      door.state = "opening";
      door.stateChangedAt = now - equivOpenElapsed;
      door.frame = equivOpenElapsed < DOOR_FRAME_STEP_MS ? 0 : equivOpenElapsed < DOOR_FRAME_STEP_MS * 2 ? 1 : 2;
      door.navCost = equivOpenElapsed >= DOOR_PASSABLE_AFTER_MS ? 1 : Infinity;
    } else {
      door.state = "opening";
      door.stateChangedAt = now;
      door.frame = 0;
      door.navCost = Infinity;
    }
    door.emptySince = 0;
    if (forcedByPath) door.manualCloseLockUntil = 0;

    if (door.navCost !== prevCost) {
      this.onDoorNavCostChanged(door, now);
    }
    return true;
  }

  /** 触发门进入 closing（门格上有小人时禁止关门防夹人；closing 开始瞬间 cost=Infinity） */
  requestCloseDoor(
    door: ManagerDoorRuntime,
    now: number,
    isManual: boolean,
    actors: readonly ActorFootprint[],
  ): boolean {
    if (this.isDoorOccupied(door, actors)) {
      door.emptySince = 0;
      return false;
    }
    if (door.state === "closed" || door.state === "closing") {
      if (isManual) door.manualCloseLockUntil = now + DOOR_MANUAL_LOCK_MS;
      return false;
    }

    const prevCost = door.navCost;
    if (door.state === "opening") {
      const openElapsed = clamp(now - door.stateChangedAt, 0, DOOR_ANIM_DURATION_MS);
      const equivCloseElapsed = DOOR_ANIM_DURATION_MS - openElapsed;
      door.state = "closing";
      door.stateChangedAt = now - equivCloseElapsed;
      door.frame = equivCloseElapsed < DOOR_FRAME_STEP_MS ? 2 : equivCloseElapsed < DOOR_FRAME_STEP_MS * 2 ? 1 : 0;
    } else {
      door.state = "closing";
      door.stateChangedAt = now;
      door.frame = 2;
    }
    door.navCost = Infinity;
    door.emptySince = 0;
    if (isManual) {
      door.manualCloseLockUntil = now + DOOR_MANUAL_LOCK_MS;
    }

    if (door.navCost !== prevCost) {
      this.onDoorNavCostChanged(door, now);
    }
    return true;
  }

  /** 增量更新受影响的门格寻路网格，并对受影响的在途主角重新规划路径 */
  private onDoorNavCostChanged(door: ManagerDoorRuntime, now: number): void {
    const grid = this.ensureOfficeNavGrids();
    if (grid) {
      applyDoorToNavGrid(grid, door);
    }
    if (!this.active || this.player.scene !== "office") return;

    const p = this.player;
    if (p.waitingDoorId === door.spec.id && Number.isFinite(door.navCost)) {
      p.waitingDoorId = null;
    }

    if (!p.goalMarker || p.isSeated || p.standMode !== "idle" || p.path.length === 0) return;

    // 检查当前剩余路径是否受该门变化影响
    let touchesDoor = false;
    let prevX = p.x;
    let prevY = p.y;
    for (let i = 0; i < p.path.length; i++) {
      const [nx, ny] = p.path[i];
      if (segmentTouchesDoorCell(door.spec, prevX, prevY, nx, ny)) {
        touchesDoor = true;
        break;
      }
      prevX = nx;
      prevY = ny;
    }
    if (!touchesDoor) return;

    // 重新规划路径：优先实时网格（避开刚关闭的门）；若被完全隔在另一侧则走门感知意图路径以便到门前再次自动开门
    const replanned = this.planOfficePath(p.x, p.y, p.goalMarker.x, p.goalMarker.y, now);
    if (replanned) {
      p.path = replanned;
    } else {
      p.path = [];
      p.goalMarker = null;
      p.speed = 0;
      p.frameIndex = MUSE_IDLE_COL;
    }
  }

  /**
   * 办公室路径规划：
   * 1. 先按实时门状态（closed/closing 为 Infinity 阻挡）寻路；
   * 2. 若目标被关闭的门隔在另一侧，则启用门洞意图路径，行至距门 1 格时自动触发 opening 并在 120ms 放行后无停顿通过。
   */
  private planOfficePath(
    startX: number,
    startY: number,
    goalX: number,
    goalY: number,
    now: number,
  ): Array<[number, number]> | null {
    const live = this.ensureOfficeNavGrids();
    if (!live) return null;

    const direct = findNavPath(live, startX, startY, goalX, goalY);
    if (direct) return direct;

    if (!this.navIntent) return null;
    // 更新 intent 网格中手动关闭冷却中的门代价偏高（优先选未锁定的门，无他路时仍可穿过并自动开门）
    for (const door of this.doors) {
      const { navCol0, navCol1, navRow0, navRow1 } = door.spec;
      const cellCost = Number.isFinite(door.navCost)
        ? 1
        : now < door.manualCloseLockUntil
          ? 24
          : 12;
      for (let gy = navRow0; gy <= navRow1; gy++) {
        for (let gx = navCol0; gx <= navCol1; gx++) {
          const idx = gy * NAV_W + gx;
          this.navIntent.blocked[idx] = 0;
          this.navIntent.cost[idx] = cellCost;
        }
      }
    }
    return findNavPath(this.navIntent, startX, startY, goalX, goalY);
  }

  private setInitialFacingToward(tx: number, ty: number): void {
    const dx = tx - this.player.x;
    const dy = ty - this.player.y;
    if (Math.hypot(dx, dy) < 0.5) return;
    this.player.facing =
      Math.abs(dx) > Math.abs(dy) ? (dx >= 0 ? "right" : "left") : dy >= 0 ? "down" : "up";
    this.player.pendingFacing = null;
  }

  handleSceneClick(
    sx: number,
    sy: number,
    reducedMotion: boolean,
    extraActors: readonly ActorFootprint[] = [],
  ): void {
    if (!this.active || this.fadeDir !== 0) return;

    const now = performance.now();

    // 1. 办公室场景优先检测是否点击在四扇门格整格热区 -> 手动开关门
    if (this.player.scene === "office") {
      const hitDoor = this.pickDoorAt(sx, sy);
      if (hitDoor) {
        this.toggleDoorManual(hitDoor.spec.id, now, extraActors);
        return;
      }
    }

    if (this.player.standMode !== "idle") return;

    if (this.player.scene === "street") {
      this.handleStreetClick(sx, sy, now);
      return;
    }

    const liveGrid = this.getActiveLiveNavGrid();
    if (!liveGrid) return;

    // 2. 在站立状态点击 Muse 自己工位椅区域 -> 走回椅位并平滑坐下（<=180ms）
    if (
      this.player.scene === "office" &&
      !this.player.isSeated &&
      Math.abs(sx - MUSE_SEAT_POS.x) <= 28 &&
      Math.abs(sy - (MUSE_SEAT_POS.y - 6)) <= 24
    ) {
      const distToStand = Math.hypot(this.player.x - MUSE_STAND_POS.x, this.player.y - MUSE_STAND_POS.y);
      if (distToStand <= 10) {
        this.beginSitDown(reducedMotion);
        return;
      }
      const pathBack = this.planOfficePath(
        this.player.x,
        this.player.y,
        MUSE_STAND_POS.x,
        MUSE_STAND_POS.y,
        now,
      );
      if (pathBack) {
        this.player.path = pathBack;
        this.player.goalMarker = { x: MUSE_STAND_POS.x, y: MUSE_STAND_POS.y };
        this.player.pendingSitAtDesk = true;
        this.player.markerPhase = 0;
        this.setInitialFacingToward(pathBack[0][0], pathBack[0][1]);
      }
      return;
    }

    const searchGrid = this.player.scene === "office" && this.navIntent ? this.navIntent : liveGrid;
    const gx = clamp(Math.floor(sx / NAV_CELL), 0, NAV_W - 1);
    const gy = clamp(Math.floor(sy / NAV_CELL), 0, NAV_H - 1);
    const goal = nearestWalkableGoal(searchGrid, gx, gy);
    if (!goal) return;
    const goalX = goal[0] * NAV_CELL + NAV_CELL / 2;
    const goalY = goal[1] * NAV_CELL + NAV_CELL / 2;

    // 3. 若当前坐在 Muse 办公椅上：先校验目标可达，再执行 <=180ms 平滑起身并自然绕桌走出
    if (this.player.isSeated) {
      const testPath =
        this.player.scene === "office"
          ? this.planOfficePath(MUSE_STAND_POS.x, MUSE_STAND_POS.y, goalX, goalY, now)
          : findNavPath(liveGrid, MUSE_STAND_POS.x, MUSE_STAND_POS.y, goalX, goalY);
      if (!testPath) return;

      this.player.isSeated = false;
      this.player.standMode = "standup";
      this.player.standT = reducedMotion ? MUSE_SIT_TRANS_MS / 1000 : 0;
      this.player.standFromX = MUSE_SEAT_POS.x;
      this.player.standFromY = MUSE_SEAT_POS.y;
      this.player.standToX = MUSE_STAND_POS.x;
      this.player.standToY = MUSE_STAND_POS.y;
      this.player.pendingSitAtDesk = false;
      this.player.path = [];
      this.player.facing = "down";
      this.player.goalMarker = { x: goalX, y: goalY };
      this.player.markerPhase = 0;
      return;
    }

    const path =
      this.player.scene === "office"
        ? this.planOfficePath(this.player.x, this.player.y, goalX, goalY, now)
        : findNavPath(liveGrid, this.player.x, this.player.y, goalX, goalY);
    if (!path) return;
    this.player.pendingSitAtDesk = false;
    this.player.waitingDoorId = null;
    this.player.path = path;
    this.player.goalMarker = { x: goalX, y: goalY };
    this.player.markerPhase = 0;
    if (path.length > 0) {
      this.setInitialFacingToward(path[0][0], path[0][1]);
    }
  }

  /** SPEC §28.2/§28.5：街道点击——店铺立面/门格 = 走到门前并触发；其余 = 4 向 A* 走到最近可达格 */
  private handleStreetClick(sx: number, sy: number, now: number): void {
    const p = this.player;
    const mx = sx + this.street.camX;
    const my = sy + this.street.camY;
    this.street.pendingShopId = null;

    const shop = pickShopAtMapPoint(mx, my);
    if (shop) {
      const fired = this.street.clickShop(shop, now, this.streetView());
      if (fired) {
        p.facing = fired.facing;
        p.path = [];
        p.goalMarker = null;
        return;
      }
      // 不在触发范围：走到门格（门格被道具阻挡时自动改选最近可达格）
      const door = streetCellCenter(shop.doorTile.col, shop.doorTile.row);
      if (this.planStreetWalk(door.x, door.y)) this.street.pendingShopId = shop.id;
      return;
    }
    this.planStreetWalk(mx, my);
  }

  private planStreetWalk(goalX: number, goalY: number): boolean {
    const p = this.player;
    const active = p.path.length > 0 ? p.path[0] : null;
    const plan = this.street.planPath(p.x, p.y, active, goalX, goalY);
    if (!plan) return false;
    p.waitingDoorId = null;
    p.pendingSitAtDesk = false;
    p.path = plan.path;
    p.goalMarker = { x: plan.goal.x, y: plan.goal.y };
    p.markerPhase = 0;
    if (plan.path.length > 0) this.setInitialFacingToward(plan.path[0][0], plan.path[0][1]);
    return true;
  }

  private beginSitDown(reducedMotion: boolean): void {
    const p = this.player;
    p.path = [];
    p.goalMarker = null;
    p.pendingSitAtDesk = false;
    p.speed = 0;
    p.stridePhase = MUSE_IDLE_COL;
    p.frameIndex = MUSE_IDLE_COL;
    p.facing = "down";
    p.standMode = "sitdown";
    p.standT = reducedMotion ? MUSE_SIT_TRANS_MS / 1000 : 0;
    p.standFromX = p.x;
    p.standFromY = p.y;
    p.standToX = MUSE_SEAT_POS.x;
    p.standToY = MUSE_SEAT_POS.y;
  }

  private updateFacing(dx: number, dy: number, dist: number, now: number): void {
    const p = this.player;
    if (dist < 0.001 || p.speed < 0.5) return;
    const candidate: FacingDir =
      Math.abs(dx) > Math.abs(dy) ? (dx >= 0 ? "right" : "left") : dy >= 0 ? "down" : "up";
    if (candidate === p.facing) {
      p.pendingFacing = null;
      return;
    }
    const dom = (Math.abs(Math.abs(dx) - Math.abs(dy)) / dist) * p.speed;
    if (dom <= 0.15 * p.speed) {
      p.pendingFacing = null;
      return;
    }
    if (p.pendingFacing !== candidate) {
      p.pendingFacing = candidate;
      p.pendingFacingAt = now;
      return;
    }
    if (now - p.pendingFacingAt >= MUSE_FACING_DEBOUNCE_MS) {
      p.facing = candidate;
      p.pendingFacing = null;
    }
  }

  /** 独立门状态机步进（观察模式手动开关门与游戏模式自动/手动开关门共用） */
  tickDoorsOnly(now: number, extraActors: readonly ActorFootprint[] = []): void {
    this.tickDoors(now, extraActors);
  }

  tick(
    now: number,
    dt: number,
    reducedMotion: boolean,
    extraActors: readonly ActorFootprint[] = [],
  ): void {
    if (!this.active) {
      this.tickDoors(now, extraActors);
      return;
    }

    this.tickFade(now, dt);
    this.tickStandTransition(now, dt, reducedMotion);
    this.tickDoors(now, extraActors);
    this.tickWalk(now, dt, reducedMotion);
    this.tickStreet(now, dt, reducedMotion);
    this.tickSceneTriggers();
    this.tickProximity(now);
    this.tickRandomEvents(now);
    this.tickPetals(dt, reducedMotion);
  }

  private tickFade(_now: number, dt: number): void {
    if (this.fadeDir === 0) return;
    const step = dt / (this.fadeMs / 1000);
    this.fade += step * this.fadeDir;
    if (this.fade >= 1 && this.fadeDir > 0) {
      this.fade = 1;
      if (this.pendingScene) {
        this.player.scene = this.pendingScene;
        this.pendingScene = null;
        if (this.player.scene === "street") {
          const from = this.pendingStreetFrom;
          const spawn = from === "south" ? STREET_SPAWN_FROM_SOUTH : STREET_SPAWN_FROM_NORTH;
          const c = streetCellCenter(spawn.col, spawn.row);
          this.player.x = c.x;
          this.player.y = c.y;
          this.player.facing = spawn.facing;
          this.street.enter(performance.now(), from, SCENE_W, SCENE_H);
        } else if (this.player.scene === "city") {
          this.player.x = CITY_SPAWN.x;
          this.player.y = CITY_SPAWN.y;
          this.player.facing = "down";
        } else {
          this.player.x = OFFICE_EXIT_RECT.x + OFFICE_EXIT_RECT.w / 2;
          this.player.y = OFFICE_EXIT_RECT.y - 12;
          this.player.facing = "up";
        }
        this.player.path = [];
        this.player.isSeated = false;
        this.player.standMode = "idle";
        this.player.pendingSitAtDesk = false;
        this.player.goalMarker = null;
        this.player.frameIndex = MUSE_IDLE_COL;
        this.player.stridePhase = MUSE_IDLE_COL;
        this.player.waitingDoorId = null;
        this.callbacks?.closeCard();
        this.proxCardOpen = false;
      }
      this.fadeDir = -1;
    } else if (this.fade <= 0 && this.fadeDir < 0) {
      this.fade = 0;
      this.fadeDir = 0;
    }
  }

  private beginSceneSwitch(next: GameScene, fadeMs = FADE_MS): void {
    if (this.fadeDir !== 0) return;
    this.fadeMs = fadeMs;
    this.pendingScene = next;
    this.fadeDir = 1;
    this.player.path = [];
    this.player.speed = 0;
    this.player.frameIndex = MUSE_IDLE_COL;
  }

  private tickSceneTriggers(): void {
    if (this.fadeDir !== 0) return;
    const p = this.player;
    if (p.scene === "office") {
      const ex = OFFICE_EXIT_RECT;
      const cx = ex.x + ex.w / 2;
      const cy = ex.y + ex.h / 2;
      if (
        Math.abs(p.x - cx) < ex.w / 2 + 6 &&
        Math.abs(p.y - cy) < ex.h / 2 + 8 &&
        !p.path.length &&
        p.standMode === "idle" &&
        !p.isSeated
      ) {
        // SPEC §28.1 异常回退：街道图未就绪/加载失败时回退旧外景，不白屏不弹窗
        if (OFFICE_EXIT_TARGET === "street" && this.isStreetReady) {
          this.pendingStreetFrom = "south";
          this.beginSceneSwitch("street", STREET_FADE_MS);
        } else {
          this.beginSceneSwitch("city");
        }
      }
    } else if (p.scene === "city") {
      const r = CITY_RETURN_RECT;
      const cx = r.x + r.w / 2;
      const cy = r.y + r.h / 2;
      if (Math.abs(p.x - cx) < r.w / 2 && Math.abs(p.y - cy) < r.h / 2 && !p.path.length) {
        this.beginSceneSwitch("office");
      }
    }
  }

  /** SPEC §28：街道每帧逻辑（相机 / 出口 / 店铺提示与触发 / 广场 ambient），全部随既有 30 FPS 主循环 */
  private tickStreet(now: number, dt: number, reducedMotion: boolean): void {
    const p = this.player;
    if (p.scene !== "street") return;
    const rt = this.street;
    rt.updateCamera(p.x, p.y, SCENE_W, SCENE_H, dt);
    const interactive = this.fadeDir === 0;
    const view = this.streetView();

    if (interactive) {
      const exit = rt.checkExit(now, view);
      if (exit === "north") {
        // 下一地图未建：暖木 Toast + 退回 row 1，不卡死、不穿图；出口冷却 1000ms
        rt.exitCooldownUntil.north = now + STREET_EXIT_COOLDOWN_MS;
        const col = Math.min(18, Math.max(13, streetCellOf(p.x, p.y).col));
        const back = streetCellCenter(col, 1);
        p.x = back.x;
        p.y = back.y;
        p.facing = "down";
        p.path = [];
        p.goalMarker = null;
        p.speed = 0;
        p.stridePhase = MUSE_IDLE_COL;
        p.frameIndex = MUSE_IDLE_COL;
        rt.pendingShopId = null;
        rt.snapCamera(p.x, p.y, SCENE_W, SCENE_H);
        rt.callbacks.toast?.(STREET_NORTH_UNBUILT_TOAST, STREET_TOAST_MS);
        return;
      }
      if (exit === "south") {
        rt.exitCooldownUntil.south = now + STREET_EXIT_COOLDOWN_MS;
        this.beginSceneSwitch("office", STREET_FADE_MS);
        return;
      }
    }

    const fired = rt.tick(now, dt, view, reducedMotion, interactive);
    if (fired) p.facing = fired.facing;
  }

  /** 查找主角前方 lookaheadPx 距离内路径将经过的门（用于距门 1 格提前自动开门） */
  private findUpcomingDoorOnPlayerPath(lookaheadPx: number): ManagerDoorRuntime | null {
    const p = this.player;
    if (!this.active || p.scene !== "office" || p.path.length === 0) return null;

    let rem = lookaheadPx;
    let cx = p.x;
    let cy = p.y;
    for (let i = 0; i < p.path.length && rem > 0; i++) {
      const [nx, ny] = p.path[i];
      const segLen = Math.hypot(nx - cx, ny - cy);
      const ratio = segLen > 0.001 ? Math.min(1, rem / segLen) : 1;
      const ex = cx + (nx - cx) * ratio;
      const ey = cy + (ny - cy) * ratio;
      for (const door of this.doors) {
        if (segmentTouchesDoorCell(door.spec, cx, cy, ex, ey)) {
          return door;
        }
      }
      rem -= segLen;
      cx = nx;
      cy = ny;
    }
    return null;
  }

  private tickDoors(now: number, extraActors: readonly ActorFootprint[] = []): void {
    if (this.active && this.player.scene !== "office") return;

    const actors = this.collectAllActors(extraActors);

    // 1. 自动开门：小人路径下一格为门格时，在距门 1 格（~20–28px）即触发 opening
    const upcomingDoor = this.findUpcomingDoorOnPlayerPath(DOOR_AUTO_TRIGGER_LOOKAHEAD_PX);
    if (upcomingDoor) {
      this.requestOpenDoor(upcomingDoor, now, true);
    }

    // 2. 步进四态门状态机并增量同步寻路网格
    for (const door of this.doors) {
      const prevCost = door.navCost;
      const elapsed = Math.max(0, now - door.stateChangedAt);

      if (door.state === "opening") {
        if (elapsed >= DOOR_ANIM_DURATION_MS) {
          door.state = "open";
          door.stateChangedAt = now;
          door.frame = 2;
          door.navCost = 1;
          door.emptySince = 0;
        } else {
          door.frame =
            elapsed < DOOR_FRAME_STEP_MS ? 0 : elapsed < DOOR_FRAME_STEP_MS * 2 ? 1 : 2;
          door.navCost = elapsed >= DOOR_PASSABLE_AFTER_MS ? 1 : Infinity;
        }
      } else if (door.state === "open") {
        door.frame = 2;
        door.navCost = 1;
        const occupied =
          this.isDoorOrAdjacentOccupied(door, actors) || upcomingDoor?.spec.id === door.spec.id;
        if (occupied) {
          door.emptySince = 0;
        } else if (door.emptySince === 0) {
          door.emptySince = now;
        } else if (now - door.emptySince >= DOOR_AUTO_CLOSE_IDLE_MS) {
          // 防夹人双保险：仅当门格上绝对无小人时才进入 closing
          if (!this.isDoorOccupied(door, actors)) {
            door.state = "closing";
            door.stateChangedAt = now;
            door.frame = 2;
            door.navCost = Infinity;
            door.emptySince = 0;
          }
        }
      } else if (door.state === "closing") {
        door.navCost = Infinity;
        if (elapsed >= DOOR_ANIM_DURATION_MS) {
          door.state = "closed";
          door.stateChangedAt = now;
          door.frame = 0;
        } else {
          door.frame =
            elapsed < DOOR_FRAME_STEP_MS ? 2 : elapsed < DOOR_FRAME_STEP_MS * 2 ? 1 : 0;
        }
      } else {
        door.frame = 0;
        door.navCost = Infinity;
      }

      if (door.navCost !== prevCost) {
        this.onDoorNavCostChanged(door, now);
      }
    }
  }

  private tickStandTransition(now: number, dt: number, reducedMotion: boolean): void {
    const p = this.player;
    if (p.standMode === "idle") return;

    const durSec = MUSE_SIT_TRANS_MS / 1000;
    p.standT += reducedMotion ? durSec : dt;
    const u = smoothstep(p.standT / durSec);
    p.x = p.standFromX + (p.standToX - p.standFromX) * u;
    p.y = p.standFromY + (p.standToY - p.standFromY) * u;

    if (p.standT >= durSec) {
      p.x = p.standToX;
      p.y = p.standToY;
      if (p.standMode === "standup") {
        p.standMode = "idle";
        p.isSeated = false;
        p.frameIndex = MUSE_IDLE_COL;
        p.stridePhase = MUSE_IDLE_COL;
        if (p.goalMarker) {
          const path =
            p.scene === "office"
              ? this.planOfficePath(p.x, p.y, p.goalMarker.x, p.goalMarker.y, now)
              : findNavPath(this.getActiveLiveNavGrid()!, p.x, p.y, p.goalMarker.x, p.goalMarker.y);
          if (path) {
            p.path = path;
            if (path.length > 0) this.setInitialFacingToward(path[0][0], path[0][1]);
          } else {
            p.goalMarker = null;
          }
        }
      } else if (p.standMode === "sitdown") {
        p.standMode = "idle";
        p.isSeated = true;
        p.facing = "down";
        p.speed = 0;
        p.frameIndex = MUSE_IDLE_COL;
        p.stridePhase = MUSE_IDLE_COL;
      }
    }
  }

  private tickWalk(now: number, dt: number, reducedMotion: boolean): void {
    const p = this.player;
    if (p.isSeated || p.standMode !== "idle" || !p.path.length) {
      p.speed = 0;
      if (!p.path.length && !p.isSeated) {
        p.stridePhase = MUSE_IDLE_COL;
        p.frameIndex = MUSE_IDLE_COL;
      }
      return;
    }

    const maxSpeed = p.scene !== "office" ? CITY_WALK_SPEED_PX : WALK_SPEED_PX;
    const [tx, ty] = p.path[0];
    const dx = tx - p.x;
    const dy = ty - p.y;
    const dist = Math.hypot(dx, dy);

    if (dist < 2) {
      p.x = tx;
      p.y = ty;
      p.path.shift();
      if (!p.path.length) {
        p.goalMarker = null;
        p.speed = 0;
        p.stridePhase = MUSE_IDLE_COL;
        p.frameIndex = MUSE_IDLE_COL;
        p.waitingDoorId = null;
        if (p.pendingSitAtDesk) {
          this.beginSitDown(reducedMotion);
        }
      }
      return;
    }

    const targetSpeed = p.path.length === 1 && dist < 16 ? maxSpeed * 0.65 : maxSpeed;
    p.speed += (targetSpeed - p.speed) * Math.min(1, dt * 10);
    const step = Math.min(dist, p.speed * dt);
    const nextX = p.x + (dx / dist) * step;
    const nextY = p.y + (dy / dist) * step;

    // 严禁小人穿过关闭/未放行的门：若下一步进入仍为 Infinity 的门格，停在门沿触发开门（<=120ms 放行）
    if (p.scene === "office") {
      for (const door of this.doors) {
        if (Number.isFinite(door.navCost)) continue;
        const curIn = isPointInDoorCell(door.spec, p.x, p.y);
        const nextIn = isPointInDoorCell(door.spec, nextX, nextY);
        if (!curIn && nextIn) {
          this.requestOpenDoor(door, now, true);
          p.waitingDoorId = door.spec.id;
          p.speed = 0;
          p.stridePhase = MUSE_IDLE_COL;
          p.frameIndex = MUSE_IDLE_COL;
          this.setInitialFacingToward(tx, ty);
          p.markerPhase += dt * 1000;
          return;
        }
      }
    }

    p.waitingDoorId = null;
    p.x = nextX;
    p.y = nextY;
    const stride = advanceMuseWalkStride(p.stridePhase, step, p.speed, maxSpeed);
    p.stridePhase = stride.stridePhase;
    p.frameIndex = stride.frameIndex;
    this.updateFacing(dx, dy, dist, now);
    p.markerPhase += dt * 1000;
  }

  private tickProximity(now: number): void {
    const cb = this.callbacks;
    if (!cb || this.fadeDir !== 0) return;
    const p = this.player;
    if (p.scene !== "office") return; // 室外坐标系与办公室不同，禁止误触办公室角色卡片
    if (p.isSeated || p.standMode !== "idle") return;

    let nearestKey: string | null = null;
    let nearestMgr: number | null = null;
    let best = PROX_CARD_ENTER + 1;

    for (const agent of this.agents) {
      const head = cb.agentHead(agent.key);
      if (!head) continue;
      const d = Math.hypot(p.x - head.x, p.y - head.y);
      if (d < best) {
        best = d;
        nearestKey = agent.key;
        nearestMgr = null;
      }
    }
    for (let i = 0; i < MANAGER_OFFICES.length; i++) {
      if (i === 1 && p.scene === "office") continue; // 主角即 Muse
      if (cb.isManagerDisabled?.(i)) continue; // SPEC §27.2 未绑定管理者禁止触发角色卡片
      const head = cb.managerHead(i);
      if (!head) continue;
      const d = Math.hypot(p.x - head.x, p.y - head.y);
      if (d < best) {
        best = d;
        nearestMgr = i;
        nearestKey = null;
      }
    }

    const idChanged = nearestKey !== this.proxKey || nearestMgr !== this.proxMgrIdx;
    if (best <= PROX_CARD_ENTER) {
      if (idChanged) {
        this.proxSince = now;
        this.proxKey = nearestKey;
        this.proxMgrIdx = nearestMgr;
      }
      if (now - this.proxSince >= PROX_DWELL_MS && !this.proxCardOpen) {
        if (nearestKey) {
          const agent = this.agents.find((a) => a.key === nearestKey);
          const head = agent ? cb.agentHead(agent.key) : null;
          if (agent && head) {
            cb.showCard(cb.buildAgentCard(agent), head);
            this.proxCardOpen = true;
          }
        } else if (nearestMgr !== null && !cb.isManagerDisabled?.(nearestMgr)) {
          const head = cb.managerHead(nearestMgr);
          if (head) {
            cb.showCard(cb.buildManagerCard(nearestMgr), head);
            this.proxCardOpen = true;
          }
        }
      }
    } else if (best > PROX_CARD_EXIT) {
      this.proxKey = null;
      this.proxMgrIdx = null;
      if (this.proxCardOpen) {
        cb.closeCard();
        this.proxCardOpen = false;
      }
    }
  }

  private tickRandomEvents(now: number): void {
    if (this.event && now < this.event.until) return;
    if (this.event && now >= this.event.until) this.event = null;
    if (now < this.nextEventAt || this.fadeDir !== 0) return;
    if (this.player.scene === "street") return; // 街道事件由 SPEC §28 店铺/广场触发表驱动

    const p = this.player;
    const indoor = p.scene === "office";
    const pool = indoor
      ? [
          { kind: "cat", label: "店宠讨摸 ♥", x: 780, y: 430 },
          { kind: "printer", label: "打印机卡纸…拍两下！", x: 860, y: 140 },
          { kind: "coffee", label: "同事递来热咖啡~", x: p.x, y: p.y - 28 },
          { kind: "patrol", label: "主管巡视路过", x: p.x + 40, y: p.y },
        ]
      : [
          { kind: "petal", label: "", x: p.x, y: p.y - 40 },
          { kind: "vending", label: "贩卖机掉落彩蛋罐！", x: 200, y: 400 },
          { kind: "wave", label: "路人挥手嗨~", x: p.x + 50, y: p.y - 20 },
          { kind: "lamp", label: "", x: 480, y: 120 },
        ];
    const chosen = pool[Math.floor(Math.random() * pool.length)];
    this.event = {
      kind: chosen.kind,
      label: chosen.label,
      until: now + 4200,
      x: chosen.x,
      y: chosen.y,
    };
    if (chosen.kind === "petal") {
      this.petals = Array.from({ length: 6 }, (_, i) => ({
        x: p.x + rand(-60, 60),
        y: p.y - rand(20, 80),
        vy: rand(8, 18),
        phase: i * 0.7,
      }));
    }
    this.nextEventAt = now + rand(EVENT_COOLDOWN_MIN, EVENT_COOLDOWN_MAX);
  }

  private tickPetals(dt: number, reducedMotion: boolean): void {
    if (reducedMotion || !this.petals.length) return;
    for (const pt of this.petals) {
      pt.y += pt.vy * dt;
      pt.x += Math.sin(pt.phase + performance.now() * 0.002) * 6 * dt;
    }
    this.petals = this.petals.filter((pt) => pt.y < SCENE_H + 20);
  }

  drawCityBackground(ctx: CanvasRenderingContext2D): boolean {
    ctx.imageSmoothingEnabled = false;
    if (this.cityImage && this.cityReady) {
      ctx.drawImage(this.cityImage, 0, 0, SCENE_W, SCENE_H);
      return true;
    }
    ctx.fillStyle = "#6b8e70";
    ctx.fillRect(0, 0, SCENE_W, SCENE_H);
    ctx.fillStyle = "#4a3624";
    ctx.fillRect(80, 40, 800, 200);
    return false;
  }

  /**
   * SPEC §28.7：绘制街道世界层（相机平移 → 底图 → 地面提示 → 主角 → 树冠 0.85 → 店门提示胶囊/花瓣）。
   * 主角铭牌、目标点与转场淡入淡出由 drawOverlays 继续绘制。
   */
  drawStreetScene(ctx: CanvasRenderingContext2D, now: number, reducedMotion: boolean): void {
    const rt = this.street;
    const cx = Math.round(rt.camX);
    const cy = Math.round(rt.camY);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = "#1b130e";
    ctx.fillRect(0, 0, SCENE_W, SCENE_H);
    ctx.translate(-cx, -cy);
    rt.drawBackground(ctx, this.isStreetReady ? this.streetImage : null);
    rt.drawGroundFx(ctx, now);
    this.drawPlayer(ctx, now, reducedMotion);
    rt.drawOverhead(
      ctx,
      this.isStreetReady ? this.streetImage : null,
      this.player.x,
      this.player.y,
      MUSE_SPRITE_DISPLAY_H,
    );
    rt.drawTopFx(ctx, now);
    ctx.restore();
  }

  /** 返回当前非闭合门洞的 X 区间，供玻璃隔断前景跳过不覆盖开启中的门洞 */
  getOpenDoorExcludeXRanges(): Array<{ x0: number; x1: number }> {
    const list: Array<{ x0: number; x1: number }> = [];
    for (const door of this.doors) {
      if (door.frame > 0) {
        list.push({ x0: door.spec.x0 - 2, x1: door.spec.x1 + 2 });
      }
    }
    return list;
  }

  /** 绘制已开启/半开状态的门洞木地板（在角色与门扇之前绘于地板层） */
  drawOpenDoorwayFloors(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    for (const door of this.doors) {
      if (door.frame === 0) continue;
      const { x0, x1, yTop, yBottom } = door.spec;
      const w = x1 - x0;
      const h = yBottom - yTop + 5; // 覆盖门板到底槛，自然连通内外木地板

      // 暖木地板条纹（严格匹配 office-bg.jpg 暖木色板）
      const plankColors = ["#c38443", "#b87638", "#cb8e4b", "#b27034"];
      const plankW = 8;
      for (let px = x0; px < x1; px += plankW) {
        const pw = Math.min(plankW, x1 - px);
        const colIdx = Math.floor((px - x0) / plankW) % plankColors.length;
        ctx.fillStyle = plankColors[colIdx];
        ctx.fillRect(px, yTop, pw, h);
        // 竖向木板接缝
        ctx.fillStyle = "#8a5222";
        ctx.fillRect(px, yTop, 1, h);
      }
      // 门框上沿微阴影与门槛浅压条，增强空间进深感
      ctx.fillStyle = "rgba(58, 32, 14, 0.24)";
      ctx.fillRect(x0, yTop, w, 5);
      ctx.fillStyle = "rgba(92, 54, 24, 0.32)";
      ctx.fillRect(x0, yBottom + 1, w, 2);
      ctx.fillStyle = "rgba(255, 232, 188, 0.16)";
      ctx.fillRect(x0, yBottom + 3, w, 1);
    }
    ctx.restore();
  }

  /**
   * 导出四扇门的 Y-Sort 渲染队列项（SPEC §27.3）：
   * - 门扇朝墙内侧开启（左铰链向室内 -Y 旋开）
   * - 3 帧：0=关 / 1=半开(45° 朝内，宽度收窄偏左不遮挡小人头部) / 2=全开(90° 贴紧室内左墙)
   * - 按脚底 y 与小人统一 Y 排序
   */
  buildDoorRenderEntries(): DoorRenderEntry[] {
    const entries: DoorRenderEntry[] = [];
    for (const door of this.doors) {
      const hovered = this.hoveredDoorId === door.spec.id;
      const sortY =
        door.frame === 0
          ? door.spec.footY
          : door.frame === 1
            ? door.spec.yBottom - 16 // 半开向室内退缩，绝不压盖走出门洞的小人头部
            : door.spec.yBottom - 26; // 全开紧贴室内左墙边
      entries.push({
        id: door.spec.id,
        sortY,
        sortX: door.spec.cx,
        frame: door.frame,
        draw: (ctx) => this.drawSingleDoorLeaf(ctx, door, hovered),
      });
    }
    return entries;
  }

  private drawSingleDoorLeaf(
    ctx: CanvasRenderingContext2D,
    door: ManagerDoorRuntime,
    hovered: boolean,
  ): void {
    const { x0, x1, yTop, yBottom } = door.spec;
    const fullW = x1 - x0;
    const h = yBottom - yTop;

    ctx.save();
    ctx.imageSmoothingEnabled = false;

    if (door.frame === 0) {
      // Frame 0（关）：保留底图木门质感，悬停时仅轻柔勾勒暖金门框提示可点击开关
      if (hovered) {
        ctx.strokeStyle = "rgba(248, 214, 134, 0.85)";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x0 + 0.5, yTop + 0.5, fullW - 1, h - 1);
      }
      ctx.restore();
      return;
    }

    if (door.frame === 1) {
      // Frame 1（半开，45° 朝室内墙侧旋开）：透视收窄至左半 14px，向右上方室内倾斜 14px，
      // 门道右侧及中央完全敞开，绝不遮挡过门小人头部！
      const leafW = 14;
      const tiltY = 14;
      const topLeftY = yTop;
      const topRightY = yTop - tiltY;
      const botLeftY = yBottom;
      const botRightY = yBottom - tiltY;

      // 门底投影（室内木地板上）
      ctx.fillStyle = "rgba(55, 32, 16, 0.24)";
      ctx.beginPath();
      ctx.moveTo(x0, botLeftY + 1);
      ctx.lineTo(x0 + leafW + 3, botRightY + 3);
      ctx.lineTo(x0 + leafW + 3, botRightY + 6);
      ctx.lineTo(x0, botLeftY + 4);
      ctx.closePath();
      ctx.fill();

      // 门扇外轮廓（深暖棕描边）
      ctx.fillStyle = "#5a2f10";
      ctx.beginPath();
      ctx.moveTo(x0, topLeftY);
      ctx.lineTo(x0 + leafW, topRightY);
      ctx.lineTo(x0 + leafW, botRightY);
      ctx.lineTo(x0, botLeftY);
      ctx.closePath();
      ctx.fill();

      // 门扇内板（暖胡桃木色）
      ctx.fillStyle = "#a5632f";
      ctx.beginPath();
      ctx.moveTo(x0 + 2, topLeftY + 2);
      ctx.lineTo(x0 + leafW - 2, topRightY + 2);
      ctx.lineTo(x0 + leafW - 2, botRightY - 2);
      ctx.lineTo(x0 + 2, botLeftY - 2);
      ctx.closePath();
      ctx.fill();

      // 门板上下嵌板纹
      ctx.fillStyle = "#8a4d20";
      ctx.beginPath();
      ctx.moveTo(x0 + 4, topLeftY + 6);
      ctx.lineTo(x0 + leafW - 4, topRightY + 6);
      ctx.lineTo(x0 + leafW - 4, topRightY + 21);
      ctx.lineTo(x0 + 4, topLeftY + 21);
      ctx.closePath();
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(x0 + 4, topLeftY + 27);
      ctx.lineTo(x0 + leafW - 4, topRightY + 27);
      ctx.lineTo(x0 + leafW - 4, botRightY - 6);
      ctx.lineTo(x0 + 4, botLeftY - 6);
      ctx.closePath();
      ctx.fill();

      // 门扇厚边与黄铜门把手
      ctx.fillStyle = "#c9894b";
      ctx.fillRect(x0 + leafW - 2, Math.round(topRightY), 2, Math.round(botRightY - topRightY));
      ctx.fillStyle = "#f2c665";
      ctx.fillRect(x0 + leafW - 3, Math.round(topRightY + h * 0.52), 3, 3);
    } else {
      // Frame 2（全开，90° 朝室内墙内侧贴合左门柱）：仅露 6px 侧边厚度，门洞全宽畅通
      const edgeW = 6;
      const innerTopY = yTop - 22;
      const innerBotY = yBottom - 2;

      ctx.fillStyle = "rgba(55, 32, 16, 0.22)";
      ctx.fillRect(x0 + edgeW, innerTopY + 4, 3, innerBotY - innerTopY);

      ctx.fillStyle = "#5a2f10";
      ctx.fillRect(x0, innerTopY, edgeW, innerBotY - innerTopY);
      ctx.fillStyle = "#b8743a";
      ctx.fillRect(x0 + 1, innerTopY + 1, edgeW - 2, innerBotY - innerTopY - 2);
      ctx.fillStyle = "#d99d5c";
      ctx.fillRect(x0 + edgeW - 2, innerTopY + 1, 1, innerBotY - innerTopY - 2);
      // 门顶与把手微点
      ctx.fillStyle = "#f2c665";
      ctx.fillRect(x0 + edgeW - 1, Math.round(innerTopY + 18), 2, 3);
    }

    if (hovered) {
      ctx.strokeStyle = "rgba(248, 214, 134, 0.72)";
      ctx.lineWidth = 1;
      ctx.strokeRect(x0 + 0.5, yTop + 0.5, fullW - 1, h - 1);
    }

    ctx.restore();
  }

  /** 绘制主角（Muse 管理者）头顶铭牌：以脚底锚点向上偏移 58px，严格 Math.round() 整数对齐 */
  drawPlayerNameplate(ctx: CanvasRenderingContext2D): void {
    if (!this.active) return;
    const p = this.player;
    const anchorX = Math.round(p.x);
    const anchorY = Math.round(p.y - MUSE_NAMEPLATE_OFFSET_Y);

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.font = '700 10px "Segoe UI", "PingFang SC", system-ui, sans-serif';
    const label = "Muse";
    const tw = Math.ceil(ctx.measureText(label).width);
    const padL = 12;
    const padR = 7;
    const w = tw + padL + padR;
    const h = 16;
    const bx = Math.round(anchorX - w / 2);
    const by = Math.round(anchorY - h / 2);

    ctx.fillStyle = "rgba(78, 47, 23, 0.84)";
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(bx, by, w, h, 8);
    } else {
      ctx.rect(bx, by, w, h);
    }
    ctx.fill();

    ctx.strokeStyle = "rgba(242, 212, 162, 0.84)";
    ctx.lineWidth = 1;
    ctx.stroke();

    // 在线绿点
    ctx.fillStyle = "#6ee094";
    ctx.beginPath();
    ctx.arc(bx + 6, Math.round(by + h / 2), 2.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#fff3dc";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(label, bx + padL, Math.round(by + h / 2) + 0.5);
    ctx.restore();
  }

  drawOverlays(ctx: CanvasRenderingContext2D, _now: number): void {
    if (!this.active) return;
    const p = this.player;

    const street = p.scene === "street";
    if (p.scene === "office") {
      this.drawExitMat(ctx);
    } else if (p.scene === "city") {
      this.drawCityReturnMat(ctx);
    }

    // 街道为大地图，目标点/铭牌使用地图坐标，需套用与世界层一致的相机平移
    if (street) {
      ctx.save();
      ctx.translate(-Math.round(this.street.camX), -Math.round(this.street.camY));
    }

    if (p.goalMarker) {
      const phase = (p.markerPhase % TARGET_MARKER_PHASE_MS) / TARGET_MARKER_PHASE_MS;
      const pulse = 0.55 + 0.45 * Math.sin(phase * Math.PI * 2);
      const s = 10 + pulse * 4;
      const gx = Math.round(p.goalMarker.x - s / 2);
      const gy = Math.round(p.goalMarker.y - s / 2);
      ctx.save();
      ctx.strokeStyle = `rgba(107, 142, 112, ${(0.55 + pulse * 0.4).toFixed(2)})`;
      ctx.lineWidth = 2;
      ctx.strokeRect(gx, gy, Math.round(s), Math.round(s));
      ctx.restore();
    }

    // 主角头顶铭牌绘制在顶层（不被家具/玻璃墙遮挡，锚点上移 58px 整数像素对齐）
    this.drawPlayerNameplate(ctx);

    if (street) ctx.restore();

    if (this.event?.label) {
      ctx.save();
      ctx.font = 'bold 11px "Segoe UI", "PingFang SC", system-ui, sans-serif';
      ctx.textAlign = "center";
      const tx = Math.round(this.event.x);
      const ty = Math.round(this.event.y);
      const pad = 6;
      const tw = ctx.measureText(this.event.label).width + pad * 2;
      ctx.fillStyle = "rgba(255, 243, 220, 0.96)";
      ctx.fillRect(Math.round(tx - tw / 2), ty - 14, Math.round(tw), 18);
      ctx.strokeStyle = "#7a4e2d";
      ctx.strokeRect(Math.round(tx - tw / 2) + 0.5, ty - 14 + 0.5, Math.round(tw) - 1, 17);
      ctx.fillStyle = "#3c2314";
      ctx.fillText(this.event.label, tx, ty);
      ctx.restore();
    }

    if (this.event?.kind === "cat") {
      ctx.save();
      ctx.fillStyle = "#c86d51";
      ctx.font = "12px sans-serif";
      ctx.fillText("♥", Math.round(this.event.x), Math.round(this.event.y));
      ctx.restore();
    }

    for (const pt of this.petals) {
      ctx.save();
      ctx.fillStyle = "rgba(232, 143, 143, 0.85)";
      ctx.fillRect(Math.round(pt.x), Math.round(pt.y), 2, 2);
      ctx.restore();
    }

    if (this.fade > 0) {
      ctx.save();
      ctx.fillStyle = `rgba(27, 19, 14, ${this.fade.toFixed(3)})`;
      ctx.fillRect(0, 0, SCENE_W, SCENE_H);
      ctx.restore();
    }
  }

  /**
   * 绘制主角（Muse 管理者）精灵（SPEC §27.4）：
   * - 优先渲染预加载的透明底 claude-manager-sprite.png（4×5 切帧，锚点 (0.5, 0.9375)，显示 64×64，硬边 pixelated）
   * - 行走交汇帧 (col1/col3) bobY=-2px、阴影 0.85×/0.18；着地帧 (col0/col2) bobY=0、阴影 1.0×/0.28
   * - 静止锁定 col1 交汇帧；坐姿切 row4 对应朝向列；坐/站过渡 <=180ms 无闪帧
   * - 若 PNG 加载失败，静默回退旧 managers 图集精灵
   */
  drawPlayer(ctx: CanvasRenderingContext2D, _now: number, reducedMotion: boolean): void {
    if (!this.active) return;
    const p = this.player;
    const transU = p.standMode === "idle" ? 0 : clamp(p.standT / (MUSE_SIT_TRANS_MS / 1000), 0, 1);
    const showSeatedPose =
      p.isSeated ||
      (p.standMode === "standup" && transU < 0.5) ||
      (p.standMode === "sitdown" && transU >= 0.5);
    const isMoving = !showSeatedPose && p.standMode === "idle" && p.path.length > 0 && p.speed > 0.5;

    if (this.isMuseSpriteReady && this.museSpriteImg) {
      const img = this.museSpriteImg;
      const row = showSeatedPose ? 4 : museWalkRowForFacing(p.facing);
      const col = showSeatedPose
        ? museSitColForFacing(p.facing)
        : isMoving
          ? ((p.frameIndex % 4) + 4) % 4
          : MUSE_IDLE_COL;

      const isPassingFrame = isMoving && (col === 1 || col === 3);
      const bobY = isPassingFrame && !reducedMotion ? Math.round(WALK_BOB_PASSING_Y) : 0;
      const transLift =
        p.standMode === "standup" && !reducedMotion
          ? Math.round(-2 * Math.sin(transU * Math.PI))
          : 0;
      const shadowScale = isPassingFrame ? WALK_SHADOW_BOB_SCALE : WALK_SHADOW_BASE_SCALE;
      const shadowAlpha = isPassingFrame ? WALK_SHADOW_BOB_ALPHA : WALK_SHADOW_BASE_ALPHA;

      const footX = Math.round(p.x);
      const footY = Math.round(p.y);

      // 坐姿位于办公桌后时不重复在桌底画独立椭圆影；站立/行走画脚底呼吸接触阴影
      if (!showSeatedPose) {
        officeAtlas.drawContactShadow(ctx, footX, footY, {
          shape: "ellipse",
          radiusX: 11,
          radiusY: 4,
          offsetX: 2,
          offsetY: 2,
          scale: shadowScale,
          alpha: shadowAlpha,
        });
      }

      // 兼容标准 512×640（128×128/帧）与磁盘 895×1120 4×5 透明底表，单次硬边采样无糊边
      const cellW = img.naturalWidth / MUSE_SPRITE_COLS;
      const cellH = img.naturalHeight / MUSE_SPRITE_ROWS;
      const sx = Math.round(col * cellW);
      const sy = Math.round(row * cellH);
      const sw = Math.round((col + 1) * cellW) - sx;
      const sh = Math.round((row + 1) * cellH) - sy;

      const dw = MUSE_SPRITE_DISPLAY_W;
      const dh = MUSE_SPRITE_DISPLAY_H;
      const ax = Math.round(dw * MUSE_SPRITE_ANCHOR_X); // 32
      const ay = Math.round(dh * MUSE_SPRITE_ANCHOR_Y); // 60
      const dx = footX - ax;
      const dy = Math.round(footY + bobY + transLift) - ay;

      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
      ctx.restore();
      return;
    }

    // 回退路径（图片加载中或加载失败）：无白屏、无报错弹窗，无缝回退旧 managers 图集精灵
    if (showSeatedPose) {
      const muse = MANAGER_OFFICES[1];
      officeAtlas.drawFrame(ctx, "managers", "muse_desk_0", muse.deskAnchorX, muse.deskAnchorY, {
        scaleX: 0.9,
        scaleY: 0.9,
        shadow: true,
        shadowShape: "rect",
        shadowRadiusX: 35,
        shadowRadiusY: 5.5,
        shadowOffsetX: 3,
        shadowOffsetY: 3.5,
        shadowAlpha: 0.28,
      });
      return;
    }

    const col = isMoving ? ((p.frameIndex % 4) + 4) % 4 : MUSE_IDLE_COL;
    const isPassing = isMoving && (col === 1 || col === 3);
    const bobY = isPassing && !reducedMotion ? Math.round(WALK_BOB_PASSING_Y) : 0;
    const frameId = isMoving ? legacyMuseMoveFrameId(p.facing, col) : `muse_idle_${p.facing}`;
    officeAtlas.drawFrame(ctx, "managers", frameId, Math.round(p.x), Math.round(p.y + bobY), {
      scaleX: 0.88,
      scaleY: 0.88,
      shadow: true,
      shadowAlpha: isPassing ? WALK_SHADOW_BOB_ALPHA : WALK_SHADOW_BASE_ALPHA,
    });
  }

  hideManagerIndex(): number {
    return this.active && this.player.scene === "office" ? 1 : -1;
  }

  private drawExitMat(ctx: CanvasRenderingContext2D): void {
    const ex = OFFICE_EXIT_RECT;
    ctx.save();
    ctx.fillStyle = "#c86d51";
    ctx.globalAlpha = 0.82;
    ctx.fillRect(ex.x, ex.y, ex.w, ex.h);
    ctx.globalAlpha = 1;
    ctx.font = 'bold 9px "Press Start 2P", monospace';
    ctx.fillStyle = "#fff3dc";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("EXIT", ex.x + ex.w / 2, ex.y + ex.h / 2);
    ctx.restore();
  }

  private drawCityReturnMat(ctx: CanvasRenderingContext2D): void {
    const r = CITY_RETURN_RECT;
    ctx.save();
    ctx.fillStyle = "#6b8e70";
    ctx.globalAlpha = 0.75;
    ctx.fillRect(r.x, r.y, r.w, 12);
    ctx.globalAlpha = 1;
    ctx.font = 'bold 9px "Segoe UI", sans-serif';
    ctx.fillStyle = "#fff3dc";
    ctx.textAlign = "center";
    ctx.fillText("回办公室", r.x + r.w / 2, r.y + 8);
    ctx.restore();
  }
}
