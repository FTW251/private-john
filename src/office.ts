// 办公室视图 v8（MVP 验证）：PNG 图集精灵渲染层 + 星露谷风丝滑 DIY 拖拽装修模式
// - 渲染路线：1 张空房间底图（REF-08 离屏静态缓存）+ 3 张透明底 PNG 大图集（主管 REF-07 / 家具 REF-05 / 员工 REF-04）
//   + JSON 切片坐标表（office-atlas.json），全程 ctx.imageSmoothingEnabled = false + 底部中心锚点对齐防抖
// - 4 位主管（Codex / Muse / Grok / Anti-Gravity）常驻顶部 4 间玻璃办公室并播放专属 4 帧循环动作
// - 21 个开放工位 + 咖啡角 + 打印区 + 休息区 + 绿植隔板全量由数据驱动 JSON 布局摆放
// - DIY 装修模式：三层渲染（静态底图缓存 + 定格中层 + 交互顶层）、动态双帧率（观察 30fps / 装修 60fps）、
//   网格吸附、绿/红合法提示、R 键与右键旋转、落地 1–2px 弹性缩放、localStorage 持久化、一键恢复默认、退出重建 A* 寻路
// - 契约完全不变：OfficePresence / OfficeAgentInput / OFFICE_SEATS(21) / renderOfficeHtml / startOfficeAnimations /
//   点击小人弹出角色卡片（§24）/ .office-hotspot 保留隐藏契约供「打开对话」 / 名牌与气泡避让 / reducedMotion / 暗色暖灯 / document.hidden 停帧

import {
  GRID_COLS,
  GRID_ROWS,
  SCENE_H,
  SCENE_W,
  SIT_TIMING_MS,
  TILE_SIZE,
  WALK_SPEED_PX,
  advanceWalkStride,
  computeIdleChairSway,
  computeSitDownPose,
  computeStandUpPose,
  computeWalkBodyMotion,
  idleEmployeeFrameId,
  officeAtlas,
  resolveEmployeeVariant,
  resolveEmployeeWalkSprite,
  walkFrameIndex,
  walkSitFrameId,
  type EmployeeVariant,
  type SitPoseState,
} from "./office-atlas";
import {
  DIY_PALETTE_ITEMS,
  FURNITURE_CATALOG,
  MANAGER_OFFICES,
  buildNavGridFromLayout,
  canPlaceFurniture,
  derivePoisFromLayout,
  deriveSeatsFromLayout,
  findNavPath,
  getEffectiveDimensions,
  getFurnitureAnchor,
  loadSavedLayout,
  resetLayoutStorage,
  saveLayoutToStorage,
  type AwayAction,
  type DerivedPoi,
  type DerivedSeat,
  type FacingDir,
  type NavGrid,
  type PlacedFurniture,
  type RotationDeg,
} from "./office-layout";
import {
  buildAccountAvatarUrl,
  buildManagerAvatarUrl,
  closeOfficeCharacterCard,
  isOfficeCharacterCardOpen,
  managerIdFromIndex,
  managerTaskText,
  mountOfficeCharacterCardHost,
  openOfficeCharacterCard,
  repositionOfficeCharacterCard,
  type OfficeCharacterCardTarget,
} from "./office-character-card";
import {
  MUSE_DESK_EXEC_Y,
  MUSE_SEAT_POS,
  OfficeGameController,
  type ActorFootprint,
} from "./office-game-mode";

export type OfficePresence = "online" | "low" | "limited" | "offline" | "unknown";

export interface OfficeManagerBinding {
  managerId: string;
  /** 绑定账号稳定 ID；null 或空字符串视为未绑定 */
  boundAccountId: string | null;
  /** 绑定账号鉴权是否失效（true=鉴权失效视为未绑定；已绑定但离线 authInvalid=false 仍可点击） */
  authInvalid?: boolean;
  /** 绑定账号在线态（仅展示用，不影响未绑定禁用判定） */
  presence?: OfficePresence;
  presenceLabel?: string;
}

/** SPEC §27.2：受账号绑定约束的管理者（Codex / Anti-Gravity / Claude 及非主角 Grok；Muse 主角与普通员工不受影响） */
const BINDING_GATED_MANAGER_IDS = new Set<string>([
  "mgr-codex",
  "mgr-antigravity",
  "mgr-claude",
  "mgr-grok",
]);

export function isManagerUnboundDisabled(
  managerId: string,
  binding?: OfficeManagerBinding | null,
): boolean {
  if (!BINDING_GATED_MANAGER_IDS.has(managerId)) return false;
  if (!binding) return true;
  const id = typeof binding.boundAccountId === "string" ? binding.boundAccountId.trim() : "";
  if (!id) return true;
  if (binding.authInvalid === true) return true;
  return false;
}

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

// 严格保持 21 席位导出契约
export const OFFICE_SEATS = 21;

// ---------- 通用工具 ----------
function hashKey(key: string, salt = 7): number {
  let h = salt >>> 0;
  for (let i = 0; i < key.length; i++) {
    h = (h * 31 + key.charCodeAt(i)) >>> 0;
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

// ---------- 员工行为状态机 + 4 种彩蛋 + 4 主管专属动作 ----------
type AgentMode = "work" | "desk-idle" | "standup" | "walk" | "sitdown" | "away";
type DeskIdleKind = "phone" | "desk-coffee" | "desk-stretch" | "daydream";
type EggKind = "snack" | "spin" | "yawn" | "peek";

/** SPEC §20.2 / §23.1：WALK_SPEED_PX=64 px/s，STRIDE_HALF_PX=6 px（完整 4 帧循环 24px 半步×4） */
const FACING_DEBOUNCE_MS = 100; // §23.1 拐角防抖 80–120ms
const FACING_DOM_RATIO = 0.15;
const SIT_TRANS_DUR = 0.34;
const DESK_SIT_DOWN_DUR = SIT_TIMING_MS.total / 1000; // 450ms (200拉椅 + 150半蹲 + 100回弹)
const DESK_STAND_UP_DUR = SIT_TIMING_MS.standUp / 1000; // 220ms (逆序推椅起身)
const EGG_MAX_CONCURRENT = 3;
const EGG_COOLDOWN_RANGE: [number, number] = [34000, 86000];
const EGG_RETRY_RANGE: [number, number] = [22000, 56000];
const EGG_INITIAL_DELAY_RANGE: [number, number] = [2800, 26000];
const EGG_GLOBAL_GAP_RANGE: [number, number] = [2500, 6200];

interface AgentState {
  key: string;
  seatIdx: number;
  archetype: number; // 0..3 映射 REF-04 彩蛋图集角色
  variant: EmployeeVariant; // SPEC §20.5 21员工换色复用与配饰配方
  x: number;
  y: number;
  facing: FacingDir;
  speed: number;
  maxSpeed: number;
  stridePhase: number;
  frameIndex: number;
  pendingFacing: FacingDir | null;
  pendingFacingAt: number;
  mode: AgentMode;
  deskIdle: DeskIdleKind;
  awayAction: AwayAction;
  carryingPapers: boolean;
  poiId: string | null;
  targetPoi: DerivedPoi | null;
  returningHome: boolean;
  path: Array<[number, number]>;
  transT: number;
  transDur: number;
  transAtDesk: boolean;
  transFromX: number;
  transFromY: number;
  transToX: number;
  transToY: number;
  transToFacing: FacingDir;
  until: number;
  bubble: string;
  bubbleUntil: number;
  presence: OfficePresence;
  active: boolean;
  egg: EggKind | null;
  eggStartAt: number;
  eggEndAt: number;
  eggNextAt: number;
  eggDir: number;
  chairSwayNextAt: number;
  chairSwayStartAt: number;
  chairSwayEndAt: number;
}

interface ManagerAnimState {
  id: string;
  mode: "work" | "signature";
  sigStartAt: number;
  sigEndAt: number;
  until: number;
}

interface BounceAnim {
  startAt: number;
  dur: number;
}

interface DustMote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  phase: number;
}

interface RenderItem {
  sortY: number;
  tie: number;
  sortX: number;
  draw: (ctx: CanvasRenderingContext2D) => void;
}

// ---------- HTML 名牌 + 气泡投影层（含气泡优先级避让） ----------
interface AgentLabelNodes {
  root: HTMLDivElement;
  bubble: HTMLDivElement;
  plate: HTMLDivElement;
  lastHtml: string;
  lastBubble: string;
}

function createAgentLabel(container: HTMLElement): AgentLabelNodes {
  const root = document.createElement("div");
  root.className = "office-agent-label";
  const bubble = document.createElement("div");
  bubble.className = "office-bubble";
  const plate = document.createElement("div");
  plate.className = "office-plate";
  root.appendChild(bubble);
  root.appendChild(plate);
  container.appendChild(root);
  return { root, bubble, plate, lastHtml: "", lastBubble: "" };
}

function updateAgentPlate(nodes: AgentLabelNodes, agent: OfficeAgentInput, hovered: boolean): void {
  const dotClass =
    agent.presence === "online"
      ? "is-online"
      : agent.presence === "low" || agent.presence === "limited"
        ? "is-warn"
        : "is-off";
  const unreadHtml =
    agent.unread > 0
      ? `<span class="office-plate-unread">${agent.unread > 99 ? "99+" : agent.unread}</span>`
      : "";
  const html = `<span class="office-plate-dot ${dotClass}"></span><span class="office-plate-name">${esc(agent.name)}</span>${unreadHtml}`;
  if (nodes.lastHtml !== html) {
    nodes.lastHtml = html;
    nodes.plate.innerHTML = html;
  }
  nodes.plate.classList.toggle("is-active", agent.active || hovered);
  nodes.plate.classList.toggle("is-offline", agent.presence === "offline");
}

// ---------- 全局共享状态 ----------
const agentStates = new Map<string, AgentState>();
const poiOccupants = new Map<string, string>();
let currentAgents: OfficeAgentInput[] = [];
let currentManagerBindings = new Map<string, OfficeManagerBinding>();
let managerBindingResolver: (() => OfficeManagerBinding[]) | null = null;
let globalEggCooldownUntil = 0;
let initialRoamersSeeded = false;

function buildManagerBindingsSignature(list: readonly OfficeManagerBinding[]): string {
  return list
    .map(
      (b) =>
        `${b.managerId}|${b.boundAccountId ?? ""}|${b.authInvalid ? "1" : "0"}|${b.presence ?? ""}|${b.presenceLabel ?? ""}`,
    )
    .sort()
    .join(";");
}

// ---------- 雕花木质主管铭牌绘制（对齐目标画质；SPEC §27.2 未绑定时灰显 #D8CFC2 / #8A7F72） ----------
function drawManagerPlaque(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  text: string,
  disabled = false,
): void {
  ctx.save();
  ctx.font = 'bold 11px "Segoe UI", "PingFang SC", system-ui, sans-serif';
  const metrics = ctx.measureText(text);
  const w = Math.max(58, Math.ceil(metrics.width) + 20);
  const h = 19;
  const x = Math.round(cx - w / 2);
  const y = Math.round(cy - h / 2);

  // 贴墙木牌投影（SPEC §14.3 #6）
  ctx.fillStyle = disabled ? "rgba(80, 74, 66, 0.14)" : "rgba(55, 32, 16, 0.20)";
  ctx.fillRect(x + 2, y + 2, w, h);

  // 外框
  ctx.fillStyle = disabled ? "#a59b8e" : "#5c3416";
  ctx.fillRect(x, y, w, h);

  // 内木板（未绑定严格使用 #D8CFC2，已绑定使用暖金木色）
  ctx.fillStyle = disabled ? "#d8cfc2" : "#e8be7a";
  ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
  ctx.fillStyle = disabled ? "#e3dbd0" : "#f4d69c";
  ctx.fillRect(x + 2, y + 2, w - 4, 2);
  ctx.fillStyle = disabled ? "#c6bdb0" : "#c99550";
  ctx.fillRect(x + 2, y + h - 4, w - 4, 2);

  // 四角黄铜铆钉
  ctx.fillStyle = disabled ? "#9a9083" : "#6e3f1a";
  ctx.fillRect(x + 4, y + 4, 2, 2);
  ctx.fillRect(x + w - 6, y + 4, 2, 2);
  ctx.fillRect(x + 4, y + h - 6, 2, 2);
  ctx.fillRect(x + w - 6, y + h - 6, 2, 2);

  // 文字（未绑定严格使用 #8A7F72）
  ctx.fillStyle = disabled ? "#8a7f72" : "#3c1f0a";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, Math.round(cx), Math.round(cy) + 0.5);
  ctx.restore();
}

// ---------- 纯 2D Canvas PNG 图集渲染 + DIY 拖拽装修主引擎 ----------
class OfficeAtlasEngine {
  readonly mountRoot: HTMLDivElement;
  readonly stageBox: HTMLDivElement;
  readonly displayCanvas: HTMLCanvasElement;
  readonly displayCtx: CanvasRenderingContext2D;
  // 三层离屏缓存：底图静态层 + 装修定格中层 + 合成工作层
  readonly baseCanvas: HTMLCanvasElement;
  readonly baseCtx: CanvasRenderingContext2D;
  readonly diyMidCanvas: HTMLCanvasElement;
  readonly diyMidCtx: CanvasRenderingContext2D;
  readonly workCanvas: HTMLCanvasElement;
  readonly workCtx: CanvasRenderingContext2D;
  readonly labelsEl: HTMLDivElement;
  readonly managerA11yEl: HTMLDivElement;

  // DIY 装修 UI 元素（挂载在舞台容器内，主程序重渲染不丢状态）
  readonly diyTopBar: HTMLDivElement;
  readonly diyPaletteBar: HTMLDivElement;
  readonly diyToastEl: HTMLDivElement;

  private readonly labels = new Map<string, AgentLabelNodes>();
  private readonly managerHitEls: HTMLButtonElement[] = [];
  private readonly managers: ManagerAnimState[] = [];
  private readonly dustMotes: DustMote[] = [];
  private readonly bounceById = new Map<string, BounceAnim>();
  private lastBindingSig = "";
  private lastBindingCheckAt = 0;

  // 数据驱动布局与动态导航状态
  private layoutItems: PlacedFurniture[];
  private seats: DerivedSeat[] = [];
  private pois: DerivedPoi[] = [];
  private navGrid: NavGrid;

  // DIY 装修状态（拖拽过程中全走内存标量，零高频写盘/寻路）
  private diyMode = false;
  private gameMode = false;
  private readonly game = new OfficeGameController();
  private selectedId: string | null = null;
  private draggingItem: PlacedFurniture | null = null;
  private dragOffsetTiles = { x: 0, y: 0 };
  private placingItemId: string | null = null;
  private ghostGridX = 0;
  private ghostGridY = 0;
  private ghostRotation: RotationDeg = 0;
  private ghostValid = false;
  private ghostVisible = false;
  private diyMidDirty = true;
  private toastTimer = 0;
  private nextCustomSeq = 1;

  // 引擎生命周期
  private hostEl: HTMLElement | null = null;
  private resizeObs: ResizeObserver | null = null;
  private themeObs: MutationObserver | null = null;
  private rafId = 0;
  private running = false;
  private lastTime = 0;
  private lastFpsGate = 0;
  private static readonly OBS_FRAME_MS = 1000 / 30; // 观察模式严格 30 FPS 封顶
  private static readonly DIY_FRAME_MS = 1000 / 60; // 装修模式放开 60 FPS 丝滑跟手

  private isDark = false;
  private reducedMotion = false;
  private hoveredKey: string | null = null;
  private cardTarget: OfficeCharacterCardTarget | null = null;
  private pointerDownPos = { x: 0, y: 0 };
  private catHeartUntil = 0;
  private displayW = SCENE_W;
  private displayH = SCENE_H;

  constructor() {
    this.mountRoot = document.createElement("div");
    this.mountRoot.className = "office-stage-mount";

    this.stageBox = document.createElement("div");
    this.stageBox.className = "office-pixel-stage";

    this.displayCanvas = document.createElement("canvas");
    this.displayCanvas.width = SCENE_W;
    this.displayCanvas.height = SCENE_H;
    this.displayCanvas.className = "office-pixel-canvas";
    const dCtx = this.displayCanvas.getContext("2d", { alpha: false });
    if (!dCtx) throw new Error("Failed to acquire 2D display context");
    dCtx.imageSmoothingEnabled = false;
    this.displayCtx = dCtx;

    this.baseCanvas = document.createElement("canvas");
    this.baseCanvas.width = SCENE_W;
    this.baseCanvas.height = SCENE_H;
    const bCtx = this.baseCanvas.getContext("2d", { alpha: false });
    if (!bCtx) throw new Error("Failed to acquire 2D base context");
    bCtx.imageSmoothingEnabled = false;
    this.baseCtx = bCtx;

    this.diyMidCanvas = document.createElement("canvas");
    this.diyMidCanvas.width = SCENE_W;
    this.diyMidCanvas.height = SCENE_H;
    const mCtx = this.diyMidCanvas.getContext("2d", { alpha: false });
    if (!mCtx) throw new Error("Failed to acquire 2D DIY mid context");
    mCtx.imageSmoothingEnabled = false;
    this.diyMidCtx = mCtx;

    this.workCanvas = document.createElement("canvas");
    this.workCanvas.width = SCENE_W;
    this.workCanvas.height = SCENE_H;
    const wCtx = this.workCanvas.getContext("2d", { alpha: false });
    if (!wCtx) throw new Error("Failed to acquire 2D work context");
    wCtx.imageSmoothingEnabled = false;
    this.workCtx = wCtx;

    this.labelsEl = document.createElement("div");
    this.labelsEl.className = "office-labels";

    this.managerA11yEl = document.createElement("div");
    this.managerA11yEl.className = "office-manager-a11y";
    MANAGER_OFFICES.forEach((mgr, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "office-manager-hit";
      btn.dataset.officeManagerId = mgr.id;
      btn.dataset.officeManagerName = mgr.name;
      btn.setAttribute("aria-label", `${mgr.name} 管理者`);
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (this.diyMode || this.isManagerDisabled(idx)) return;
        if (this.gameMode && idx === 1 && this.game.player.scene === "office") return;
        const head = this.getManagerHeadScene(idx);
        if (head) this.showCharacterCard(this.buildCardTargetForManager(idx), head);
      });
      this.managerA11yEl.appendChild(btn);
      this.managerHitEls.push(btn);
    });

    this.diyTopBar = document.createElement("div");
    this.diyTopBar.className = "office-diy-topbar";
    this.diyTopBar.hidden = true;

    this.diyPaletteBar = document.createElement("div");
    this.diyPaletteBar.className = "office-diy-palette";
    this.diyPaletteBar.hidden = true;

    this.diyToastEl = document.createElement("div");
    this.diyToastEl.className = "office-diy-toast";
    this.diyToastEl.hidden = true;

    this.stageBox.appendChild(this.displayCanvas);
    this.stageBox.appendChild(this.managerA11yEl);
    this.stageBox.appendChild(this.labelsEl);
    mountOfficeCharacterCardHost(this.stageBox);
    this.mountRoot.appendChild(this.stageBox);
    this.mountRoot.appendChild(this.diyTopBar);
    this.mountRoot.appendChild(this.diyPaletteBar);
    this.mountRoot.appendChild(this.diyToastEl);

    // 载入本地持久化布局（或默认布局）并初始化席位、POI 与 A* 导航网格
    this.layoutItems = loadSavedLayout();
    this.navGrid = buildNavGridFromLayout(this.layoutItems);
    this.game.setOfficeNavGrid(this.navGrid);
    this.game.setLayoutItems(this.layoutItems);
    this.rebuildNavigation(false);

    this.game.bindCallbacks({
      showCard: (target, head) => this.showCharacterCard(target, head),
      closeCard: () => {
        closeOfficeCharacterCard();
        this.cardTarget = null;
      },
      buildAgentCard: (agent) => this.buildCardTargetForAgent(agent),
      buildManagerCard: (idx) => this.buildCardTargetForManager(idx),
      agentHead: (key) => this.getAccountHeadScene(key),
      managerHead: (idx) => this.getManagerHeadScene(idx),
      pickAgentAt: (x, y) => this.pickAgentAt(x, y),
      pickManagerAt: (x, y) => this.pickManagerAt(x, y),
      isManagerDisabled: (idx) => this.isManagerDisabled(idx),
    });

    // SPEC §28：街道店铺/北出口 Toast（同时最多 1 条，新顶旧）与事件名广播（仅地图层表现，不写业务状态）
    this.game.setStreetCallbacks({
      toast: (msg, ms) => this.showToast(msg, ms),
      event: (name) => {
        window.dispatchEvent(new CustomEvent("office:street-event", { detail: { name } }));
      },
    });

    // 初始化 4 位主管专属动作周期（开场即展示全部 4 位主管的鲜活专属动作，错峰衔接）
    const now = performance.now();
    MANAGER_OFFICES.forEach((m, idx) => {
      const startSig = true;
      const offsetMs = idx === 0 ? 4100 : idx === 1 ? 2600 : idx === 2 ? 2900 : 2700;
      this.managers.push({
        id: m.id,
        mode: startSig ? "signature" : "work",
        sigStartAt: now - offsetMs,
        sigEndAt: now + 5200 + idx * 900,
        until: now + 5200 + idx * 900,
      });
    });

    // 10 颗柔和窗边金色浮尘粒子（SPEC §8.3）
    for (let i = 0; i < 10; i++) {
      const mgr = MANAGER_OFFICES[i % 4];
      this.dustMotes.push({
        x: mgr.cx - 42 + (i * 19) % 84,
        y: 62 + (i * 13) % 72,
        vx: 2.2 + (i % 3) * 0.7,
        vy: 1.4 + (i % 2) * 0.6,
        phase: i * 1.1,
      });
    }

    this.buildDiyUi();
    this.bindEvents();

    // 启动异步图集加载；每当图集图片就绪即刷新静态缓存与缩略图
    officeAtlas.onUpdate(() => {
      this.rebuildBaseLayer();
      this.diyMidDirty = true;
      this.refreshPaletteThumbnails();
      this.renderFrame(performance.now());
    });
    officeAtlas.load();

    this.applyTheme(document.documentElement.dataset.theme === "dark");
  }

  // ---------- 布局 -> 席位 / POI / A* 寻路重建（仅初始化与退出装修时执行） ----------
  private rebuildNavigation(reconcileAgents = true): void {
    this.seats = deriveSeatsFromLayout(this.layoutItems);
    this.pois = derivePoisFromLayout(this.layoutItems);
    this.navGrid = buildNavGridFromLayout(this.layoutItems);
    this.game.setOfficeNavGrid(this.navGrid);
    this.game.setLayoutItems(this.layoutItems);

    if (!reconcileAgents) return;

    const now = performance.now();
    const validPoiIds = new Set(this.pois.map((p) => p.id));
    for (const [poiId] of poiOccupants) {
      if (!validPoiIds.has(poiId)) poiOccupants.delete(poiId);
    }

    for (const st of agentStates.values()) {
      const seat = this.seats[st.seatIdx];
      if (!seat) continue;

      if (st.mode === "work" || st.mode === "desk-idle") {
        // 工位被挪动或旋转后，同事自动贴合新工位与朝向
        st.x = seat.seatX;
        st.y = seat.seatY;
        st.facing = seat.facing;
      } else if (st.mode === "away") {
        const updatedPoi = st.poiId ? this.pois.find((p) => p.id === st.poiId) : null;
        if (updatedPoi) {
          st.targetPoi = updatedPoi;
          st.x = updatedPoi.x;
          st.y = updatedPoi.y;
          st.facing = updatedPoi.facing;
        } else {
          this.seatAgentDirectly(st, now);
        }
      } else if (st.mode === "walk" || st.mode === "standup" || st.mode === "sitdown") {
        // 重算当前步行路径；若被新家具堵死则安全回座
        const goalX = st.returningHome
          ? seat.standX
          : st.targetPoi?.approach
            ? st.targetPoi.approach[0]
            : st.targetPoi?.x ?? seat.standX;
        const goalY = st.returningHome
          ? seat.standY
          : st.targetPoi?.approach
            ? st.targetPoi.approach[1]
            : st.targetPoi?.y ?? seat.standY;
        const newPath = findNavPath(this.navGrid, st.x, st.y, goalX, goalY);
        if (newPath) {
          st.path = newPath;
          st.mode = "walk";
        } else {
          this.seatAgentDirectly(st, now);
          this.setAgentBubble(st, "路被堵住啦?", now, 3200);
        }
      }
    }
  }

  // ---------- 底层静态缓存（REF-08 空房间 + 主管木铭牌；日间 45° 窗光已上移至人物与办公桌顶层） ----------
  private rebuildBaseLayer(): void {
    const ctx = this.baseCtx;
    ctx.imageSmoothingEnabled = false;

    const drawn = officeAtlas.drawBackground(ctx);
    if (!drawn) {
      ctx.fillStyle = this.isDark ? "#23150b" : "#3a2210";
      ctx.fillRect(0, 0, SCENE_W, SCENE_H);
      ctx.fillStyle = "#b87a42";
      ctx.fillRect(18, 22, SCENE_W - 36, SCENE_H - 44);
    }

    // 暗色模式：窗外暮蓝星夜玻璃位于底图窗格层（主管背后）
    if (this.isDark) {
      ctx.save();
      for (const mgr of MANAGER_OFFICES) {
        ctx.fillStyle = "rgba(18, 34, 68, 0.62)";
        ctx.fillRect(mgr.cx - 34, 34, 68, 42);
        ctx.fillStyle = "rgba(255, 246, 204, 0.85)";
        ctx.fillRect(mgr.cx - 22, 42, 2, 2);
        ctx.fillRect(mgr.cx + 14, 46, 2, 2);
        ctx.fillRect(mgr.cx - 4, 52, 1, 1);
      }
      ctx.restore();
    }

    // 4 间玻璃经理室的雕花木质名牌（对齐 REF-polished-target；未绑定管理者同步灰显 #D8CFC2 / #8A7F72）
    MANAGER_OFFICES.forEach((mgr, idx) => {
      drawManagerPlaque(ctx, mgr.cx, mgr.plaqueY, mgr.name, this.isManagerDisabled(idx));
    });
  }

  /** SPEC §27.2：判定指定索引管理者是否因未绑定账号/鉴权失效而禁用 */
  isManagerDisabled(idx: number): boolean {
    const cfg = MANAGER_OFFICES[idx];
    if (!cfg) return false;
    return isManagerUnboundDisabled(cfg.id, currentManagerBindings.get(cfg.id));
  }

  /** 实时同步管理者绑定状态（无需刷新页面，500ms 内完成视觉灰显、铭牌与键盘无障碍切换） */
  syncManagerBindings(forceRedraw = false): void {
    const list = Array.from(currentManagerBindings.values());
    const sig = buildManagerBindingsSignature(list);
    const changed = forceRedraw || sig !== this.lastBindingSig;
    if (!changed) return;
    this.lastBindingSig = sig;

    MANAGER_OFFICES.forEach((_mgr, idx) => {
      const btn = this.managerHitEls[idx];
      if (!btn) return;
      const disabled = this.isManagerDisabled(idx);
      const hiddenInCity = this.gameMode && this.game.isOutdoors;
      btn.hidden = hiddenInCity;
      btn.classList.toggle("is-disabled", disabled);
      btn.setAttribute("aria-disabled", disabled ? "true" : "false");
      btn.tabIndex = disabled || this.diyMode || hiddenInCity ? -1 : 0;
      btn.dataset.managerBound = disabled ? "false" : "true";
    });

    // 若当前打开的角色卡片对应的管理者刚被解绑，立即关闭卡片
    if (this.cardTarget?.kind === "manager") {
      const openMgrId = this.cardTarget.managerId;
      const idx = MANAGER_OFFICES.findIndex((m) => m.id === openMgrId);
      if (idx >= 0 && this.isManagerDisabled(idx)) {
        closeOfficeCharacterCard();
        this.cardTarget = null;
      }
    }

    this.rebuildBaseLayer();
    this.diyMidDirty = true;
    if (this.hostEl?.isConnected) {
      this.renderFrame(performance.now());
    }
  }

  private syncManagerA11yPositions(): void {
    const scaleX = this.displayW / SCENE_W;
    const scaleY = this.displayH / SCENE_H;
    MANAGER_OFFICES.forEach((mgr, idx) => {
      const btn = this.managerHitEls[idx];
      if (!btn) return;
      const left = Math.round((mgr.cx - 38) * scaleX);
      const top = Math.round((mgr.plaqueY - 12) * scaleY);
      const width = Math.max(16, Math.round(76 * scaleX));
      const height = Math.max(24, Math.round((mgr.deskAnchorY - (mgr.plaqueY - 12) + 8) * scaleY));
      btn.style.left = `${left}px`;
      btn.style.top = `${top}px`;
      btn.style.width = `${width}px`;
      btn.style.height = `${height}px`;
    });
  }

  private collectEmployeeFootprints(): ActorFootprint[] {
    const list: ActorFootprint[] = [];
    for (const agent of currentAgents) {
      const st = agentStates.get(agent.key);
      if (st) list.push({ x: st.x, y: st.y });
    }
    return list;
  }

  // ---------- DIY 装修模式开关与 UI ----------
  get isDiyMode(): boolean {
    return this.diyMode;
  }

  get isGameMode(): boolean {
    return this.gameMode;
  }

  toggleGameMode(force?: boolean): void {
    const next = force !== undefined ? force : !this.gameMode;
    if (next === this.gameMode) return;
    if (next && this.diyMode) this.toggleDiyMode(false);

    this.gameMode = next;
    closeOfficeCharacterCard();
    this.cardTarget = null;
    this.setHovered(null);

    if (this.gameMode) {
      this.game.setAgents(currentAgents);
      this.game.setOfficeNavGrid(this.navGrid);
      this.game.setLayoutItems(this.layoutItems);
      this.game.activate();
      this.showToast("游戏模式：操控 Muse 探索办公室与城市街道（E 进入店铺）");
    } else {
      this.game.deactivate();
      this.showToast("已切回观察模式");
    }

    this.mountRoot.classList.toggle("is-game", this.gameMode);
    this.labelsEl.classList.toggle("is-game-dimmed", this.gameMode);
    this.syncHeaderDiyButton();
    this.syncHeaderGameButton();
    this.syncManagerBindings(true);
    this.renderFrame(performance.now());
  }

  toggleDiyMode(force?: boolean): void {
    const next = force !== undefined ? force : !this.diyMode;
    if (next === this.diyMode) return;
    if (next && this.gameMode) this.toggleGameMode(false);

    this.diyMode = next;
    this.draggingItem = null;
    this.placingItemId = null;
    this.ghostVisible = false;
    this.selectedId = null;

    closeOfficeCharacterCard();
    this.cardTarget = null;

    if (this.diyMode) {
      this.setHovered(null);
      this.diyMidDirty = true;
      this.showToast("已进入 DIY 装修模式（60 FPS）：拖拽移动家具，R / 右键旋转");
    } else {
      saveLayoutToStorage(this.layoutItems);
      this.rebuildNavigation(true);
      this.showToast("布局已保存，A* 寻路已重算（切回 30 FPS）");
    }

    this.diyTopBar.hidden = !this.diyMode;
    this.diyPaletteBar.hidden = !this.diyMode;
    this.mountRoot.classList.toggle("is-diy", this.diyMode);
    this.labelsEl.classList.toggle("is-diy-dimmed", this.diyMode);
    this.syncHeaderDiyButton();
    this.syncDiyToolbarState();
    this.syncManagerBindings(true);
    this.renderFrame(performance.now());
  }

  private showToast(msg: string, durationMs = 2400): void {
    this.diyToastEl.textContent = msg;
    this.diyToastEl.hidden = false;
    this.diyToastEl.classList.add("is-show");
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.diyToastEl.classList.remove("is-show");
      this.diyToastEl.hidden = true;
    }, durationMs);
  }

  private buildDiyUi(): void {
    this.diyTopBar.innerHTML = `
      <div class="office-diy-badge"><span class="office-diy-dot"></span>装修模式 · 60 FPS</div>
      <div class="office-diy-tips">拖动物件吸附网格 · <b>R</b>/右键旋转 · <b>Del</b>删除 · <b>Esc</b>退出</div>
      <div class="office-diy-actions">
        <button type="button" class="office-diy-btn" data-diy-action="rotate" title="旋转选中或手持物件 (R)">↻ 旋转 (R)</button>
        <button type="button" class="office-diy-btn" data-diy-action="delete" title="删除选中装饰物 (Del)">🗑 删除</button>
        <button type="button" class="office-diy-btn is-warn" data-diy-action="reset" title="恢复初始布局并清除本地存档">↺ 恢复默认</button>
        <button type="button" class="office-diy-btn is-primary" data-diy-action="done">✓ 保存退出</button>
      </div>
    `;

    this.diyTopBar.addEventListener("click", (ev) => {
      const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-diy-action]");
      if (!btn) return;
      const action = btn.dataset.diyAction;
      if (action === "rotate") this.rotateActiveOrSelected();
      else if (action === "delete") this.deleteSelected();
      else if (action === "reset") this.resetToDefaultLayout();
      else if (action === "done") this.toggleDiyMode(false);
    });

    // 底部物件栏：展示核心装饰/功能家具的真实图集缩略图
    this.diyPaletteBar.innerHTML = DIY_PALETTE_ITEMS.map((itemId) => {
      const spec = FURNITURE_CATALOG[itemId];
      if (!spec) return "";
      return `
        <button type="button" class="office-diy-chip" data-diy-item="${esc(itemId)}" title="点击后在地图中连续摆放 ${esc(spec.label)}（R 键旋转，Esc 取消）">
          <span class="office-diy-chip-icon" data-thumb-item="${esc(itemId)}"></span>
          <span class="office-diy-chip-name">${esc(spec.label)}</span>
        </button>`;
    }).join("");

    this.diyPaletteBar.addEventListener("click", (ev) => {
      const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-diy-item]");
      if (!btn) return;
      const itemId = btn.dataset.diyItem;
      if (!itemId) return;
      if (this.placingItemId === itemId) {
        this.placingItemId = null;
        this.ghostVisible = false;
      } else {
        this.draggingItem = null;
        this.selectedId = null;
        this.placingItemId = itemId;
        this.ghostRotation = 0;
        this.ghostVisible = false;
        const spec = FURNITURE_CATALOG[itemId];
        this.showToast(`已选中「${spec?.label ?? itemId}」：在地板左键摆放，R/右键旋转，Esc 取消`);
      }
      this.diyMidDirty = true;
      this.syncDiyToolbarState();
    });
  }

  private refreshPaletteThumbnails(): void {
    this.diyPaletteBar.querySelectorAll<HTMLElement>("[data-thumb-item]").forEach((slot) => {
      const itemId = slot.dataset.thumbItem;
      if (!itemId) return;
      const spec = FURNITURE_CATALOG[itemId];
      if (!spec) return;
      const url = officeAtlas.getThumbnailDataUrl("furniture", spec.frameId, 34);
      if (url) {
        slot.style.backgroundImage = `url("${url}")`;
      }
    });
  }

  private syncDiyToolbarState(): void {
    this.diyPaletteBar.querySelectorAll<HTMLButtonElement>("[data-diy-item]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.diyItem === this.placingItemId);
    });
    const delBtn = this.diyTopBar.querySelector<HTMLButtonElement>('[data-diy-action="delete"]');
    if (delBtn) {
      const sel = this.selectedId ? this.layoutItems.find((i) => i.id === this.selectedId) : null;
      const canDel = Boolean(sel && FURNITURE_CATALOG[sel.itemId]?.deletable !== false);
      delBtn.disabled = !canDel;
    }
    const rotBtn = this.diyTopBar.querySelector<HTMLButtonElement>('[data-diy-action="rotate"]');
    if (rotBtn) {
      rotBtn.disabled = !this.draggingItem && !this.placingItemId && !this.selectedId;
    }
  }

  syncHeaderGameButton(): void {
    const btn = document.querySelector<HTMLButtonElement>("[data-office-game-toggle]");
    if (!btn) return;
    btn.classList.toggle("is-active", this.gameMode);
    btn.textContent = this.gameMode ? "✓ 退出游戏" : "🎮 游戏模式";
    btn.setAttribute("aria-pressed", String(this.gameMode));
    btn.disabled = this.diyMode;
  }

  syncHeaderDiyButton(): void {
    const btn = document.querySelector<HTMLButtonElement>("[data-office-diy-toggle]");
    if (!btn) return;
    btn.classList.toggle("is-active", this.diyMode);
    btn.textContent = this.diyMode ? "✓ 完成装修" : "🛠 装修模式";
    btn.setAttribute("aria-pressed", String(this.diyMode));
    btn.disabled = this.gameMode;
  }

  private rotateActiveOrSelected(): void {
    if (!this.diyMode) return;
    const nextRot = (r: RotationDeg): RotationDeg => (((r + 90) % 360) as RotationDeg);

    if (this.draggingItem || this.placingItemId) {
      const itemId = this.draggingItem ? this.draggingItem.itemId : this.placingItemId!;
      this.ghostRotation = nextRot(this.ghostRotation);
      this.ghostValid = canPlaceFurniture(
        this.layoutItems,
        itemId,
        this.ghostGridX,
        this.ghostGridY,
        this.ghostRotation,
        this.draggingItem?.id,
      );
      this.renderFrame(performance.now());
      return;
    }

    if (this.selectedId) {
      const item = this.layoutItems.find((i) => i.id === this.selectedId);
      if (!item) return;
      const candRot = nextRot(item.rotation);
      if (canPlaceFurniture(this.layoutItems, item.itemId, item.gridX, item.gridY, candRot, item.id)) {
        item.rotation = candRot;
        this.triggerBounce(item.id);
        this.diyMidDirty = true;
        saveLayoutToStorage(this.layoutItems);
        this.renderFrame(performance.now());
      } else {
        this.showToast("当前位置旋转后会碰撞墙体或家具，先拖至空旷处再按 R");
      }
    }
  }

  private deleteSelected(): void {
    if (!this.diyMode || !this.selectedId) return;
    const idx = this.layoutItems.findIndex((i) => i.id === this.selectedId);
    if (idx < 0) return;
    const item = this.layoutItems[idx];
    const spec = FURNITURE_CATALOG[item.itemId];
    if (spec?.deletable === false || typeof item.seatIndex === "number") {
      this.showToast("21 个核心工位不可删除，可直接拖动位置或按 R 切换朝向");
      return;
    }
    this.layoutItems.splice(idx, 1);
    this.selectedId = null;
    this.diyMidDirty = true;
    saveLayoutToStorage(this.layoutItems);
    this.syncDiyToolbarState();
    this.renderFrame(performance.now());
    this.showToast(`已移除「${spec?.label ?? item.itemId}」`);
  }

  private resetToDefaultLayout(): void {
    this.layoutItems = resetLayoutStorage();
    this.draggingItem = null;
    this.placingItemId = null;
    this.selectedId = null;
    this.ghostVisible = false;
    this.diyMidDirty = true;
    this.rebuildNavigation(true);
    this.syncDiyToolbarState();
    this.renderFrame(performance.now());
    this.showToast("已一键恢复默认星露谷办公室布局");
  }

  private triggerBounce(id: string): void {
    this.bounceById.set(id, { startAt: performance.now(), dur: 190 });
  }

  private getBounceScale(id: string, now: number): [number, number] {
    const b = this.bounceById.get(id);
    if (!b) return [1, 1];
    const t = (now - b.startAt) / b.dur;
    if (t >= 1) {
      this.bounceById.delete(id);
      return [1, 1];
    }
    // 放下瞬间 1–2px 弹性 Squash & Stretch（SPEC §10.3）
    const env = Math.sin(t * Math.PI) * (1 - t * 0.45);
    return [1 + env * 0.08, 1 - env * 0.09];
  }

  // ---------- 坐标拾取 ----------
  private clientToScene(clientX: number, clientY: number): [number, number] | null {
    const rect = this.displayCanvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const sx = ((clientX - rect.left) / rect.width) * SCENE_W;
    const sy = ((clientY - rect.top) / rect.height) * SCENE_H;
    if (sx < 0 || sx > SCENE_W || sy < 0 || sy > SCENE_H) return null;
    return [sx, sy];
  }

  private pickManagerAt(sx: number, sy: number): number | null {
    if (this.gameMode && this.game.isOutdoors) return null;
    let bestIdx: number | null = null;
    let bestScore = Infinity;
    MANAGER_OFFICES.forEach((mgr, idx) => {
      // 1. 管理者精灵与工位区域命中
      const cx = mgr.deskAnchorX;
      const cy = mgr.deskAnchorY - 22;
      const dx = Math.abs(sx - cx);
      const dy = Math.abs(sy - cy);
      if (dx <= 30 && dy <= 34) {
        const score = dx + dy;
        if (score < bestScore) {
          bestScore = score;
          bestIdx = idx;
        }
      }
      // 2. 头顶雕花铭牌区域命中（SPEC §27.2：点击精灵或铭牌均受禁用判定管控）
      const pdx = Math.abs(sx - mgr.cx);
      const pdy = Math.abs(sy - mgr.plaqueY);
      if (pdx <= 38 && pdy <= 13) {
        const score = pdx + pdy;
        if (score < bestScore) {
          bestScore = score;
          bestIdx = idx;
        }
      }
    });
    return bestIdx;
  }

  private sceneToStagePx(sx: number, sy: number): { x: number; y: number } {
    const scaleX = this.displayW / SCENE_W;
    const scaleY = this.displayH / SCENE_H;
    return { x: sx * scaleX, y: sy * scaleY };
  }

  private getAccountHeadScene(agentKey: string): { x: number; y: number } | null {
    const st = agentStates.get(agentKey);
    if (!st) return null;
    const seat = this.seats[st.seatIdx];
    const atDesk = st.mode === "work" || st.mode === "desk-idle";
    let anchorY = st.y - 40;
    if (atDesk && seat) {
      anchorY = seat.side === "north" ? st.y - 30 : st.y + 6;
    }
    return { x: st.x, y: anchorY };
  }

  private getManagerHeadScene(idx: number): { x: number; y: number } | null {
    const cfg = MANAGER_OFFICES[idx];
    if (!cfg) return null;
    return { x: cfg.cx, y: cfg.deskAnchorY - 42 };
  }

  private buildCardTargetForAgent(agent: OfficeAgentInput): OfficeCharacterCardTarget {
    const st = agentStates.get(agent.key);
    const avatarUrl = st ? buildAccountAvatarUrl(st.archetype) : undefined;
    return {
      kind: "account",
      key: agent.key,
      providerId: agent.providerId,
      uuid: agent.uuid,
      name: agent.name,
      providerName: agent.providerName,
      presence: agent.presence,
      presenceLabel: agent.presenceLabel,
      taskText: resolveOfficeAgentTaskText(agent.key, agent),
      avatarUrl,
    };
  }

  private buildCardTargetForManager(idx: number): OfficeCharacterCardTarget {
    const cfg = MANAGER_OFFICES[idx];
    const mState = this.managers[idx];
    const signature = mState?.mode === "signature";
    const binding = currentManagerBindings.get(cfg.id);
    const presence: OfficePresence = binding?.presence ?? "online";
    const presenceLabel =
      binding?.presenceLabel ?? (presence === "offline" ? "离线" : "在线");
    return {
      kind: "manager",
      managerId: managerIdFromIndex(idx),
      name: cfg.name,
      taskText: managerTaskText(idx, signature),
      presence,
      presenceLabel,
      avatarUrl: buildManagerAvatarUrl(cfg.atlasPrefix),
    };
  }

  private showCharacterCard(target: OfficeCharacterCardTarget, headScene: { x: number; y: number }): void {
    const anchor = this.sceneToStagePx(headScene.x, headScene.y);
    this.cardTarget = target;
    openOfficeCharacterCard(target, anchor);
  }

  private syncCharacterCardPosition(): void {
    if (!isOfficeCharacterCardOpen()) {
      this.cardTarget = null;
      return;
    }
    if (!this.cardTarget) return;
    let headScene: { x: number; y: number } | null = null;
    if (this.cardTarget.kind === "manager") {
      const mgrTarget = this.cardTarget;
      const idx = MANAGER_OFFICES.findIndex((m) => m.id === mgrTarget.managerId);
      headScene = idx >= 0 ? this.getManagerHeadScene(idx) : null;
    } else {
      headScene = this.getAccountHeadScene(this.cardTarget.key);
    }
    if (!headScene) return;
    repositionOfficeCharacterCard(this.cardTarget, this.sceneToStagePx(headScene.x, headScene.y));
  }

  private pickAgentAt(sx: number, sy: number): string | null {
    if (this.gameMode && this.game.isOutdoors) return null; // 室外地图坐标系不同，办公室员工不可被点选
    let bestKey: string | null = null;
    let bestScore = Infinity;

    for (const agent of currentAgents) {
      const st = agentStates.get(agent.key);
      if (!st) continue;
      const cx = st.x;
      const cy = st.y - 18;
      const dx = Math.abs(sx - cx);
      const dy = Math.abs(sy - cy);
      if (dx <= 18 && dy <= 24) {
        const score = dx + dy - st.y * 0.01;
        if (score < bestScore) {
          bestScore = score;
          bestKey = agent.key;
        }
      }
    }
    return bestKey;
  }

  private pickFurnitureAt(sx: number, sy: number): PlacedFurniture | null {
    // 优先拾取地面层（floor）最靠前物件，其次墙饰，最后地毯（rug）
    const layerRank = { floor: 3, wall: 2, rug: 1 } as const;
    let best: PlacedFurniture | null = null;
    let bestRank = -1;
    let bestBottom = -Infinity;

    for (const item of this.layoutItems) {
      const spec = FURNITURE_CATALOG[item.itemId];
      if (!spec) continue;
      const { w, h } = getEffectiveDimensions(item.itemId, item.rotation);
      const x0 = item.gridX * TILE_SIZE;
      const y0 = item.gridY * TILE_SIZE;
      const x1 = x0 + w * TILE_SIZE;
      const y1 = y0 + h * TILE_SIZE;
      // 精灵视觉高度略高于网格底框，顶部放宽 12px 命中区手感更自然
      if (sx >= x0 - 4 && sx <= x1 + 4 && sy >= y0 - 12 && sy <= y1 + 4) {
        const rank = layerRank[spec.layer];
        if (rank > bestRank || (rank === bestRank && y1 >= bestBottom)) {
          best = item;
          bestRank = rank;
          bestBottom = y1;
        }
      }
    }
    return best;
  }

  private updateGhostFromScene(sx: number, sy: number): void {
    const itemId = this.draggingItem ? this.draggingItem.itemId : this.placingItemId;
    if (!itemId) return;
    const { w, h } = getEffectiveDimensions(itemId, this.ghostRotation);
    const gx = this.draggingItem
      ? Math.round(sx / TILE_SIZE - this.dragOffsetTiles.x)
      : Math.floor(sx / TILE_SIZE - w / 2 + 0.5);
    const gy = this.draggingItem
      ? Math.round(sy / TILE_SIZE - this.dragOffsetTiles.y)
      : Math.floor(sy / TILE_SIZE - h / 2 + 0.5);

    this.ghostGridX = clamp(gx, 0, GRID_COLS - w);
    this.ghostGridY = clamp(gy, 0, GRID_ROWS - h);
    this.ghostVisible = true;
    this.ghostValid = canPlaceFurniture(
      this.layoutItems,
      itemId,
      this.ghostGridX,
      this.ghostGridY,
      this.ghostRotation,
      this.draggingItem?.id,
    );
  }

  // ---------- 事件绑定（观察模式切号 + DIY 丝滑拖拽/旋转/键盘） ----------
  private bindEvents(): void {
    const canvas = this.displayCanvas;

    canvas.addEventListener("contextmenu", (ev) => {
      if (!this.diyMode) return;
      ev.preventDefault();
      // 右键快捷旋转（SPEC §10.3）
      this.rotateActiveOrSelected();
    });

    canvas.addEventListener("pointermove", (ev) => {
      const pt = this.clientToScene(ev.clientX, ev.clientY);
      if (!pt) {
        if (!this.diyMode) {
          this.setHovered(null);
          this.game.setHoveredDoor(null);
        } else {
          this.ghostVisible = false;
        }
        return;
      }

      if (this.diyMode) {
        this.game.setHoveredDoor(null);
        if (this.draggingItem || this.placingItemId) {
          this.updateGhostFromScene(pt[0], pt[1]);
          canvas.style.cursor = this.ghostValid ? "grabbing" : "not-allowed";
        } else {
          const hit = this.pickFurnitureAt(pt[0], pt[1]);
          canvas.style.cursor = hit ? "grab" : "default";
        }
        return;
      }

      if (this.gameMode) {
        const hitDoor = this.game.pickDoorAt(pt[0], pt[1]);
        this.game.setHoveredDoor(hitDoor ? hitDoor.spec.id : null);
        if (hitDoor) {
          canvas.style.cursor = "pointer";
          return;
        }
        const hitMgr = this.pickManagerAt(pt[0], pt[1]);
        if (hitMgr !== null && !(hitMgr === 1 && this.game.player.scene === "office")) {
          canvas.style.cursor = this.isManagerDisabled(hitMgr) ? "not-allowed" : "pointer";
          return;
        }
        if (this.game.isStreetShopAt(pt[0], pt[1])) {
          canvas.style.cursor = "pointer";
          return;
        }
        const hitAgent = this.pickAgentAt(pt[0], pt[1]);
        canvas.style.cursor = hitAgent ? "pointer" : "crosshair";
        return;
      }

      const hitAgent = this.pickAgentAt(pt[0], pt[1]);
      if (hitAgent) {
        this.game.setHoveredDoor(null);
        this.setHovered(hitAgent);
        canvas.style.cursor = "pointer";
        return;
      }
      this.setHovered(null);

      const hitMgr = this.pickManagerAt(pt[0], pt[1]);
      if (hitMgr !== null) {
        this.game.setHoveredDoor(null);
        canvas.style.cursor = this.isManagerDisabled(hitMgr) ? "not-allowed" : "pointer";
        return;
      }

      const hitDoor = this.game.pickDoorAt(pt[0], pt[1]);
      this.game.setHoveredDoor(hitDoor ? hitDoor.spec.id : null);
      canvas.style.cursor = hitDoor ? "pointer" : "";
    });

    canvas.addEventListener("pointerleave", () => {
      if (this.diyMode) {
        if (!this.draggingItem) this.ghostVisible = false;
      } else {
        this.setHovered(null);
        this.game.setHoveredDoor(null);
        canvas.style.cursor = "";
      }
    });

    canvas.addEventListener("pointerdown", (ev) => {
      this.pointerDownPos.x = ev.clientX;
      this.pointerDownPos.y = ev.clientY;
      if (ev.button !== 0) return;

      const pt = this.clientToScene(ev.clientX, ev.clientY);
      if (!pt) return;

      if (this.diyMode) {
        // 连续摆放新物件模式
        if (this.placingItemId) {
          this.updateGhostFromScene(pt[0], pt[1]);
          if (this.ghostValid) {
            const newId = `diy-${this.placingItemId}-${Date.now().toString(36)}-${this.nextCustomSeq++}`;
            const placed: PlacedFurniture = {
              id: newId,
              itemId: this.placingItemId,
              gridX: this.ghostGridX,
              gridY: this.ghostGridY,
              rotation: this.ghostRotation,
            };
            this.layoutItems.push(placed);
            this.selectedId = newId;
            this.triggerBounce(newId);
            this.diyMidDirty = true;
            saveLayoutToStorage(this.layoutItems);
            this.syncDiyToolbarState();
            // 立即刷新当前位置的连续摆放碰撞判定
            this.ghostValid = canPlaceFurniture(
              this.layoutItems,
              this.placingItemId,
              this.ghostGridX,
              this.ghostGridY,
              this.ghostRotation,
            );
          } else {
            this.showToast("此处与墙体或已有家具重叠，无法放置");
          }
          return;
        }

        // 拾取已有家具开始拖动
        const hit = this.pickFurnitureAt(pt[0], pt[1]);
        if (hit) {
          this.selectedId = hit.id;
          this.draggingItem = hit;
          this.ghostRotation = hit.rotation;
          this.ghostGridX = hit.gridX;
          this.ghostGridY = hit.gridY;
          this.dragOffsetTiles = {
            x: pt[0] / TILE_SIZE - hit.gridX,
            y: pt[1] / TILE_SIZE - hit.gridY,
          };
          this.ghostVisible = true;
          this.ghostValid = true;
          this.diyMidDirty = true;
          this.syncDiyToolbarState();
          canvas.setPointerCapture?.(ev.pointerId);
          canvas.style.cursor = "grabbing";
        } else {
          this.selectedId = null;
          this.diyMidDirty = true;
          this.syncDiyToolbarState();
        }
      }
    });

    canvas.addEventListener("pointerup", (ev) => {
      if (ev.button !== 0) return;

      if (this.diyMode) {
        if (this.draggingItem) {
          const item = this.draggingItem;
          const pt = this.clientToScene(ev.clientX, ev.clientY);
          if (pt) this.updateGhostFromScene(pt[0], pt[1]);

          if (this.ghostValid) {
            const moved =
              item.gridX !== this.ghostGridX ||
              item.gridY !== this.ghostGridY ||
              item.rotation !== this.ghostRotation;
            item.gridX = this.ghostGridX;
            item.gridY = this.ghostGridY;
            item.rotation = this.ghostRotation;
            if (moved) {
              this.triggerBounce(item.id);
              saveLayoutToStorage(this.layoutItems);
            }
          } else {
            this.showToast("目标格不可放置，已自动弹回原位");
          }
          this.draggingItem = null;
          this.ghostVisible = false;
          this.diyMidDirty = true;
          canvas.style.cursor = "grab";
          canvas.releasePointerCapture?.(ev.pointerId);
          this.syncDiyToolbarState();
        }
        return;
      }

      if (Math.hypot(ev.clientX - this.pointerDownPos.x, ev.clientY - this.pointerDownPos.y) > 8) {
        return;
      }
      const pt = this.clientToScene(ev.clientX, ev.clientY);
      if (!pt) return;

      // 游戏模式：门点击手动开关 / 角色卡片（未绑定管理者零副作用）/ 点击地面 A* 移动
      if (this.gameMode) {
        const hitDoor = this.game.pickDoorAt(pt[0], pt[1]);
        if (hitDoor) {
          this.game.toggleDoorManual(
            hitDoor.spec.id,
            performance.now(),
            this.collectEmployeeFootprints(),
          );
          return;
        }
        const hitKey = this.pickAgentAt(pt[0], pt[1]);
        const hitMgr = hitKey ? null : this.pickManagerAt(pt[0], pt[1]);
        if (hitKey) {
          const agent = currentAgents.find((a) => a.key === hitKey);
          const head = agent ? this.getAccountHeadScene(hitKey) : null;
          if (agent && head) this.showCharacterCard(this.buildCardTargetForAgent(agent), head);
          return;
        }
        if (hitMgr !== null && hitMgr !== 1) {
          // SPEC §27.2：未绑定管理者点击完全无反应（不弹卡片、不走动、不弹 Toast、不发请求）
          if (this.isManagerDisabled(hitMgr)) return;
          const head = this.getManagerHeadScene(hitMgr);
          if (head) this.showCharacterCard(this.buildCardTargetForManager(hitMgr), head);
          return;
        }
        this.game.handleSceneClick(
          pt[0],
          pt[1],
          this.reducedMotion,
          this.collectEmployeeFootprints(),
        );
        return;
      }

      // 观察模式：点击小人弹出角色卡片（SPEC §24）；未绑定管理者零副作用（SPEC §27.2）；点击门格手动开关门（SPEC §27.3）
      const hitKey = this.pickAgentAt(pt[0], pt[1]);
      const hitMgr = hitKey ? null : this.pickManagerAt(pt[0], pt[1]);
      if (hitKey) {
        const agent = currentAgents.find((a) => a.key === hitKey);
        const head = agent ? this.getAccountHeadScene(hitKey) : null;
        if (agent && head) this.showCharacterCard(this.buildCardTargetForAgent(agent), head);
        return;
      }
      if (hitMgr !== null) {
        if (this.isManagerDisabled(hitMgr)) return;
        const head = this.getManagerHeadScene(hitMgr);
        if (head) this.showCharacterCard(this.buildCardTargetForManager(hitMgr), head);
        return;
      }
      const hitDoor = this.game.pickDoorAt(pt[0], pt[1]);
      if (hitDoor) {
        this.game.toggleDoorManual(
          hitDoor.spec.id,
          performance.now(),
          this.collectEmployeeFootprints(),
        );
        return;
      }
      if (isOfficeCharacterCardOpen()) {
        closeOfficeCharacterCard();
        this.cardTarget = null;
      }

      // 彩蛋：点休息区橘猫窝冒小红心
      const catBed = this.layoutItems.find((i) => i.itemId === "cat_bed");
      if (catBed) {
        const anchor = getFurnitureAnchor(catBed);
        if (Math.hypot(pt[0] - anchor.x, pt[1] - (anchor.y - 12)) <= 24) {
          this.catHeartUntil = performance.now() + 2400;
        }
      }
    });

    // 键盘快捷键（R 旋转 / Delete 删除 / Esc 取消或退出装修模式）
    window.addEventListener("keydown", (ev) => {
      if (!this.diyMode || !this.hostEl?.isConnected) return;
      const target = ev.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      if (ev.key === "r" || ev.key === "R") {
        ev.preventDefault();
        this.rotateActiveOrSelected();
      } else if (ev.key === "Delete" || ev.key === "Backspace") {
        if (this.selectedId) {
          ev.preventDefault();
          this.deleteSelected();
        }
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        if (this.draggingItem) {
          this.draggingItem = null;
          this.ghostVisible = false;
          this.diyMidDirty = true;
        } else if (this.placingItemId) {
          this.placingItemId = null;
          this.ghostVisible = false;
          this.syncDiyToolbarState();
        } else {
          this.toggleDiyMode(false);
        }
      }
    });

    // SPEC §28.5：游戏模式下在街道按 E 触发店铺事件（输入框内不响应；长按不重复触发）
    window.addEventListener("keydown", (ev) => {
      if (!this.gameMode || this.diyMode || !this.hostEl?.isConnected) return;
      if (ev.key !== "e" && ev.key !== "E") return;
      if (ev.repeat || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      const target = ev.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      if (this.game.player.scene !== "street") return;
      ev.preventDefault();
      this.game.pressInteract(performance.now());
    });

    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (mq) {
      this.reducedMotion = mq.matches;
      mq.addEventListener?.("change", (e) => {
        this.reducedMotion = e.matches;
        if (this.reducedMotion) {
          const now = performance.now();
          for (const st of agentStates.values()) this.seatAgentDirectly(st, now);
          this.renderFrame(now);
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

  private setHovered(key: string | null): void {
    if (this.hoveredKey === key) return;
    this.hoveredKey = key;
    if (!this.diyMode) {
      this.displayCanvas.style.cursor = key ? "pointer" : "";
    }
    for (const agent of currentAgents) {
      const nodes = this.labels.get(agent.key);
      if (nodes) updateAgentPlate(nodes, agent, this.hoveredKey === agent.key);
    }
  }

  private applyTheme(isDark: boolean): void {
    this.isDark = isDark;
    this.mountRoot.classList.toggle("is-dark", isDark);
    this.rebuildBaseLayer();
    this.diyMidDirty = true;
    this.renderFrame(performance.now());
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
    this.refreshPaletteThumbnails();
    this.syncHeaderDiyButton();
    this.syncHeaderGameButton();
    this.syncManagerBindings(true);
    this.resize();
    this.syncAgents();
    this.renderFrame(performance.now());
    this.startLoop();
  }

  resize(): void {
    if (!this.hostEl) return;
    const rect = this.hostEl.getBoundingClientRect();
    const availW = Math.max(1, Math.floor(rect.width));
    const availH = Math.max(1, Math.floor(rect.height));

    const fit = Math.min(availW / SCENE_W, availH / SCENE_H);
    const targetW = Math.max(1, Math.round(SCENE_W * fit));
    const targetH = Math.max(1, Math.round(SCENE_H * fit));

    this.displayW = targetW;
    this.displayH = targetH;
    this.stageBox.style.width = `${targetW}px`;
    this.stageBox.style.height = `${targetH}px`;
    this.syncManagerA11yPositions();
    this.syncLabelPositions();
  }

  // ---------- 员工状态机方法（绑定动态 DerivedSeat & DerivedPoi） ----------
  private setAgentBubble(st: AgentState, text: string, now: number, durMs = 4400): void {
    st.bubble = text;
    st.bubbleUntil = text ? now + durMs : 0;
  }

  private releasePoi(st: AgentState): void {
    if (st.poiId && poiOccupants.get(st.poiId) === st.key) {
      poiOccupants.delete(st.poiId);
    }
    st.poiId = null;
    st.targetPoi = null;
  }

  private clearEgg(st: AgentState, now: number, scheduleNext = true): void {
    st.egg = null;
    if (scheduleNext) {
      st.eggNextAt = now + rand(EGG_COOLDOWN_RANGE[0], EGG_COOLDOWN_RANGE[1]);
    }
  }

  private countActiveEggs(): number {
    let n = 0;
    for (const st of agentStates.values()) {
      if (st.egg !== null) n++;
    }
    return n;
  }

  private seatAgentDirectly(st: AgentState, now: number): void {
    this.releasePoi(st);
    this.clearEgg(st, now, false);
    const seat = this.seats[st.seatIdx] ?? this.seats[0];
    if (!seat) return;
    st.x = seat.seatX;
    st.y = seat.seatY;
    st.facing = seat.facing;
    st.speed = 0;
    st.stridePhase = 0;
    st.frameIndex = 0;
    st.path = [];
    st.transAtDesk = false;
    st.carryingPapers = false;
    st.returningHome = false;
    st.mode = "work";
    st.chairSwayStartAt = 0;
    st.chairSwayEndAt = 0;
    st.chairSwayNextAt = now + rand(SIT_TIMING_MS.swayIntervalMin, SIT_TIMING_MS.swayIntervalMax);
    if (st.presence === "offline") {
      this.setAgentBubble(st, Math.random() < 0.55 ? "Zzz" : "", now, rand(3600, 6200));
      st.until = now + rand(7000, 14000);
    } else {
      this.setAgentBubble(st, "", now);
      st.until = now + (st.active ? rand(18000, 32000) : rand(8000, 22000));
    }
  }

  private placeAtPoi(st: AgentState, poi: DerivedPoi, now: number): void {
    this.releasePoi(st);
    this.clearEgg(st, now, false);
    poiOccupants.set(poi.id, st.key);
    st.poiId = poi.id;
    st.targetPoi = poi;
    st.x = poi.x;
    st.y = poi.y;
    st.facing = poi.facing;
    st.speed = 0;
    st.path = [];
    st.carryingPapers = false;
    st.returningHome = false;
    st.mode = "away";
    st.awayAction = poi.action;
    this.setAgentBubble(st, pick(poi.bubbles), now, rand(4200, 7400));
    st.until = now + rand(poi.dur[0], poi.dur[1]);
  }

  private beginTransition(
    st: AgentState,
    mode: "standup" | "sitdown",
    toX: number,
    toY: number,
    toFacing: FacingDir,
    atDesk = false,
  ): void {
    st.mode = mode;
    st.transT = 0;
    st.transAtDesk = atDesk;
    st.transDur = atDesk
      ? (mode === "sitdown" ? DESK_SIT_DOWN_DUR : DESK_STAND_UP_DUR)
      : SIT_TRANS_DUR;
    st.speed = 0;
    st.transFromX = st.x;
    st.transFromY = st.y;
    st.transToX = toX;
    st.transToY = toY;
    st.transToFacing = toFacing;
    st.stridePhase = 0;
    st.frameIndex = 0;
    st.pendingFacing = null;
    st.chairSwayStartAt = 0;
    st.chairSwayEndAt = 0;
  }

  private updateWalkFacing(st: AgentState, dx: number, dy: number, dist: number, now: number): void {
    if (dist < 0.001 || st.speed < 0.5) return;
    const candidate: FacingDir =
      Math.abs(dx) > Math.abs(dy) ? (dx >= 0 ? "right" : "left") : dy >= 0 ? "down" : "up";
    if (candidate === st.facing) {
      st.pendingFacing = null;
      return;
    }
    // §23.1：|vx|-|vy| 换算为路径分量差 × speed，优势须 > 0.15*speed 且持续达标再切换
    const dom = (Math.abs(Math.abs(dx) - Math.abs(dy)) / dist) * st.speed;
    if (dom <= FACING_DOM_RATIO * st.speed) {
      st.pendingFacing = null;
      return;
    }
    if (st.pendingFacing !== candidate) {
      st.pendingFacing = candidate;
      st.pendingFacingAt = now;
      return;
    }
    if (now - st.pendingFacingAt >= FACING_DEBOUNCE_MS) {
      st.facing = candidate;
      st.pendingFacing = null;
    }
  }

  private claimFreePoi(st: AgentState): DerivedPoi | null {
    const free = this.pois.filter((p) => !poiOccupants.has(p.id));
    if (!free.length) return null;
    const weightOf = (p: DerivedPoi) =>
      st.presence === "low" ? p.weightLow : st.presence === "limited" ? p.weightLimited : p.weightOnline;

    let sum = 0;
    for (const p of free) sum += weightOf(p);
    let r = Math.random() * sum;
    for (const p of free) {
      r -= weightOf(p);
      if (r <= 0) {
        poiOccupants.set(p.id, st.key);
        st.poiId = p.id;
        st.targetPoi = p;
        return p;
      }
    }
    const fb = free[0];
    poiOccupants.set(fb.id, st.key);
    st.poiId = fb.id;
    st.targetPoi = fb;
    return fb;
  }

  private startWalkToPoi(st: AgentState, poi: DerivedPoi, now: number): void {
    const goalX = poi.approach ? poi.approach[0] : poi.x;
    const goalY = poi.approach ? poi.approach[1] : poi.y;
    const path = findNavPath(this.navGrid, st.x, st.y, goalX, goalY);
    if (!path) {
      // 通道被家具堵死：原地安全回座并冒提示，不穿墙不卡死
      this.seatAgentDirectly(st, now);
      this.setAgentBubble(st, "过不去呀?", now, 2800);
      return;
    }
    st.carryingPapers = false;
    st.path = path;
    st.returningHome = false;
    st.mode = "walk";
  }

  private startWalkHome(st: AgentState, now: number): void {
    const seat = this.seats[st.seatIdx] ?? this.seats[0];
    if (!seat) return;
    const fromPrint = st.targetPoi?.zone === "print";
    const fromX = st.targetPoi?.approach ? st.targetPoi.approach[0] : st.x;
    const fromY = st.targetPoi?.approach ? st.targetPoi.approach[1] : st.y;
    this.releasePoi(st);
    const path = findNavPath(this.navGrid, fromX, fromY, seat.standX, seat.standY);
    if (!path) {
      this.seatAgentDirectly(st, now);
      return;
    }
    st.carryingPapers = fromPrint;
    if (fromPrint) {
      this.setAgentBubble(st, pick(["搬回文件", "刚打好的资料"]), now, 4200);
    }
    st.path = path;
    st.returningHome = true;
    st.mode = "walk";
  }

  private tryStartEasterEgg(st: AgentState, now: number): boolean {
    if (st.egg !== null || st.presence === "offline") return false;
    if (st.mode !== "work" && st.mode !== "desk-idle") return false;
    if (now < st.eggNextAt || now < globalEggCooldownUntil) return false;
    if (this.countActiveEggs() >= EGG_MAX_CONCURRENT) return false;

    const isLimited = st.presence === "limited";
    const isLow = st.presence === "low";
    const inIdle = st.mode === "desk-idle";
    const prob = inIdle
      ? (isLimited ? 0.76 : isLow ? 0.58 : 0.50)
      : (isLimited ? 0.38 : isLow ? 0.24 : 0.18);

    if (Math.random() >= prob) {
      st.eggNextAt = now + rand(EGG_RETRY_RANGE[0], EGG_RETRY_RANGE[1]);
      return false;
    }

    const candidates: Array<{ kind: EggKind; weight: number }> = [
      { kind: "snack", weight: isLimited ? 3.2 : 1.6 },
      { kind: "spin", weight: isLimited ? 2.2 : 1.5 },
      { kind: "yawn", weight: isLow ? 2.8 : 1.6 },
      { kind: "peek", weight: 1.4 },
    ];

    let total = 0;
    for (const c of candidates) total += c.weight;
    let r = Math.random() * total;
    let chosen: EggKind = "snack";
    for (const c of candidates) {
      r -= c.weight;
      if (r <= 0) {
        chosen = c.kind;
        break;
      }
    }

    const dur =
      chosen === "snack"
        ? rand(4800, 7200)
        : chosen === "spin"
          ? rand(4200, 5800)
          : chosen === "yawn"
            ? rand(3200, 4400)
            : rand(3200, 4200);
    const bubble =
      chosen === "snack"
        ? pick(["咔嚓咔嚓", "吃点零食"])
        : chosen === "spin"
          ? "转一圈~"
          : chosen === "yawn"
            ? pick(["哈——欠", "有点困"])
            : "悄悄看一眼";

    st.egg = chosen;
    st.eggStartAt = now;
    st.eggEndAt = now + dur;
    st.eggDir = Math.random() < 0.5 ? 1 : -1;
    st.until = Math.max(st.until, st.eggEndAt + rand(1800, 4000));
    this.setAgentBubble(st, bubble, now, Math.max(2400, dur - 200));
    globalEggCooldownUntil = now + rand(EGG_GLOBAL_GAP_RANGE[0], EGG_GLOBAL_GAP_RANGE[1]);
    return true;
  }

  private scheduleNextBehavior(st: AgentState, now: number): void {
    if (st.presence === "offline") {
      st.mode = "work";
      this.setAgentBubble(st, Math.random() < 0.6 ? "Zzz" : "", now, rand(3600, 5800));
      st.until = now + rand(7000, 14000);
      return;
    }

    const isLimited = st.presence === "limited";
    const isLow = st.presence === "low";
    const roll = Math.random();
    const walkProb = isLow ? 0.48 : isLimited ? 0.36 : 0.22;
    const idleProb = isLow ? 0.78 : isLimited ? 0.74 : 0.38;

    if (roll < walkProb) {
      const poi = this.claimFreePoi(st);
      if (poi) {
        const seat = this.seats[st.seatIdx];
        if (seat) {
          const outFacing: FacingDir = seat.side === "north" ? "up" : "down";
          this.setAgentBubble(st, "", now);
          this.beginTransition(st, "standup", seat.standX, seat.standY, outFacing, true);
          return;
        }
      }
    }

    if (roll < idleProb) {
      st.mode = "desk-idle";
      const kinds: DeskIdleKind[] = isLow
        ? ["desk-coffee", "desk-coffee", "daydream", "desk-stretch"]
        : isLimited
          ? ["phone", "phone", "daydream", "desk-coffee", "desk-stretch"]
          : ["desk-coffee", "desk-stretch", "phone", "daydream"];
      st.deskIdle = pick(kinds);
      const bubbleMap: Record<DeskIdleKind, string[]> = {
        phone: ["摸鱼中", "刷会儿消息"],
        "desk-coffee": isLow ? ["咖啡续命", "电量告急"] : ["喝口热茶", "咖啡时间"],
        "desk-stretch": ["伸个懒腰", "活动一下"],
        daydream: ["发呆中", "思考中···"],
      };
      this.setAgentBubble(st, pick(bubbleMap[st.deskIdle]), now, rand(3400, 5400));
      st.until = now + rand(4800, 9200);
      return;
    }

    st.mode = "work";
    if (Math.random() < 0.22) {
      this.setAgentBubble(st, st.active ? "随时待命" : pick(["写代码中", "整理文档", "Debug中"]), now, rand(2600, 4200));
    } else {
      this.setAgentBubble(st, "", now);
    }
    st.until = now + (st.active ? rand(18000, 32000) : rand(9000, 22000));
  }

  private ensureAgentState(agent: OfficeAgentInput, idx: number, now: number): AgentState {
    const seatIdx = this.seats.length > 0 ? idx % this.seats.length : 0;
    const seat = this.seats[seatIdx];
    const existing = agentStates.get(agent.key);

    if (existing) {
      if (existing.pendingFacing === undefined) {
        existing.pendingFacing = null;
        existing.pendingFacingAt = 0;
      }
      if (!existing.variant) {
        existing.variant = resolveEmployeeVariant(agent.key);
      }
      if (existing.frameIndex === undefined) {
        existing.frameIndex = 0;
      }
      if (existing.transDur === undefined) {
        existing.transDur = SIT_TRANS_DUR;
        existing.transAtDesk = false;
      }
      if (existing.chairSwayNextAt === undefined) {
        existing.chairSwayStartAt = 0;
        existing.chairSwayEndAt = 0;
        existing.chairSwayNextAt = now + rand(SIT_TIMING_MS.swayIntervalMin, SIT_TIMING_MS.swayIntervalMax);
      }
      const prevPresence = existing.presence;
      existing.presence = agent.presence;
      existing.active = agent.active;
      if (existing.seatIdx !== seatIdx) {
        existing.seatIdx = seatIdx;
        this.seatAgentDirectly(existing, now);
      } else if (agent.presence === "offline" && prevPresence !== "offline") {
        this.seatAgentDirectly(existing, now);
      } else if (prevPresence === "offline" && agent.presence !== "offline") {
        this.seatAgentDirectly(existing, now);
      }
      return existing;
    }

    const h = hashKey(agent.key, 19);
    const sx = seat?.seatX ?? 200;
    const sy = seat?.seatY ?? 300;
    const facing = seat?.facing ?? "down";

    const st: AgentState = {
      key: agent.key,
      seatIdx,
      archetype: h % 4,
      variant: resolveEmployeeVariant(agent.key),
      x: sx,
      y: sy,
      facing,
      speed: 0,
      maxSpeed: WALK_SPEED_PX,
      stridePhase: 0,
      frameIndex: 0,
      pendingFacing: null,
      pendingFacingAt: 0,
      mode: "work",
      deskIdle: "desk-coffee",
      awayAction: "coffee",
      carryingPapers: false,
      poiId: null,
      targetPoi: null,
      returningHome: false,
      path: [],
      transT: 0,
      transDur: SIT_TRANS_DUR,
      transAtDesk: false,
      transFromX: sx,
      transFromY: sy,
      transToX: sx,
      transToY: sy,
      transToFacing: facing,
      until: now + rand(6500, 18000),
      bubble: agent.presence === "offline" ? "Zzz" : "",
      bubbleUntil: agent.presence === "offline" ? now + rand(4000, 7500) : 0,
      presence: agent.presence,
      active: agent.active,
      egg: null,
      eggStartAt: 0,
      eggEndAt: 0,
      eggNextAt: now + rand(EGG_INITIAL_DELAY_RANGE[0], EGG_INITIAL_DELAY_RANGE[1]),
      eggDir: 1,
      chairSwayNextAt: now + rand(SIT_TIMING_MS.swayIntervalMin, SIT_TIMING_MS.swayIntervalMax),
      chairSwayStartAt: 0,
      chairSwayEndAt: 0,
    };

    agentStates.set(agent.key, st);
    return st;
  }

  private tickAgent(st: AgentState, now: number, dt: number): void {
    if (st.bubble && now >= st.bubbleUntil) st.bubble = "";
    if (st.egg !== null && (st.presence === "offline" || (st.mode !== "work" && st.mode !== "desk-idle"))) {
      this.clearEgg(st, now);
    }
    if (st.egg !== null && now >= st.eggEndAt) {
      this.clearEgg(st, now);
    }

    if (st.mode === "standup") {
      st.transT += dt / Math.max(0.05, st.transDur);
      if (st.transAtDesk) {
        // 起身推椅 220ms：前半段在座椅内 seated→squat 起身，后半段站稳步出至 standX/standY
        const stepU = smoothstep(clamp((st.transT - 0.55) / 0.45, 0, 1));
        st.x = st.transFromX + (st.transToX - st.transFromX) * stepU;
        st.y = st.transFromY + (st.transToY - st.transFromY) * stepU;
      } else {
        const u = smoothstep(st.transT);
        st.x = st.transFromX + (st.transToX - st.transFromX) * u;
        st.y = st.transFromY + (st.transToY - st.transFromY) * u;
      }
      st.facing = st.transToFacing;
      if (st.transT >= 1) {
        st.x = st.transToX;
        st.y = st.transToY;
        st.transAtDesk = false;
        if (st.returningHome) this.startWalkHome(st, now);
        else if (st.targetPoi) this.startWalkToPoi(st, st.targetPoi, now);
        else this.seatAgentDirectly(st, now);
      }
      return;
    }

    if (st.mode === "sitdown") {
      st.transT += dt / Math.max(0.05, st.transDur);
      if (st.transAtDesk) {
        // 坐下 450ms：前 200ms(拉椅) 移入椅前位，200-450ms(半蹲→回弹) 稳定居中落座于 seatX/seatY
        const approachFrac = SIT_TIMING_MS.pullOut / SIT_TIMING_MS.total;
        const moveU = smoothstep(clamp(st.transT / approachFrac, 0, 1));
        st.x = st.transFromX + (st.transToX - st.transFromX) * moveU;
        st.y = st.transFromY + (st.transToY - st.transFromY) * moveU;
      } else {
        const u = smoothstep(st.transT);
        st.x = st.transFromX + (st.transToX - st.transFromX) * u;
        st.y = st.transFromY + (st.transToY - st.transFromY) * u;
      }
      if (st.transT >= 1) {
        st.x = st.transToX;
        st.y = st.transToY;
        st.facing = st.transToFacing;
        st.transAtDesk = false;
        if (st.returningHome) {
          st.returningHome = false;
          st.carryingPapers = false;
          st.mode = "work";
          st.chairSwayStartAt = 0;
          st.chairSwayEndAt = 0;
          st.chairSwayNextAt = now + rand(SIT_TIMING_MS.swayIntervalMin, SIT_TIMING_MS.swayIntervalMax);
          st.until = now + rand(9000, 20000);
        } else if (st.targetPoi) {
          st.mode = "away";
          st.awayAction = st.targetPoi.action;
          this.setAgentBubble(st, pick(st.targetPoi.bubbles), now, rand(4000, 6800));
          st.until = now + rand(st.targetPoi.dur[0], st.targetPoi.dur[1]);
        } else {
          this.seatAgentDirectly(st, now);
        }
      }
      return;
    }

    if (st.mode === "walk") {
      if (!st.path.length) {
        this.onWalkArrival(st, now);
        return;
      }
      const [tx, ty] = st.path[0];
      const dx = tx - st.x;
      const dy = ty - st.y;
      const dist = Math.hypot(dx, dy);

      if (dist < 2.0) {
        st.x = tx;
        st.y = ty;
        st.path.shift();
        if (!st.path.length) this.onWalkArrival(st, now);
        return;
      }

      const targetSpeed = st.path.length === 1 && dist < 16 ? st.maxSpeed * 0.65 : st.maxSpeed;
      st.speed += (targetSpeed - st.speed) * Math.min(1, dt * 8);
      const step = Math.min(dist, st.speed * dt);
      st.x += (dx / dist) * step;
      st.y += (dy / dist) * step;
      // SPEC §23.1 防滑步位移强绑定公式（STRIDE_HALF_PX = 6px）
      const stride = advanceWalkStride(st.stridePhase, step, st.speed);
      st.stridePhase = stride.stridePhase;
      st.frameIndex = stride.frameIndex;
      this.updateWalkFacing(st, dx, dy, dist, now);
      return;
    }

    if (st.mode === "away") {
      if (now >= st.until) {
        if (st.targetPoi?.seated && st.targetPoi.approach) {
          st.returningHome = true;
          this.beginTransition(st, "standup", st.targetPoi.approach[0], st.targetPoi.approach[1], "down", false);
        } else {
          this.startWalkHome(st, now);
        }
      }
      return;
    }

    // SPEC §20.3 阶段 4：坐稳偶发微晃（每 8–18s 触发一次，持续 1200ms）
    if (st.egg === null && st.presence !== "offline") {
      if (st.chairSwayStartAt > 0 && now >= st.chairSwayEndAt) {
        st.chairSwayStartAt = 0;
        st.chairSwayEndAt = 0;
        st.chairSwayNextAt = now + rand(SIT_TIMING_MS.swayIntervalMin, SIT_TIMING_MS.swayIntervalMax);
      } else if (st.chairSwayStartAt === 0 && now >= st.chairSwayNextAt) {
        st.chairSwayStartAt = now;
        st.chairSwayEndAt = now + SIT_TIMING_MS.swayDur;
      }
    } else if (st.chairSwayStartAt > 0) {
      st.chairSwayStartAt = 0;
      st.chairSwayEndAt = 0;
    }

    if (st.egg === null && now >= st.eggNextAt) {
      this.tryStartEasterEgg(st, now);
    }
    if (st.egg === null && now >= st.until) {
      this.scheduleNextBehavior(st, now);
    }
  }

  private onWalkArrival(st: AgentState, now: number): void {
    st.speed = 0;
    st.stridePhase = 0;
    st.frameIndex = 0;
    st.pendingFacing = null;
    if (st.returningHome) {
      const seat = this.seats[st.seatIdx];
      if (seat) this.beginTransition(st, "sitdown", seat.seatX, seat.seatY, seat.facing, true);
      return;
    }
    const poi = st.targetPoi;
    if (!poi) {
      this.startWalkHome(st, now);
      return;
    }
    if (poi.seated) {
      this.beginTransition(st, "sitdown", poi.x, poi.y, poi.facing, false);
    } else {
      st.mode = "away";
      st.facing = poi.facing;
      st.awayAction = poi.action;
      this.setAgentBubble(st, pick(poi.bubbles), now, rand(3800, 6600));
      st.until = now + rand(poi.dur[0], poi.dur[1]);
    }
  }

  syncAgents(): void {
    const now = performance.now();
    const seen = new Set<string>();

    currentAgents.forEach((agent, idx) => {
      seen.add(agent.key);
      const st = this.ensureAgentState(agent, idx, now);
      if (this.reducedMotion && st.mode !== "work") {
        this.seatAgentDirectly(st, now);
      }
      let nodes = this.labels.get(agent.key);
      if (!nodes) {
        nodes = createAgentLabel(this.labelsEl);
        this.labels.set(agent.key, nodes);
      }
      updateAgentPlate(nodes, agent, this.hoveredKey === agent.key);
    });

    // 首次加载（>=10 账号且非 reducedMotion）自然分散 5 位同事到咖啡角 / 打印区 / 休息区 / 抱文件走廊
    if (!initialRoamersSeeded && !this.reducedMotion && currentAgents.length >= 10) {
      initialRoamersSeeded = true;
      const usedKeys = new Set<string>();

      const pickFor = (pred: (a: OfficeAgentInput) => boolean): OfficeAgentInput | undefined => {
        const cands = currentAgents.filter((a) => !usedKeys.has(a.key) && a.presence !== "offline" && !a.active && pred(a));
        // 优先从南排工位抽人，保留北排可爱正面在座
        cands.sort((a, b) => {
          const sa = this.seats[agentStates.get(a.key)!.seatIdx];
          const sb = this.seats[agentStates.get(b.key)!.seatIdx];
          if (sa && sb && sa.side !== sb.side) return sa.side === "south" ? -1 : 1;
          return 0;
        });
        const found = cands[0];
        if (found) usedKeys.add(found.key);
        return found;
      };

      const seedZones: Array<{ zone: DerivedPoi["zone"]; prefer: (a: OfficeAgentInput) => boolean }> = [
        { zone: "coffee", prefer: (a) => a.presence === "low" },
        { zone: "coffee", prefer: (a) => a.presence === "low" || a.presence === "limited" },
        { zone: "lounge", prefer: (a) => a.presence === "limited" },
        { zone: "lounge", prefer: (a) => a.presence === "limited" },
        { zone: "print",  prefer: (a) => a.presence === "online" },
      ];

      for (const plan of seedZones) {
        const poi = this.pois.find((p) => p.zone === plan.zone && !poiOccupants.has(p.id));
        const agent = pickFor(plan.prefer) ?? pickFor(() => true);
        if (!poi || !agent) continue;
        const st = agentStates.get(agent.key);
        if (st && st.mode === "work") {
          this.placeAtPoi(st, poi, now);
        }
      }

      // 安排 1 位在线同事正抱一叠打印纸沿走廊返回工位
      const carrier = pickFor((a) => a.presence === "online");
      if (carrier) {
        const st = agentStates.get(carrier.key);
        const seat = st ? this.seats[st.seatIdx] : null;
        if (st && seat) {
          st.x = 746;
          st.y = 266;
          st.facing = "left";
          st.carryingPapers = true;
          st.returningHome = true;
          const p = findNavPath(this.navGrid, st.x, st.y, seat.standX, seat.standY);
          if (p) {
            st.mode = "walk";
            st.path = p;
            this.setAgentBubble(st, "搬回文件", now, 5200);
          }
        }
      }
    }

    for (const [key, nodes] of this.labels) {
      if (!seen.has(key)) {
        nodes.root.remove();
        this.labels.delete(key);
        if (this.hoveredKey === key) this.setHovered(null);
      }
    }
    for (const [poiId, ownerKey] of poiOccupants) {
      if (!seen.has(ownerKey)) poiOccupants.delete(poiId);
    }

    this.diyMidDirty = true;
    this.syncLabelPositions();
  }

  private tickManagersAndParticles(now: number, dt: number): void {
    for (const m of this.managers) {
      if (now >= m.until) {
        if (m.mode === "work") {
          const dur = rand(5200, 7400);
          m.mode = "signature";
          m.sigStartAt = now;
          m.sigEndAt = now + dur;
          m.until = m.sigEndAt;
        } else {
          m.mode = "work";
          m.until = now + rand(4200, 7600);
        }
      }
    }

    for (const d of this.dustMotes) {
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      if (d.y > 164) {
        d.y = 48;
        d.x -= 64;
      }
    }
  }

  // ---------- 主管图集精灵绘制（REF-07：4 主管专属 4 帧循环 + SPEC §27.2 未绑定灰显 grayscale(70%) & opacity 0.55） ----------
  private drawManagerSprite(ctx: CanvasRenderingContext2D, idx: number, now: number): void {
    const cfg = MANAGER_OFFICES[idx];
    const mState = this.managers[idx];
    const disabled = this.isManagerDisabled(idx);
    let frameIdx = 0;

    if (!disabled && !this.reducedMotion && mState.mode === "signature") {
      // 4 帧专属循环（约 1.6s/轮，第 3/4 帧展示蓝图/灯泡/放大镜/悬浮魔方稍作停顿增强辨识度）
      const elapsed = Math.max(0, now - mState.sigStartAt);
      const cyclePos = (elapsed % 3200) / 3200; // 0..1
      if (cyclePos < 0.20) frameIdx = 0;
      else if (cyclePos < 0.42) frameIdx = 1;
      else if (cyclePos < 0.72) frameIdx = 2;
      else frameIdx = 3;
    } else if (!disabled && !this.reducedMotion) {
      // 待机打字：轻微在帧 0 与帧 3 之间慢速呼吸切换
      frameIdx = Math.floor(now / 1100 + idx) % 2 === 0 ? 0 : 3;
    }

    const frameId = `${cfg.atlasPrefix}_desk_${frameIdx}`;
    ctx.save();
    if (disabled) {
      ctx.filter = "grayscale(70%)";
      ctx.globalAlpha = 0.55;
    }
    officeAtlas.drawFrame(ctx, "managers", frameId, cfg.deskAnchorX, cfg.deskAnchorY, {
      scaleX: 0.90,
      scaleY: 0.90,
      shadow: true,
      shadowShape: "rect",
      shadowRadiusX: 35,
      shadowRadiusY: 5.5,
      shadowOffsetX: 3,
      shadowOffsetY: 3.5,
      shadowAlpha: 0.28,
    });
    ctx.restore();
  }

  // ---------- 员工图集精灵绘制（SPEC §20：walkSit 四向真帧 + 坐下三阶段 + 分层椅子 + 21人换色复用） ----------
  private drawCarriedPapers(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    facing: FacingDir,
  ): void {
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    const ox = facing === "left" ? -9 : facing === "right" ? 2 : -4;
    const oy = -20;
    const px = Math.round(x + ox);
    const py = Math.round(y + oy);
    ctx.fillStyle = "#52321b";
    ctx.fillRect(px - 1, py - 1, 9, 8);
    ctx.fillStyle = "#faf4e6";
    ctx.fillRect(px, py, 7, 6);
    ctx.fillStyle = "#d9cdb8";
    ctx.fillRect(px, py + 2, 7, 1);
    ctx.fillRect(px, py + 4, 7, 1);
    ctx.restore();
  }

  private drawCoffeeMugProp(ctx: CanvasRenderingContext2D, x: number, y: number, now: number): void {
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    const px = Math.round(x + 4);
    const py = Math.round(y - 21);
    ctx.fillStyle = "#4d2b14";
    ctx.fillRect(px, py, 5, 5);
    ctx.fillStyle = "#fbf2df";
    ctx.fillRect(px + 1, py + 1, 3, 3);
    ctx.fillStyle = "#7a4420";
    ctx.fillRect(px + 1, py + 1, 3, 1);
    if (!this.reducedMotion) {
      const t = ((now * 0.0014) % 1);
      ctx.fillStyle = `rgba(255, 250, 240, ${((1 - t) * 0.72).toFixed(2)})`;
      ctx.fillRect(px + 2, Math.round(py - 2 - t * 6), 1, 2);
    }
    ctx.restore();
  }

  private drawEmployeeSprite(
    ctx: CanvasRenderingContext2D,
    agent: OfficeAgentInput,
    st: AgentState,
    seat: DerivedSeat | undefined,
    now: number,
  ): void {
    const arch = st.archetype;
    const atDesk = st.mode === "work" || st.mode === "desk-idle";
    const deskTrans = (st.mode === "sitdown" || st.mode === "standup") && st.transAtDesk && Boolean(seat);
    const isNorthDesk = Boolean((atDesk || deskTrans) && seat && seat.side === "north");
    const isHovered = this.hoveredKey === agent.key;
    const useWalkSit = officeAtlas.hasWalkSit;
    const useChibiWalk = officeAtlas.hasWalkChibi || useWalkSit;

    // 选中/悬停脚底柔和光圈提示可点击切号
    if ((agent.active || isHovered) && !this.diyMode) {
      ctx.save();
      ctx.strokeStyle = agent.active ? "rgba(255, 224, 138, 0.92)" : "rgba(255, 245, 210, 0.75)";
      ctx.lineWidth = 1.5;
      const ringY = (atDesk || deskTrans) && seat?.side === "south" ? seat.seatY + 4 : st.y - 1;
      ctx.beginPath();
      ctx.ellipse(Math.round(st.x), Math.round(ringY), 14, 5, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 1. 4 大彩蛋独立帧循环（REF-04；北排桌后角色自动裁剪下半腿部防桌底穿帮）
    if (st.egg && !this.reducedMotion) {
      const dur = Math.max(1, st.eggEndAt - st.eggStartAt);
      const p = clamp((now - st.eggStartAt) / dur, 0, 1);
      if (st.egg === "snack") {
        const f = Math.floor((p * 8) % 4);
        if (isNorthDesk) {
          officeAtlas.drawFrameClippedBottom(ctx, "employees", `snack_${f}`, st.x, st.y, 13);
        } else {
          officeAtlas.drawFrame(ctx, "employees", `snack_${f}`, st.x, st.y, {
            shadow: true,
            shadowShape: "ellipse",
            shadowRadiusX: 9.5,
            shadowRadiusY: 3.8,
            shadowOffsetX: 2,
            shadowOffsetY: 2.5,
          });
        }
        return;
      }
      if (st.egg === "spin") {
        const f = Math.floor((p * 12) % 6);
        if (isNorthDesk) {
          officeAtlas.drawFrameClippedBottom(ctx, "employees", `spin_${f}`, st.x, st.y + 1, 13, {
            flipX: st.eggDir < 0,
          });
        } else {
          officeAtlas.drawFrame(ctx, "employees", `spin_${f}`, st.x, st.y + 2, {
            flipX: st.eggDir < 0,
            shadow: true,
            shadowShape: "ellipse",
            shadowRadiusX: 10.5,
            shadowRadiusY: 4,
            shadowOffsetX: 2,
            shadowOffsetY: 2.5,
          });
        }
        return;
      }
      if (st.egg === "yawn") {
        const f = Math.min(3, Math.floor(p * 4));
        if (isNorthDesk) {
          officeAtlas.drawFrameClippedBottom(ctx, "employees", `yawn_${f}`, st.x, st.y, 13);
        } else {
          officeAtlas.drawFrame(ctx, "employees", `yawn_${f}`, st.x, st.y, {
            shadow: true,
            shadowShape: "ellipse",
            shadowRadiusX: 9.5,
            shadowRadiusY: 3.8,
            shadowOffsetX: 2,
            shadowOffsetY: 2.5,
          });
        }
        return;
      }
      if (st.egg === "peek") {
        const f = p < 0.25 || p > 0.8 ? 0 : 1;
        if (isNorthDesk) {
          officeAtlas.drawFrameClippedBottom(ctx, "employees", `peek_${f}`, st.x + st.eggDir * 4, st.y, 12, {
            flipX: st.eggDir < 0,
          });
        } else {
          officeAtlas.drawFrame(ctx, "employees", `peek_${f}`, st.x + st.eggDir * 6, st.y, {
            flipX: st.eggDir < 0,
            shadow: true,
            shadowShape: "ellipse",
            shadowRadiusX: 10,
            shadowRadiusY: 3.8,
            shadowOffsetX: 2,
            shadowOffsetY: 2.5,
          });
        }
        return;
      }
    }

    // 2. 离线状态：椅子上打盹 Zzz
    if (agent.presence === "offline") {
      const f = arch % 2 === 0 ? 2 : 3;
      if (isNorthDesk) {
        officeAtlas.drawFrameClippedBottom(ctx, "employees", `sleep_${f}`, st.x, st.y + 1, 13, {
          alpha: 0.88,
        });
      } else {
        officeAtlas.drawFrame(ctx, "employees", `sleep_${f}`, st.x, st.y + 2, {
          alpha: 0.88,
          shadow: true,
          shadowShape: "ellipse",
          shadowRadiusX: 10.5,
          shadowRadiusY: 4,
          shadowOffsetX: 2,
          shadowOffsetY: 2.5,
        });
      }
      return;
    }

    // 3. 工位坐下 450ms（拉椅 200ms → 半蹲 150ms → 回弹 100ms）与起身推椅 220ms（SPEC §20.3 + §20.4）
    if (deskTrans && seat && useWalkSit) {
      const seatFacing: "down" | "up" = seat.side === "north" ? "down" : "up";
      const pullSign: 1 | -1 = seat.side === "north" ? -1 : 1;
      const seatGroundY = seat.side === "north" ? seat.seatY + 10 : seat.seatY + 4;
      const elapsedMs =
        st.mode === "sitdown"
          ? st.transT * SIT_TIMING_MS.total
          : st.transT * SIT_TIMING_MS.standUp;
      const pose: SitPoseState =
        st.mode === "sitdown"
          ? computeSitDownPose(elapsedMs, seatFacing, pullSign)
          : computeStandUpPose(elapsedMs, seatFacing, pullSign);

      // 落座/起身时角色水平对齐座椅、垂直随 trans 平滑入座并衔接椅面基线
      const charYOffset = seat.side === "north" ? 10 : 4;
      officeAtlas.drawLayeredSeatedEmployee(
        ctx,
        st.variant,
        seatFacing,
        seat.seatX,
        seatGroundY,
        pose,
        {
          charX: st.x,
          charY: st.y + charYOffset,
          showShadow: !isNorthDesk,
        },
      );
      return;
    }

    // 3b. 非工位（沙发等 POI）起坐过渡
    if (st.mode === "standup" || st.mode === "sitdown") {
      officeAtlas.drawContactShadow(ctx, st.x, st.y, {
        shape: "ellipse",
        radiusX: 9.5,
        radiusY: 3.8,
        offsetX: 2,
        offsetY: 2.5,
        alpha: 0.28,
        scale: 1,
      });
      if (useWalkSit) {
        const posture = st.transT > 0.35 && st.transT < 0.75 ? "squat" : "stand";
        const frameId = posture === "squat" ? "sit_down_squat" : `idle_${st.facing}`;
        officeAtlas.drawWalkSitCharacter(ctx, st.variant, frameId, st.facing, posture, st.x, st.y, {
          shadow: false,
        });
      } else {
        const idle = idleEmployeeFrameId(arch, st.facing);
        officeAtlas.drawFrame(ctx, "employees", idle.frameId, st.x, st.y, {
          flipX: idle.flipX,
          shadow: false,
        });
      }
      return;
    }

    // 4. 行走：SPEC §23.1 Q 版四向 4 帧 + STRIDE_HALF 6px + 交汇帧 bobY=-2px & 阴影 0.85×/0.18
    if (st.mode === "walk") {
      const moving = st.speed > 0.5 && st.path.length > 0;
      const frameIdx = moving ? walkFrameIndex(st.stridePhase) : 0;
      const walkFacing =
        st.facing === "left" || st.facing === "right" || st.facing === "up" || st.facing === "down"
          ? st.facing
          : "down";
      const motion = moving
        ? computeWalkBodyMotion(st.stridePhase, walkFacing)
        : {
            bobY: 0,
            swayX: 0,
            scaleX: 1,
            scaleY: 1,
            shadowScale: 1,
            shadowAlpha: 0.28,
          };

      officeAtlas.drawContactShadow(ctx, st.x, st.y, {
        shape: "ellipse",
        radiusX: 9.5,
        radiusY: 3.8,
        offsetX: 2,
        offsetY: 2.5,
        alpha: motion.shadowAlpha,
        scale: motion.shadowScale,
      });

      const drawX = Math.round(st.x + motion.swayX);
      const drawY = Math.round(st.y + motion.bobY);

      if (useChibiWalk) {
        const frameId = walkSitFrameId(walkFacing, frameIdx, moving);
        officeAtlas.drawWalkSitCharacter(ctx, st.variant, frameId, walkFacing, "stand", drawX, drawY, {
          scaleX: motion.scaleX,
          scaleY: motion.scaleY,
          shadow: false,
        });
        if (st.carryingPapers) {
          this.drawCarriedPapers(ctx, drawX, drawY, walkFacing);
        }
        return;
      }

      if (st.carryingPapers) {
        const carryFrame = `carry_${frameIdx}`;
        officeAtlas.drawFrame(ctx, "employees", carryFrame, drawX, drawY, {
          flipX: st.facing === "left",
          scaleX: motion.scaleX,
          scaleY: motion.scaleY,
          shadow: false,
        });
        return;
      }

      const sprite = moving
        ? resolveEmployeeWalkSprite(arch, walkFacing, frameIdx)
        : { ...idleEmployeeFrameId(arch, walkFacing), legNudgeX: 0, legNudgeY: 0 };
      officeAtlas.drawFrame(
        ctx,
        "employees",
        sprite.frameId,
        drawX + sprite.legNudgeX,
        drawY + sprite.legNudgeY,
        {
          flipX: sprite.flipX,
          scaleX: motion.scaleX,
          scaleY: motion.scaleY,
          shadow: false,
        },
      );
      return;
    }

    // 5. 外出 POI 交互（咖啡角喝咖啡 / 休息区沙发小憩 / 打印机取件 / 过道伸懒腰）
    if (st.mode === "away") {
      if (st.awayAction === "stretch") {
        const yf = Math.floor(now / 650) % 4;
        officeAtlas.drawFrame(ctx, "employees", `yawn_${yf}`, st.x, st.y, {
          shadow: true,
          shadowShape: "ellipse",
          shadowRadiusX: 9.5,
          shadowRadiusY: 3.8,
          shadowOffsetX: 2,
          shadowOffsetY: 2.5,
        });
        return;
      }
      if (useWalkSit) {
        if (st.awayAction === "sofa") {
          officeAtlas.drawContactShadow(ctx, st.x, st.y - 1, {
            shape: "ellipse",
            radiusX: 8.5,
            radiusY: 3,
            offsetX: 1.5,
            offsetY: 2,
            alpha: 0.22,
          });
          officeAtlas.drawWalkSitCharacter(
            ctx,
            st.variant,
            "sit_down_seated",
            "down",
            "seated",
            st.x,
            st.y - 2,
            { clipBottomPx: 6, shadow: false },
          );
          return;
        }
        if (st.awayAction === "coffee") {
          const isSeatedCoffee = Boolean(st.targetPoi?.seated);
          officeAtlas.drawContactShadow(ctx, st.x, st.y, {
            shape: "ellipse",
            radiusX: isSeatedCoffee ? 8.5 : 9.5,
            radiusY: isSeatedCoffee ? 3.2 : 3.8,
            offsetX: 2,
            offsetY: 2.5,
            alpha: isSeatedCoffee ? 0.24 : 0.28,
          });
          const cfFrame = isSeatedCoffee ? "sit_down_seated" : `idle_${st.facing}`;
          officeAtlas.drawWalkSitCharacter(
            ctx,
            st.variant,
            cfFrame,
            isSeatedCoffee ? "down" : st.facing,
            isSeatedCoffee ? "seated" : "stand",
            st.x,
            st.y,
            { clipBottomPx: isSeatedCoffee ? 5 : 0, shadow: false },
          );
          this.drawCoffeeMugProp(ctx, st.x, st.y, now);
          return;
        }
        // 打印机/档案柜前站立操作（保持 21 人换色一致）
        officeAtlas.drawWalkSitCharacter(ctx, st.variant, "idle_up", "up", "stand", st.x, st.y, {
          shadow: true,
          shadowShape: "ellipse",
          shadowRadiusX: 9.5,
          shadowRadiusY: 3.8,
          shadowOffsetX: 2,
          shadowOffsetY: 2.5,
        });
        return;
      }
      const upFrame = `emp${arch}_up`;
      officeAtlas.drawFrame(ctx, "employees", upFrame, st.x, st.y, {
        shadow: true,
        shadowShape: "ellipse",
        shadowRadiusX: 9.5,
        shadowRadiusY: 3.8,
        shadowOffsetX: 2,
        shadowOffsetY: 2.5,
      });
      return;
    }

    // 6. 工位在座（严格 SPEC §20.4 五层遮挡 + §20.3 坐稳微晃）
    if (atDesk && seat) {
      const typingBob = this.reducedMotion ? 0 : (Math.floor(now / 260 + arch) % 2 === 0 ? 0 : -1);

      if (st.mode === "desk-idle" && st.deskIdle === "desk-stretch" && !this.reducedMotion) {
        const yf = Math.floor(now / 550) % 4;
        if (seat.side === "north") {
          officeAtlas.drawFrameClippedBottom(ctx, "employees", `yawn_${yf}`, st.x, st.y, 13);
        } else {
          const seatGroundY = seat.seatY + 4;
          officeAtlas.drawContactShadow(ctx, st.x, seatGroundY, {
            shape: "ellipse",
            radiusX: 10.5,
            radiusY: 4,
            offsetX: 2,
            offsetY: 2.5,
            alpha: 0.28,
          });
          if (useWalkSit) officeAtlas.drawChairLayer(ctx, "chair_up_back", seat.seatX, seatGroundY);
          officeAtlas.drawFrame(ctx, "employees", `yawn_${yf}`, st.x, st.y, { shadow: false });
          if (useWalkSit) {
            officeAtlas.drawChairLayer(ctx, "chair_up_front", seat.seatX, seatGroundY);
          } else {
            officeAtlas.drawFrame(ctx, "furniture", "chair_office", st.x, seatGroundY, {
              scaleX: 0.92,
              scaleY: 0.72,
              shadow: false,
            });
          }
        }
        return;
      }
      if (st.mode === "desk-idle" && st.deskIdle === "daydream" && !this.reducedMotion) {
        if (seat.side === "north") {
          officeAtlas.drawFrameClippedBottom(ctx, "employees", `slack_${arch % 4}`, st.x, st.y + 1, 13);
        } else {
          officeAtlas.drawFrame(ctx, "employees", `slack_${arch % 4}`, st.x, st.y + 2, {
            shadow: true,
            shadowShape: "ellipse",
            shadowRadiusX: 10.5,
            shadowRadiusY: 4,
            shadowOffsetX: 2,
            shadowOffsetY: 2.5,
          });
        }
        return;
      }

      if (useWalkSit) {
        const seatFacing: "down" | "up" = seat.side === "north" ? "down" : "up";
        const seatGroundY = seat.side === "north" ? seat.seatY + 10 : seat.seatY + 4;
        const swayActive = !this.reducedMotion && st.chairSwayStartAt > 0 && now < st.chairSwayEndAt;
        const pose = swayActive
          ? computeIdleChairSway(now - st.chairSwayStartAt, seatFacing)
          : computeSitDownPose(SIT_TIMING_MS.total, seatFacing, seat.side === "north" ? -1 : 1);

        officeAtlas.drawLayeredSeatedEmployee(
          ctx,
          st.variant,
          seatFacing,
          seat.seatX,
          seatGroundY,
          pose,
          {
            typingBobY: typingBob,
            showShadow: seat.side === "south",
          },
        );
        if (seat.side === "north" && st.mode === "desk-idle" && st.deskIdle === "desk-coffee") {
          this.drawCoffeeMugProp(ctx, seat.seatX, seatGroundY + typingBob, now);
        }
        return;
      }

      if (seat.side === "north") {
        const frameId = st.mode === "desk-idle" && st.deskIdle === "desk-coffee"
          ? `coffee_${arch % 5}`
          : `emp${arch}_down`;
        officeAtlas.drawFrameClippedBottom(ctx, "employees", frameId, st.x, st.y + typingBob, 14);
      } else {
        officeAtlas.drawContactShadow(ctx, st.x, st.y + 4, {
          shape: "ellipse",
          radiusX: 10.5,
          radiusY: 4,
          offsetX: 2,
          offsetY: 2.5,
          alpha: 0.28,
        });
        const backFrame = `emp${arch}_up`;
        officeAtlas.drawFrame(ctx, "employees", backFrame, st.x, st.y - 3 + typingBob, {
          shadow: false,
        });
        officeAtlas.drawFrame(ctx, "furniture", "chair_office", st.x, st.y + 4, {
          scaleX: 0.92,
          scaleY: 0.72,
          shadow: false,
        });
      }
      return;
    }

    if (useChibiWalk) {
      officeAtlas.drawWalkSitCharacter(ctx, st.variant, "idle_down", "down", "stand", st.x, st.y, {
        shadow: true,
        shadowShape: "ellipse",
        shadowRadiusX: 9.5,
        shadowRadiusY: 3.8,
        shadowOffsetX: 2,
        shadowOffsetY: 2.5,
      });
      return;
    }

    officeAtlas.drawFrame(ctx, "employees", `emp${arch}_down`, st.x, st.y, {
      shadow: true,
      shadowShape: "ellipse",
      shadowRadiusX: 9.5,
      shadowRadiusY: 3.8,
      shadowOffsetX: 2,
      shadowOffsetY: 2.5,
    });
  }

  // ---------- 顶层光影融合层（screen 窗光 + soft-light/multiply 色温 + 浮尘/蒸汽/猫咪红心/夜灯） ----------
  private drawAtmosphereOverlays(ctx: CanvasRenderingContext2D, nowSec: number): void {
    ctx.save();
    ctx.imageSmoothingEnabled = false;

    // 1. 4 间主管室顶层 45° 斜向暖黄阳光光带（SPEC §14.5：screen 只提亮光束区，避免 source-over 洗灰）
    if (!this.isDark) {
      const breath = this.reducedMotion ? 0 : Math.sin(nowSec * 0.75) * 0.012;
      const beamPeakAlpha = clamp(0.105 + breath, 0.085, 0.12);
      const beamMidAlpha = +(beamPeakAlpha * 0.78).toFixed(3);

      ctx.globalCompositeOperation = "screen";
      for (const mgr of MANAGER_OFFICES) {
        ctx.save();
        // 严格限制在各玻璃主管室内，使 45° 阳光自然扫过主管肩部、办公桌面与木地板
        ctx.beginPath();
        ctx.rect(mgr.roomX0 + 3, 34, mgr.roomX1 - mgr.roomX0 - 6, 174);
        ctx.clip();

        // 45° 斜射主光带（dx ≈ dy = 128px，自窗户斜向右下投射）
        const x0 = mgr.cx - 35;
        const x1 = mgr.cx + 35;
        const yTop = 36;
        const yBot = 172;
        const shift45 = yBot - yTop; // 136px -> 精确 45° 倾角

        const grad = ctx.createLinearGradient(mgr.cx - 24, yTop, mgr.cx + 76, yBot);
        grad.addColorStop(0, `rgba(255, 240, 182, ${beamPeakAlpha.toFixed(3)})`);
        grad.addColorStop(0.52, `rgba(255, 228, 158, ${beamMidAlpha})`);
        grad.addColorStop(1, "rgba(255, 218, 140, 0)");

        ctx.fillStyle = grad;
        // 左窗扇 45° 光束
        ctx.beginPath();
        ctx.moveTo(x0, yTop);
        ctx.lineTo(mgr.cx - 2, yTop);
        ctx.lineTo(mgr.cx - 2 + shift45, yBot);
        ctx.lineTo(x0 + shift45, yBot);
        ctx.closePath();
        ctx.fill();

        // 右窗扇 45° 光束（保留窗棂微弱分束感，光线扫过主管肩膀与桌面）
        ctx.beginPath();
        ctx.moveTo(mgr.cx + 2, yTop);
        ctx.lineTo(x1, yTop);
        ctx.lineTo(x1 + shift45, yBot);
        ctx.lineTo(mgr.cx + 2 + shift45, yBot);
        ctx.closePath();
        ctx.fill();

        ctx.restore();
      }
      ctx.globalCompositeOperation = "source-over";

      // 窗光内的金色浮尘微粒（SPEC §8.3）
      if (!this.reducedMotion) {
        for (const d of this.dustMotes) {
          const a = 0.24 + 0.34 * (0.5 + 0.5 * Math.sin(nowSec * 1.4 + d.phase));
          ctx.fillStyle = `rgba(255, 244, 196, ${a.toFixed(2)})`;
          ctx.fillRect(Math.round(d.x), Math.round(d.y), 2, 2);
        }
      }
    }

    // 2. 咖啡吧台上升蒸汽像素（锚定在 coffee_bar 家具位置，随 DIY 挪动自动跟随）
    if (!this.reducedMotion) {
      for (const item of this.layoutItems) {
        if (item.itemId !== "coffee_bar") continue;
        const anchor = getFurnitureAnchor(item);
        for (let k = 0; k < 3; k++) {
          const t = (nowSec * 0.75 + k * 0.33) % 1;
          const sx = Math.round(anchor.x - 18 + Math.sin(nowSec * 2.4 + k * 2) * 2.5);
          const sy = Math.round(anchor.y - 44 - t * 14);
          const alpha = (1 - t) * 0.65;
          ctx.fillStyle = `rgba(255, 250, 238, ${alpha.toFixed(2)})`;
          ctx.fillRect(sx, sy, 2, 2);
        }
      }
    }

    // 3. 点击橘猫窝弹出红心
    if (performance.now() < this.catHeartUntil) {
      const catBed = this.layoutItems.find((i) => i.itemId === "cat_bed");
      if (catBed) {
        const anchor = getFurnitureAnchor(catBed);
        const bob = Math.round(Math.sin(nowSec * 6) * 2);
        const hx = Math.round(anchor.x);
        const hy = Math.round(anchor.y - 34 + bob);
        ctx.fillStyle = "#fff8e8";
        ctx.fillRect(hx - 7, hy - 6, 14, 12);
        ctx.strokeStyle = "#4d2b14";
        ctx.lineWidth = 1;
        ctx.strokeRect(hx - 7.5, hy - 6.5, 15, 13);
        ctx.fillStyle = "#e04a4a";
        ctx.fillRect(hx - 3, hy - 2, 2, 2);
        ctx.fillRect(hx + 1, hy - 2, 2, 2);
        ctx.fillRect(hx - 4, hy, 8, 2);
        ctx.fillRect(hx - 2, hy + 2, 4, 2);
        ctx.fillRect(hx - 1, hy + 4, 2, 1);
      }
    }

    // 4. 全局色温融合蒙版（SPEC §14.5：保留 soft-light；浅黄罩层改极弱 multiply，避免 source-over 洗白描边与饱和度）
    if (!this.isDark) {
      ctx.save();
      ctx.globalCompositeOperation = "soft-light";
      ctx.fillStyle = "rgba(255, 218, 152, 0.11)";
      ctx.fillRect(0, 0, SCENE_W, SCENE_H);
      ctx.globalCompositeOperation = "multiply";
      ctx.fillStyle = "rgba(255, 220, 160, 0.04)";
      ctx.fillRect(0, 0, SCENE_W, SCENE_H);
      ctx.restore();
    } else {
      // 暗色模式：暖灯氛围罩 + 落地灯/主管台灯/咖啡角暖色光晕 + 微暖色温拉齐
      ctx.fillStyle = "rgba(18, 16, 30, 0.34)";
      ctx.fillRect(0, 0, SCENE_W, SCENE_H);

      ctx.globalCompositeOperation = "screen";
      for (const mgr of MANAGER_OFFICES) {
        const g = ctx.createRadialGradient(mgr.cx, 132, 6, mgr.cx, 132, 66);
        g.addColorStop(0, "rgba(255, 206, 124, 0.28)");
        g.addColorStop(1, "rgba(255, 178, 86, 0)");
        ctx.fillStyle = g;
        ctx.fillRect(mgr.cx - 66, 66, 132, 132);
      }
      for (const item of this.layoutItems) {
        const spec = FURNITURE_CATALOG[item.itemId];
        if (!spec?.warmLight && item.itemId !== "coffee_bar") continue;
        const anchor = getFurnitureAnchor(item);
        const r = spec?.warmLight ? 58 : 48;
        const g = ctx.createRadialGradient(anchor.x, anchor.y - 24, 4, anchor.x, anchor.y - 24, r);
        g.addColorStop(0, "rgba(255, 204, 120, 0.30)");
        g.addColorStop(1, "rgba(255, 166, 72, 0)");
        ctx.fillStyle = g;
        ctx.fillRect(anchor.x - r, anchor.y - 24 - r, r * 2, r * 2);
      }
      ctx.globalCompositeOperation = "multiply";
      ctx.fillStyle = "rgba(255, 220, 160, 0.04)";
      ctx.fillRect(0, 0, SCENE_W, SCENE_H);
    }

    ctx.restore();
  }

  /** 将工作缓冲拷到显示缓冲；日间轻度 contrast/saturate 校准（SPEC §14.5） */
  private blitWorkToDisplay(): void {
    this.displayCtx.imageSmoothingEnabled = false;
    this.displayCtx.filter = this.isDark ? "none" : "contrast(1.06) saturate(1.12)";
    this.displayCtx.drawImage(this.workCanvas, 0, 0);
    this.displayCtx.filter = "none";
  }

  // ---------- 合成场景中层（家具 + 主管 + 员工严格 Y-Sort 画家算法；DIY 时支持排除拖拽物件并离屏缓存） ----------
  private renderWorldTo(ctx: CanvasRenderingContext2D, now: number, excludeFurnitureId?: string): void {
    ctx.imageSmoothingEnabled = false;

    const inCity = this.gameMode && this.game.isOutdoors;

    // 1. 静态底图（办公室 / 城市外景 / SPEC §28 城市街道）
    if (inCity && this.game.player.scene === "street") {
      this.game.drawStreetScene(ctx, now, this.reducedMotion);
      this.game.drawOverlays(ctx, now);
      return;
    }
    if (inCity) {
      this.game.drawCityBackground(ctx);
    } else {
      ctx.drawImage(this.baseCanvas, 0, 0);
      // 开启/半开门洞无缝拼接室内外木地板（位于角色与门扇下方）
      this.game.drawOpenDoorwayFloors(ctx);
    }

    if (inCity) {
      this.game.drawPlayer(ctx, now, this.reducedMotion);
      this.game.drawOverlays(ctx, now);
      return;
    }

    // 2. 地毯层（rug，贴地 z=0）与墙饰层（wall，挂墙后景）按各自 Y 序绘制
    const backItems = this.layoutItems
      .filter((it) => {
        if (it.id === excludeFurnitureId) return false;
        const s = FURNITURE_CATALOG[it.itemId];
        return Boolean(s && (s.layer === "rug" || s.layer === "wall"));
      })
      .sort((a, b) => {
        const sa = FURNITURE_CATALOG[a.itemId]!;
        const sb = FURNITURE_CATALOG[b.itemId]!;
        if (sa.layer !== sb.layer) return sa.layer === "rug" ? -1 : 1;
        return getFurnitureAnchor(a).y - getFurnitureAnchor(b).y;
      });

    for (const item of backItems) {
      const spec = FURNITURE_CATALOG[item.itemId];
      const { frameId, flipX } = getEffectiveDimensions(item.itemId, item.rotation);
      const anchor = getFurnitureAnchor(item);
      const [bsx, bsy] = this.getBounceScale(item.id, now);
      const frameMeta = officeAtlas.getFrame("furniture", frameId);
      const sceneTint =
        spec?.warmSceneTint || item.id === "books-nook" || item.id === "aisle-board";
      if (spec?.wallMount) {
        officeAtlas.drawWallLeanShadow(ctx, anchor.x, anchor.y, Math.max(8, (frameMeta?.w ?? 24) * 0.22 * bsx));
      }
      officeAtlas.drawFrame(ctx, "furniture", frameId, anchor.x, anchor.y, {
        flipX,
        scaleX: bsx,
        scaleY: bsy,
        shadow: false,
        alpha: sceneTint ? 0.93 : 1,
        tintOverlay: sceneTint ? "rgba(255, 220, 160, 0.085)" : undefined,
      });
      if (spec?.layer === "rug") {
        const { w, h } = getEffectiveDimensions(item.itemId, item.rotation);
        const rx = item.gridX * TILE_SIZE;
        const ry = item.gridY * TILE_SIZE;
        const rw = w * TILE_SIZE;
        const rh = h * TILE_SIZE;
        ctx.save();
        ctx.strokeStyle = "rgba(55, 32, 16, 0.20)";
        ctx.lineWidth = 1;
        ctx.strokeRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1);
        ctx.restore();
      }
    }

    // 3. 收集所有地面层物件 + 4 位主管 + 21 位员工进入统一严格 Y-Sort 队列（Painter's Algorithm）
    const queue: RenderItem[] = [];

    const hideMgrIdx = this.game.hideManagerIndex();
    // 3a. 4 位主管（REF-07 图集精灵，按桌面接地基线 deskAnchorY 参与全局 Y-Sort）
    MANAGER_OFFICES.forEach((mgr, idx) => {
      if (idx === hideMgrIdx) return;
      queue.push({
        sortY: mgr.deskAnchorY,
        tie: 1,
        sortX: mgr.deskAnchorX,
        draw: (c) => this.drawManagerSprite(c, idx, now),
      });
    });


    // 3b. 统计当前工位占座（含正在工位起坐过渡中的员工，避免与空椅重叠）
    const occupiedSeatIndices = new Set<number>();
    for (const agent of currentAgents) {
      const st = agentStates.get(agent.key);
      if (
        st &&
        (st.mode === "work" ||
          st.mode === "desk-idle" ||
          ((st.mode === "sitdown" || st.mode === "standup") && st.transAtDesk))
      ) {
        occupiedSeatIndices.add(st.seatIdx);
      }
    }

    // 3c. 地面层家具（全部使用 REF-05 PNG 图集切片 + 深暖棕柔和底部接触阴影 + 21 工位桌面小杂物差异化）
    for (const item of this.layoutItems) {
      if (item.id === excludeFurnitureId) continue;
      const spec = FURNITURE_CATALOG[item.itemId];
      if (!spec || spec.layer !== "floor") continue;

      const { frameId, flipX } = getEffectiveDimensions(item.itemId, item.rotation);
      const anchor = getFurnitureAnchor(item);
      const [bsx, bsy] = this.getBounceScale(item.id, now);
      const frameMeta = officeAtlas.getFrame("furniture", frameId);
      const shadowShape = spec.shadowShape ?? "rect";
      const widthRatio = spec.shadowWidthRatio ?? (shadowShape === "rect" ? 0.45 : 0.38);
      const shadowRx = frameMeta
        ? Math.max(6, Math.round(frameMeta.w * bsx * widthRatio))
        : undefined;

      const sceneTint =
        spec.warmSceneTint || item.id === "books-nook" || item.id === "aisle-board";
      const wallLean = Boolean(spec.wallLean);
      const isWorkstationDesk = typeof item.seatIndex === "number";
      const isNorthDeskItem = item.rotation === 0 || item.rotation === 90;
      const deskClutterSeed = isWorkstationDesk ? hashKey(item.id, 37) : 0;

      queue.push({
        sortY: anchor.y,
        tie: 1,
        sortX: anchor.x,
        draw: (c) => {
          if (wallLean) {
            officeAtlas.drawWallLeanShadow(
              c,
              anchor.x,
              anchor.y,
              Math.max(6, (frameMeta?.w ?? 20) * 0.28 * bsx),
            );
          }
          officeAtlas.drawFrame(c, "furniture", frameId, anchor.x, anchor.y, {
            flipX,
            scaleX: bsx,
            scaleY: bsy,
            shadow: true,
            shadowShape,
            shadowRadiusX: shadowRx,
            shadowOffsetX: 2,
            shadowOffsetY: 3,
            shadowAlpha: 0.28,
            alpha: sceneTint ? 0.93 : 1,
            tintOverlay: sceneTint ? "rgba(255, 220, 160, 0.085)" : undefined,
          });
          if (isWorkstationDesk) {
            officeAtlas.drawDeskClutter(c, deskClutterSeed, anchor.x, anchor.y, isNorthDeskItem);
          }
        },
      });

      // 无人落座的工位渲染分层空办公转椅（南排位于桌前、北排位于桌后，DIY 拖动时随工位移动）
      if (isWorkstationDesk) {
        const seatOrderIdx = this.seats.findIndex((s) => s.furnitureId === item.id);
        const seat = seatOrderIdx >= 0 ? this.seats[seatOrderIdx] : undefined;
        if (seat && !occupiedSeatIndices.has(seatOrderIdx)) {
          const isNorth = seat.side === "north";
          const chairGroundY = isNorth ? seat.seatY + 10 : seat.seatY + 4;
          queue.push({
            sortY: isNorth ? seat.deskBottomY - 10 : seat.deskBottomY + 14,
            tie: isNorth ? 0 : 2,
            sortX: seat.seatX,
            draw: (c) => {
              if (officeAtlas.hasWalkSit) {
                officeAtlas.drawEmptyWorkstationChair(c, seat.facing as "down" | "up", seat.seatX, chairGroundY, {
                  showShadow: !isNorth,
                });
              } else if (!isNorth) {
                officeAtlas.drawFrame(c, "furniture", "chair_office", anchor.x, anchor.y + 12, {
                  shadow: true,
                  shadowShape: "ellipse",
                  shadowRadiusX: 9.5,
                  shadowRadiusY: 3.6,
                  shadowOffsetX: 2,
                  shadowOffsetY: 2.5,
                  shadowAlpha: 0.28,
                });
              }
            },
          });
        }
      }
    }

    // 3d. 21 位员工精灵（严格按接地 Y 轴排序：北排在桌后、南排在桌前、休息区沙发坐于靠垫之上且位于茶几之后）
    for (const agent of currentAgents) {
      const st = agentStates.get(agent.key);
      if (!st) continue;
      const seat = this.seats[st.seatIdx];
      const atDesk = st.mode === "work" || st.mode === "desk-idle";
      const deskTrans = (st.mode === "sitdown" || st.mode === "standup") && st.transAtDesk;
      let sortY = st.y;
      let tie = 2;

      if ((atDesk || deskTrans) && seat) {
        if (seat.side === "north") {
          sortY = seat.deskBottomY - 10;
          tie = 0;
        } else {
          sortY = seat.deskBottomY + 14;
          tie = 2;
        }
      } else if (st.mode === "away" && st.targetPoi?.seated) {
        // 沙发/扶手椅/圆桌落座角色位于座椅软垫前层（sortY 高于座椅底边，低于前方茶几）
        sortY = st.y + 8;
        tie = 2;
      }

      queue.push({
        sortY,
        tie,
        sortX: st.x,
        draw: (c) => this.drawEmployeeSprite(c, agent, st, seat, now),
      });
    }

    // 3e. 四扇管理员门（门扇朝墙内开，按脚底 y 与小人统一 Y-Sort，半开不挡小人头部）
    for (const doorEntry of this.game.buildDoorRenderEntries()) {
      queue.push({
        sortY: doorEntry.sortY,
        tie: 1,
        sortX: doorEntry.sortX,
        draw: doorEntry.draw,
      });
    }

    // 3f. 玻璃隔断窗格前景（跳过已开启/半开门洞 X 区间，并按玻璃底脚 y=225 参与统一 Y-Sort）
    const openDoorExcludes = this.game.getOpenDoorExcludeXRanges();
    queue.push({
      sortY: 225,
      tie: 1,
      sortX: 0,
      draw: (c) => officeAtlas.drawGlassPartitionForeground(c, openDoorExcludes),
    });

    // 3g. 游戏模式：Muse 主管室行政桌（拆分为靠背+桌面）与主角 Muse 精灵共同进入统一 Y-Sort 队列
    if (this.gameMode) {
      const muse = MANAGER_OFFICES[1];
      const showSplitDesk = this.game.isMuseSpriteReady || !this.game.player.isSeated;
      if (showSplitDesk) {
        queue.push({
          sortY: MUSE_SEAT_POS.y - 6,
          tie: 0,
          sortX: muse.deskAnchorX,
          draw: (c) => {
            officeAtlas.drawDeskExecSplit(c, muse.deskAnchorX, MUSE_DESK_EXEC_Y, "chair", 1);
          },
        });
        queue.push({
          sortY: MUSE_DESK_EXEC_Y,
          tie: 1,
          sortX: muse.deskAnchorX,
          draw: (c) => {
            officeAtlas.drawDeskExecSplit(c, muse.deskAnchorX, MUSE_DESK_EXEC_Y, "desk", 1);
          },
        });
      }
      queue.push({
        sortY: this.game.player.y,
        tie: 2,
        sortX: this.game.player.x,
        draw: (c) => this.game.drawPlayer(c, now, this.reducedMotion),
      });
    }

    queue.sort((a, b) => a.sortY - b.sortY || a.tie - b.tie || a.sortX - b.sortX);
    for (let i = 0; i < queue.length; i++) {
      queue[i].draw(ctx);
    }

    // 4. 顶层窗光 + 全局暖色蒙版 + 环境微动效
    this.drawAtmosphereOverlays(ctx, now * 0.001);

    if (this.gameMode) {
      this.game.drawOverlays(ctx, now);
    }
  }

  // ---------- DIY 交互顶层（瓦片网格 + 选中高亮框 + 半透明虚影 + 绿/红合法性提示 + 朝向箭头） ----------
  private drawDiyOverlay(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.imageSmoothingEnabled = false;

    // 1. 细腻 20×20px 瓦片辅助网格线
    ctx.strokeStyle = "rgba(255, 240, 206, 0.14)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let gx = 1; gx < GRID_COLS; gx++) {
      const x = gx * TILE_SIZE + 0.5;
      ctx.moveTo(x, TILE_SIZE);
      ctx.lineTo(x, SCENE_H - TILE_SIZE);
    }
    for (let gy = 1; gy < GRID_ROWS; gy++) {
      const y = gy * TILE_SIZE + 0.5;
      ctx.moveTo(TILE_SIZE, y);
      ctx.lineTo(SCENE_W - TILE_SIZE, y);
    }
    ctx.stroke();

    // 1b. 经理室玻璃隔断禁放带（gy=8..11）斜纹提示
    ctx.save();
    ctx.fillStyle = "rgba(148, 104, 56, 0.12)";
    for (let gy = 8; gy <= 11; gy++) {
      for (let gx = 1; gx <= 36; gx++) {
        ctx.fillRect(gx * TILE_SIZE, gy * TILE_SIZE, TILE_SIZE, TILE_SIZE);
      }
    }
    ctx.strokeStyle = "rgba(214, 148, 72, 0.28)";
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    ctx.strokeRect(TILE_SIZE + 0.5, 8 * TILE_SIZE + 0.5, 36 * TILE_SIZE - 1, 4 * TILE_SIZE - 1);
    ctx.setLineDash([]);
    ctx.restore();

    // 2. 当前选中物件的金黄色虚线框
    if (this.selectedId && !this.draggingItem) {
      const sel = this.layoutItems.find((i) => i.id === this.selectedId);
      if (sel) {
        const { w, h } = getEffectiveDimensions(sel.itemId, sel.rotation);
        const rx = sel.gridX * TILE_SIZE;
        const ry = sel.gridY * TILE_SIZE;
        const rw = w * TILE_SIZE;
        const rh = h * TILE_SIZE;
        ctx.fillStyle = "rgba(255, 214, 102, 0.16)";
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeStyle = "#ffd666";
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(rx + 1, ry + 1, rw - 2, rh - 2);
        ctx.setLineDash([]);
        this.drawRotationBadge(ctx, rx + rw - 11, ry + 11, sel.rotation);
      }
    }

    // 3. 拖拽中 / 摆放中的半透明虚影（Ghost Preview）与绿/红可放置网格提示
    const activeItemId = this.draggingItem ? this.draggingItem.itemId : this.placingItemId;
    if (activeItemId && this.ghostVisible) {
      const spec = FURNITURE_CATALOG[activeItemId];
      const { w, h, frameId, flipX } = getEffectiveDimensions(activeItemId, this.ghostRotation);
      const gx = this.ghostGridX;
      const gy = this.ghostGridY;
      const rx = gx * TILE_SIZE;
      const ry = gy * TILE_SIZE;
      const rw = w * TILE_SIZE;
      const rh = h * TILE_SIZE;

      // 绿/红瓦片占格高亮
      ctx.fillStyle = this.ghostValid ? "rgba(74, 222, 128, 0.34)" : "rgba(248, 113, 113, 0.40)";
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = this.ghostValid ? "#4ade80" : "#f87171";
      ctx.lineWidth = 2;
      ctx.strokeRect(rx + 1, ry + 1, rw - 2, rh - 2);

      // 不可放置时画醒目红叉
      if (!this.ghostValid) {
        ctx.strokeStyle = "rgba(255, 235, 235, 0.85)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(rx + 5, ry + 5);
        ctx.lineTo(rx + rw - 5, ry + rh - 5);
        ctx.moveTo(rx + rw - 5, ry + 5);
        ctx.lineTo(rx + 5, ry + rh - 5);
        ctx.stroke();
      }

      // 半透明物件虚影（底部中心锚点对齐）
      const anchorX = rx + rw / 2;
      const anchorY = ry + rh + (spec?.offsetY ?? 0);
      officeAtlas.drawFrame(ctx, "furniture", frameId, anchorX, anchorY, {
        flipX,
        alpha: this.ghostValid ? 0.78 : 0.48,
        shadow: false,
      });

      // 旋转朝向角标
      this.drawRotationBadge(ctx, rx + rw - 11, ry + 11, this.ghostRotation);
    }

    ctx.restore();
  }

  private drawRotationBadge(ctx: CanvasRenderingContext2D, cx: number, cy: number, rot: RotationDeg): void {
    ctx.save();
    ctx.fillStyle = "rgba(38, 22, 10, 0.88)";
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#f4d69c";
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.translate(cx, cy);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.fillStyle = "#ffe6a8";
    ctx.beginPath();
    ctx.moveTo(0, 4);
    ctx.lineTo(-3.5, -2.5);
    ctx.lineTo(3.5, -2.5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // ---------- 名牌 + 气泡坐标同步（含同行双人并排轻推避让与气泡优先级退让） ----------
  private syncLabelPositions(): void {
    if (this.gameMode && this.game.isOutdoors) return;
    const scaleX = this.displayW / SCENE_W;
    const scaleY = this.displayH / SCENE_H;

    interface PendingLabel {
      agent: OfficeAgentInput;
      st: AgentState;
      nodes: AgentLabelNodes;
      pxX: number;
      pxY: number;
      below: boolean;
    }

    const items: PendingLabel[] = [];

    for (const agent of currentAgents) {
      const st = agentStates.get(agent.key);
      const nodes = this.labels.get(agent.key);
      if (!st || !nodes) continue;

      const seat = this.seats[st.seatIdx];
      const atDesk = st.mode === "work" || st.mode === "desk-idle";
      const anchorX = st.x;
      let anchorY = st.y - 40;
      let below = false;

      if (atDesk && seat) {
        if (seat.side === "north") {
          anchorY = st.y - 30;
        } else {
          anchorY = st.y + 6;
          below = true;
        }
      }

      const pxX = Math.round(clamp(anchorX * scaleX, 38, this.displayW - 38));
      const pxY = Math.round(clamp(anchorY * scaleY, 18, this.displayH - 10));
      items.push({ agent, st, nodes, pxX, pxY, below });
    }

    // 双向防叠字避让：
    // - 同行并排（沙发双人并坐 / 咖啡吧双人并立，|dx| >= 6）：自动横向微推胶囊名牌；
    // - 同列上下工位邻近（上组南排椅底 vs 下组北排头顶，|dx| < 6）：自动纵向微收，保持严格居中对齐角色！
    const pillH = 15 * Math.max(0.85, Math.min(1.25, scaleY));
    const baseSepX = 50 * Math.max(0.85, Math.min(1.25, scaleX));
    const baseSepY = pillH + 2.5;

    const resolveLabelCollisions = (): void => {
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i];
          const b = items[j];
          const crowded =
            (a.st.x > 700 && a.st.y > 175) ||
            (b.st.x > 700 && b.st.y > 175) ||
            (Math.abs(a.st.x - b.st.x) < 42 && Math.abs(a.st.y - b.st.y) < 52);
          const bubbleBusy = Boolean(a.st.bubble) || Boolean(b.st.bubble);
          const sepBoost = crowded ? 1.24 : bubbleBusy ? 1.12 : 1;
          const minSepX = baseSepX * sepBoost;
          const minSepY = baseSepY * sepBoost;
          const cyA = a.below ? a.pxY + pillH * 0.5 : a.pxY - pillH * 0.5;
          const cyB = b.below ? b.pxY + pillH * 0.5 : b.pxY - pillH * 0.5;
          const dy = cyB - cyA;
          const dx = b.pxX - a.pxX;
          if (Math.abs(dy) < minSepY && Math.abs(dx) < minSepX) {
            if (Math.abs(dx) < 8 * scaleX) {
              const pushY = (minSepY - Math.abs(dy)) * 0.5;
              if (dy >= 0) {
                a.pxY -= pushY;
                b.pxY += pushY;
              } else {
                a.pxY += pushY;
                b.pxY -= pushY;
              }
            } else {
              const pushX = (minSepX - Math.abs(dx)) * 0.5;
              if (dx >= 0) {
                a.pxX = clamp(a.pxX - pushX, 34, this.displayW - 34);
                b.pxX = clamp(b.pxX + pushX, 34, this.displayW - 34);
              } else {
                a.pxX = clamp(a.pxX + pushX, 34, this.displayW - 34);
                b.pxX = clamp(b.pxX - pushX, 34, this.displayW - 34);
              }
            }
          }
        }
      }
    };

    for (let pass = 0; pass < 4; pass++) resolveLabelCollisions();

    for (const { agent, st, nodes, pxX, pxY, below } of items) {
      const hasBubble = Boolean(st.bubble) && !this.diyMode;
      const bubbleLift = hasBubble ? (below ? -7 : 7) * scaleY : 0;
      nodes.root.classList.toggle("is-below", below);
      const labelX = Math.round(pxX);
      const labelY = Math.round(pxY + bubbleLift);
      nodes.root.style.transform = `translate3d(${labelX}px, ${labelY}px, 0)`;
      nodes.root.style.zIndex =
        this.hoveredKey === agent.key
          ? "900"
          : agent.active
            ? "750"
            : String(Math.round(100 + st.y));

      // 气泡优先级避让：显示气泡时铭牌退让并略外推，避免拥挤区互相压盖
      nodes.root.classList.toggle("has-bubble", hasBubble);
      nodes.root.classList.toggle("is-crowded", st.x > 700 && st.y > 170);
      const plateNudge = hasBubble ? (below ? 5 : -5) * scaleY : 0;
      nodes.plate.style.transform =
        plateNudge && !(agent.active || this.hoveredKey === agent.key)
          ? `translateY(${Math.round(plateNudge)}px)`
          : "";
      if (nodes.lastBubble !== (hasBubble ? st.bubble : "")) {
        nodes.lastBubble = hasBubble ? st.bubble : "";
        if (hasBubble) {
          nodes.bubble.textContent = st.bubble;
          nodes.bubble.classList.add("is-visible");
        } else {
          nodes.bubble.classList.remove("is-visible");
        }
      }
    }
  }

  // ---------- 帧渲染（三层缓存架构） ----------
  private renderFrame(now: number): void {
    if (this.diyMode) {
      // DIY 装修模式：若正在弹跳或中层变脏则刷新中层，拖拽移动时零全图重绘！
      if (this.diyMidDirty || this.bounceById.size > 0) {
        this.renderWorldTo(this.diyMidCtx, now, this.draggingItem?.id);
        this.diyMidDirty = false;
      }
      this.workCtx.imageSmoothingEnabled = false;
      this.workCtx.drawImage(this.diyMidCanvas, 0, 0);
      this.drawDiyOverlay(this.workCtx);
      this.blitWorkToDisplay();
      return;
    }

    this.renderWorldTo(this.workCtx, now);
    this.blitWorkToDisplay();
  }

  // ---------- 动态双帧率 RAF 主循环（观察 30 FPS / 装修 60 FPS） ----------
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
    if (document.hidden || !this.hostEl || !this.hostEl.isConnected) {
      this.stopLoop();
      return;
    }

    this.rafId = requestAnimationFrame(this.frame);

    // 动态双帧率门控：观察模式严格 30 FPS 封顶；DIY 装修模式放开至 60 FPS 跟手！
    const minFrameMs = this.diyMode ? OfficeAtlasEngine.DIY_FRAME_MS : OfficeAtlasEngine.OBS_FRAME_MS;
    if (this.lastFpsGate > 0 && now - this.lastFpsGate < minFrameMs - 0.5) {
      return;
    }
    this.lastFpsGate = now;

    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    // SPEC §27.2：若注册了绑定状态解析器，每 250ms 自动对齐状态（确保绑定/解绑 500ms 内无需刷新同步）
    if (managerBindingResolver && now - this.lastBindingCheckAt >= 250) {
      this.lastBindingCheckAt = now;
      const latest = managerBindingResolver();
      currentManagerBindings = new Map(latest.map((b) => [b.managerId, b]));
      this.syncManagerBindings(false);
    }

    const footprints = this.collectEmployeeFootprints();

    // 装修模式暂停角色走动与粒子飘动（SPEC §10.3），聚焦拖拽跟手
    if (!this.diyMode && !this.reducedMotion) {
      this.tickManagersAndParticles(now, dt);
      if (!this.gameMode || this.game.player.scene === "office") {
        for (const agent of currentAgents) {
          const st = agentStates.get(agent.key);
          if (st) this.tickAgent(st, now, dt);
        }
      }
      if (this.gameMode) {
        this.game.setAgents(currentAgents);
        this.game.tick(now, dt, this.reducedMotion, footprints);
      } else {
        this.game.tickDoorsOnly(now, footprints);
      }
    } else if (this.reducedMotion) {
      for (const agent of currentAgents) {
        const st = agentStates.get(agent.key);
        if (st && st.egg !== null) this.clearEgg(st, now, false);
      }
      if (!this.gameMode && !this.diyMode) {
        this.game.tickDoorsOnly(now, footprints);
      }
    }

    if (this.gameMode && (this.diyMode || this.reducedMotion)) {
      this.game.setAgents(currentAgents);
      this.game.tick(now, dt, this.reducedMotion, footprints);
    }

    this.renderFrame(now);
    if (!this.diyMode) {
      this.labelsEl.classList.toggle("is-game-dimmed", this.gameMode);
      const inCity = this.gameMode && this.game.isOutdoors;
      this.labelsEl.hidden = inCity;
      this.managerA11yEl.hidden = inCity;
      this.syncLabelPositions();
      this.syncCharacterCardPosition();
    }
  };
}

export function resolveOfficeAgentTaskText(key: string, agent: OfficeAgentInput): string {
  const st = agentStates.get(key);
  if (!st || agent.presence === "offline") return "待命";
  if (agent.active) return "正在回复单聊…";
  if (st.egg) {
    if (st.egg === "snack") return "零食小憩中";
    if (st.egg === "spin") return "转椅子摸鱼中";
    if (st.egg === "yawn") return "打哈欠伸懒腰";
    if (st.egg === "peek") return "隔板后偷瞄中";
  }
  if (st.mode === "away") {
    if (st.awayAction === "coffee") return "咖啡角休息中";
    if (st.awayAction === "sofa") return "休息区放松中";
    if (st.awayAction === "printer") return "打印区取件中";
    if (st.awayAction === "stretch") return "伸展放松中";
    if (st.awayAction === "browse") return "茶水间闲逛中";
    return "离开工位中";
  }
  if (st.mode === "walk" || st.mode === "standup" || st.mode === "sitdown") {
    return st.returningHome ? "返回工位中…" : "走动中…";
  }
  if (st.mode === "desk-idle") return "工位待机摸鱼中";
  return "工位专注工作中";
}

let engine: OfficeAtlasEngine | null = null;

/** SPEC §27.2：实时更新管理者账号绑定状态（无需刷新页面，即时生效 < 500ms） */
export function setOfficeManagerBindings(bindings: readonly OfficeManagerBinding[]): void {
  currentManagerBindings = new Map(bindings.map((b) => [b.managerId, b]));
  engine?.syncManagerBindings(false);
}

export function getOfficeManagerBindings(): readonly OfficeManagerBinding[] {
  return Array.from(currentManagerBindings.values());
}

/** 可选：注册绑定状态轮询解析器（每 250ms 兜底对齐，确保绑定/解绑 <= 500ms 同步） */
export function setOfficeManagerBindingResolver(
  resolver: (() => OfficeManagerBinding[]) | null,
): void {
  managerBindingResolver = resolver;
  if (resolver) {
    setOfficeManagerBindings(resolver());
  }
}

// ---------- 导出的 DOM 外壳与启动入口（契约完全不变） ----------
export function renderOfficeHtml(
  agents: OfficeAgentInput[],
  page: number,
  pageCount: number,
  total: number,
  onlineCount: number,
  managerBindings?: readonly OfficeManagerBinding[],
): string {
  currentAgents = agents;
  if (managerBindings) {
    currentManagerBindings = new Map(managerBindings.map((b) => [b.managerId, b]));
  }

  const hotspots = agents
    .map(
      (agent) => `
    <button class="office-hotspot" data-office-key="${esc(agent.key)}"
      data-provider-id="${esc(agent.providerId)}" data-switch-uuid="${esc(agent.uuid)}"
      type="button" tabindex="-1" aria-hidden="true"></button>`,
    )
    .join("");

  const diyActive = engine?.isDiyMode ?? false;
  const gameActive = engine?.isGameMode ?? false;

  return `
  <section class="office-wrap">
    <div class="office-head">
      <div class="office-title">办公室 <span>${total} 位员工 · ${onlineCount} 位在线</span></div>
      <div class="office-head-right">
        <span class="office-hint">点同事弹出角色卡片 · 游戏模式可操控 Muse 探索</span>
        <button class="office-game-toggle ${gameActive ? "is-active" : ""}" data-office-game-toggle type="button" aria-pressed="${gameActive}" ${diyActive ? "disabled" : ""}>
          ${gameActive ? "✓ 退出游戏" : "🎮 游戏模式"}
        </button>
        <button class="office-diy-toggle ${diyActive ? "is-active" : ""}" data-office-diy-toggle type="button" aria-pressed="${diyActive}" ${gameActive ? "disabled" : ""}>
          ${diyActive ? "✓ 完成装修" : "🛠 装修模式"}
        </button>
        ${
          pageCount > 1
            ? `
          <button class="office-page-btn" data-office-page="-1" type="button" ${page <= 0 ? "disabled" : ""}>‹ 上一间</button>
          <span class="office-page-info">${page + 1} / ${pageCount}</span>
          <button class="office-page-btn" data-office-page="1" type="button" ${page >= pageCount - 1 ? "disabled" : ""}>下一间 ›</button>`
            : ""
        }
      </div>
    </div>
    <div class="office-scene">
      <div class="office-canvas"></div>
      ${agents.length ? "" : `<div class="office-empty">还没有员工入驻，先添加一个账号吧</div>`}
      ${hotspots}
    </div>
  </section>`;
}

/** 「打开对话」仍走原 .office-hotspot + data-switch-uuid 契约 */
export function triggerOfficeHotspotChat(key: string): void {
  const selector = `.office-hotspot[data-office-key="${CSS.escape(key)}"]`;
  document.querySelector<HTMLButtonElement>(selector)?.click();
}

export function startOfficeAnimations(): void {
  const el = document.querySelector<HTMLElement>(".office-canvas");
  if (!el) return;
  try {
    if (!engine) {
      engine = new OfficeAtlasEngine();
    }
    engine.attach(el);

    const toggleBtn = document.querySelector<HTMLButtonElement>("[data-office-diy-toggle]");
    if (toggleBtn && !toggleBtn.dataset.bound) {
      toggleBtn.dataset.bound = "1";
      toggleBtn.addEventListener("click", () => {
        engine?.toggleDiyMode();
      });
    }
    const gameBtn = document.querySelector<HTMLButtonElement>("[data-office-game-toggle]");
    if (gameBtn && !gameBtn.dataset.bound) {
      gameBtn.dataset.bound = "1";
      gameBtn.addEventListener("click", () => {
        engine?.toggleGameMode();
      });
    }
    engine.syncHeaderDiyButton();
    engine.syncHeaderGameButton();
  } catch (err) {
    console.error("[office-atlas] Canvas init failed:", err);
  }
}
