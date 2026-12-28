// SPEC-actions §25：办公室游戏模式（主角 Muse、A*、四门、城市外景、随机事件）

import cityExteriorUrl from "./assets/city-exterior.png";
import {
  advanceWalkStride,
  computeWalkBodyMotion,
  officeAtlas,
  SCENE_H,
  SCENE_W,
  WALK_SPEED_PX,
  type WalkFacing,
} from "./office-atlas";
import {
  applyGamePlayerNavOverrides,
  findNavPath,
  MANAGER_OFFICES,
  NAV_CELL,
  NAV_H,
  NAV_W,
  type FacingDir,
  type NavGrid,
  type PlacedFurniture,
} from "./office-layout";
import type { OfficeAgentInput } from "./office";
import type { OfficeCharacterCardTarget } from "./office-character-card";

export type GameScene = "office" | "city";

export const CITY_WALK_SPEED_PX = 76;
export const OFFICE_EXIT_RECT = { x: 440, y: 502, w: 80, h: 28 } as const;
export const CITY_RETURN_RECT = { x: 418, y: 198, w: 124, h: 48 } as const;
export const CITY_SPAWN = { x: 480, y: 240 } as const;

const DOOR_OPEN_DIST = 48;
const DOOR_CLOSE_DIST = 40;
const DOOR_ANIM_MS = 220;
const DOOR_CLOSE_DELAY_MS = 350;
const PROX_CARD_ENTER = 44;
const PROX_CARD_EXIT = 64;
const PROX_DWELL_MS = 180;
const EVENT_COOLDOWN_MIN = 45_000;
const EVENT_COOLDOWN_MAX = 90_000;
const FADE_MS = 300;
const TARGET_MARKER_PHASE_MS = 900;

interface ManagerDoorState {
  id: string;
  cx: number;
  cy: number;
  open: number; // 0..1
  openTarget: number;
  animStart: number;
  closeScheduledAt: number;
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
  standMode: "idle" | "standup";
  standT: number;
  scene: GameScene;
  goalMarker: { x: number; y: number } | null;
  markerPhase: number;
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
}

export interface ActiveGameEvent {
  kind: string;
  label: string;
  until: number;
  x: number;
  y: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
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

const MANAGER_DOOR_DEFS = MANAGER_OFFICES.map((m) => ({
  id: m.id,
  cx: m.cx,
  cy: 222,
}));

function applyManagerDoorPassage(grid: NavGrid, door: ManagerDoorState): void {
  const x0 = door.cx - 14;
  const x1 = door.cx + 14;
  const y0 = 198;
  const y1 = 236;
  const gx0 = Math.max(0, Math.floor(x0 / NAV_CELL));
  const gx1 = Math.min(NAV_W - 1, Math.floor((x1 - 1) / NAV_CELL));
  const gy0 = Math.max(0, Math.floor(y0 / NAV_CELL));
  const gy1 = Math.min(NAV_H - 1, Math.floor((y1 - 1) / NAV_CELL));
  for (let gy = gy0; gy <= gy1; gy++) {
    for (let gx = gx0; gx <= gx1; gx++) {
      grid.blocked[gy * NAV_W + gx] = 0;
    }
  }
}

function museMoveFrameId(facing: FacingDir, frameIndex: number): string {
  const map: Record<FacingDir, string> = { down: "d", up: "u", left: "l", right: "r" };
  const fi = frameIndex % 4;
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
  private doors: ManagerDoorState[] = [];
  private fade = 0;
  private fadeDir: 0 | 1 | -1 = 0;
  private pendingScene: GameScene | null = null;
  private cityImage: HTMLImageElement | null = null;
  private cityReady = false;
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

  constructor() {
    const muse = MANAGER_OFFICES[1];
    this.player = {
      x: muse.deskAnchorX,
      y: muse.deskAnchorY,
      facing: "down",
      path: [],
      speed: 0,
      stridePhase: 0,
      frameIndex: 0,
      pendingFacing: null,
      pendingFacingAt: 0,
      isSeated: true,
      standMode: "idle",
      standT: 0,
      scene: "office",
      goalMarker: null,
      markerPhase: 0,
    };
    this.doors = MANAGER_DOOR_DEFS.map((d) => ({
      id: d.id,
      cx: d.cx,
      cy: d.cy,
      open: 0,
      openTarget: 0,
      animStart: 0,
      closeScheduledAt: 0,
    }));
    void this.loadCityImage();
  }

  private async loadCityImage(): Promise<void> {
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

  get isActive(): boolean {
    return this.active;
  }

  get fadeAlpha(): number {
    return this.fade;
  }

  get currentEvent(): ActiveGameEvent | null {
    return this.event;
  }

  bindCallbacks(cb: GameProximityCallbacks): void {
    this.callbacks = cb;
  }

  setAgents(agents: OfficeAgentInput[]): void {
    this.agents = agents;
  }

  setOfficeNavGrid(grid: NavGrid): void {
    this.officeGridBase = grid;
  }

  setLayoutItems(items: readonly PlacedFurniture[]): void {
    this.layoutItems = items;
  }

  activate(): void {
    this.active = true;
    const muse = MANAGER_OFFICES[1];
    const p = this.player;
    p.x = muse.deskAnchorX;
    p.y = muse.deskAnchorY;
    p.facing = "down";
    p.path = [];
    p.speed = 0;
    p.stridePhase = 0;
    p.frameIndex = 0;
    p.isSeated = true;
    p.standMode = "idle";
    p.standT = 0;
    p.scene = "office";
    p.goalMarker = null;
    this.fade = 0;
    this.fadeDir = 0;
    this.pendingScene = null;
    this.proxKey = null;
    this.proxMgrIdx = null;
    this.proxCardOpen = false;
    this.nextEventAt = performance.now() + rand(EVENT_COOLDOWN_MIN, EVENT_COOLDOWN_MAX);
    if (!this.cityGrid) this.cityGrid = buildCityNavGrid();
  }

  deactivate(): void {
    this.active = false;
    this.callbacks?.closeCard();
    this.proxCardOpen = false;
    this.event = null;
  }

  private workingGrid(): NavGrid | null {
    const base = this.player.scene === "city" ? this.cityGrid : this.officeGridBase;
    if (!base) return null;
    if (!this.navWorking) {
      this.navWorking = cloneGrid(base);
    } else {
      this.navWorking.blocked.set(base.blocked);
      this.navWorking.cost.set(base.cost);
    }
    if (this.player.scene === "office") {
      applyGamePlayerNavOverrides(this.navWorking, this.layoutItems);
      for (const door of this.doors) {
        applyManagerDoorPassage(this.navWorking, door);
      }
    }
    return this.navWorking;
  }

  handleSceneClick(sx: number, sy: number, reducedMotion: boolean): void {
    if (!this.active || this.fadeDir !== 0) return;
    if (this.player.standMode === "standup") return;

    const grid = this.workingGrid();
    if (!grid) return;

    const gx = clamp(Math.floor(sx / NAV_CELL), 0, NAV_W - 1);
    const gy = clamp(Math.floor(sy / NAV_CELL), 0, NAV_H - 1);
    let goal = nearestWalkableGoal(grid, gx, gy);
    if (!goal) return;
    const goalX = goal[0] * NAV_CELL + NAV_CELL / 2;
    const goalY = goal[1] * NAV_CELL + NAV_CELL / 2;

    if (this.player.isSeated) {
      this.player.isSeated = false;
      this.player.standMode = "standup";
      this.player.standT = 0;
      const muse = MANAGER_OFFICES[1];
      this.player.path = [];
      this.player.goalMarker = { x: goalX, y: goalY };
      // 起身完成后从椅前站位出发
      this.player.facing = "down";
      this.player.x = muse.deskAnchorX;
      this.player.y = muse.deskAnchorY + 18;
      void goalX;
      void reducedMotion;
      return;
    }

    const path = findNavPath(grid, this.player.x, this.player.y, goalX, goalY);
    if (!path) return;
    this.player.path = path;
    this.player.goalMarker = { x: goalX, y: goalY };
    this.player.markerPhase = 0;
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
    if (now - p.pendingFacingAt >= 100) {
      p.facing = candidate;
      p.pendingFacing = null;
    }
  }

  tick(now: number, dt: number, reducedMotion: boolean): void {
    if (!this.active) return;

    this.tickFade(now, dt);
    this.tickDoors(now, dt);
    this.tickStandUp(now, dt, reducedMotion);
    this.tickWalk(now, dt);
    this.tickSceneTriggers();
    this.tickProximity(now);
    this.tickRandomEvents(now);
    this.tickPetals(dt, reducedMotion);
  }

  private tickFade(_now: number, dt: number): void {
    if (this.fadeDir === 0) return;
    const step = dt / (FADE_MS / 1000);
    this.fade += step * this.fadeDir;
    if (this.fade >= 1 && this.fadeDir > 0) {
      this.fade = 1;
      if (this.pendingScene) {
        this.player.scene = this.pendingScene;
        this.pendingScene = null;
        if (this.player.scene === "city") {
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
        this.player.goalMarker = null;
        this.callbacks?.closeCard();
        this.proxCardOpen = false;
      }
      this.fadeDir = -1;
    } else if (this.fade <= 0 && this.fadeDir < 0) {
      this.fade = 0;
      this.fadeDir = 0;
    }
  }

  private beginSceneSwitch(next: GameScene): void {
    if (this.fadeDir !== 0) return;
    this.pendingScene = next;
    this.fadeDir = 1;
    this.player.path = [];
    this.player.speed = 0;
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
        p.standMode !== "standup"
      ) {
        this.beginSceneSwitch("city");
      }
    } else {
      const r = CITY_RETURN_RECT;
      const cx = r.x + r.w / 2;
      const cy = r.y + r.h / 2;
      if (Math.abs(p.x - cx) < r.w / 2 && Math.abs(p.y - cy) < r.h / 2 && !p.path.length) {
        this.beginSceneSwitch("office");
      }
    }
  }

  private tickDoors(now: number, _dt: number): void {
    if (this.player.scene !== "office") return;
    const px = this.player.x;
    const py = this.player.y;
    for (const door of this.doors) {
      const dist = Math.hypot(px - door.cx, py - door.cy);
      const onPathNearDoor = this.player.path.length > 0 && dist <= DOOR_OPEN_DIST + 20;
      if (dist <= DOOR_OPEN_DIST || onPathNearDoor) {
        door.openTarget = 1;
        door.closeScheduledAt = 0;
        if (door.open < 1) {
          const elapsed = now - door.animStart;
          door.open = clamp(elapsed / DOOR_ANIM_MS, 0, 1);
        } else {
          door.open = 1;
        }
        if (door.open === 0) door.animStart = now;
      } else if (dist > DOOR_CLOSE_DIST) {
        if (!door.closeScheduledAt) door.closeScheduledAt = now + DOOR_CLOSE_DELAY_MS;
        if (now >= door.closeScheduledAt) {
          door.openTarget = 0;
          const elapsed = now - door.animStart;
          door.open = clamp(1 - elapsed / DOOR_ANIM_MS, 0, 1);
          if (door.open === 0) door.closeScheduledAt = 0;
          else if (door.open === 1) door.animStart = now;
        }
      } else {
        door.animStart = now;
      }
      if (door.openTarget === 1 && door.open < 1) {
        door.open = clamp((now - door.animStart) / DOOR_ANIM_MS, 0, 1);
      } else if (door.openTarget === 0 && door.open > 0) {
        door.open = clamp(1 - (now - door.animStart) / DOOR_ANIM_MS, 0, 1);
      }
    }
  }

  private tickStandUp(now: number, dt: number, reducedMotion: boolean): void {
    const p = this.player;
    if (!p.isSeated && p.standMode === "standup") {
      p.standT += dt;
      const standDur = 0.22;
      if (p.standT >= standDur) {
        p.standMode = "idle";
        const muse = MANAGER_OFFICES[1];
        p.x = muse.deskAnchorX;
        p.y = muse.deskAnchorY + 20;
        if (p.goalMarker) {
          const grid = this.workingGrid();
          if (grid) {
            const path = findNavPath(grid, p.x, p.y, p.goalMarker.x, p.goalMarker.y);
            if (path) p.path = path;
          }
        }
      }
      void now;
      void reducedMotion;
    }
  }

  private tickWalk(now: number, dt: number): void {
    const p = this.player;
    if (p.isSeated || p.standMode === "standup" || !p.path.length) {
      p.speed = 0;
      if (!p.path.length && !p.isSeated) {
        const stride = advanceWalkStride(p.stridePhase, 0, 0);
        p.stridePhase = stride.stridePhase;
        p.frameIndex = stride.frameIndex;
      }
      return;
    }

    const maxSpeed = p.scene === "city" ? CITY_WALK_SPEED_PX : WALK_SPEED_PX;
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
      }
      return;
    }

    const targetSpeed = p.path.length === 1 && dist < 16 ? maxSpeed * 0.65 : maxSpeed;
    p.speed += (targetSpeed - p.speed) * Math.min(1, dt * 8);
    const step = Math.min(dist, p.speed * dt);
    p.x += (dx / dist) * step;
    p.y += (dy / dist) * step;
    const stride = advanceWalkStride(p.stridePhase, step, p.speed);
    p.stridePhase = stride.stridePhase;
    p.frameIndex = stride.frameIndex;
    this.updateFacing(dx, dy, dist, now);
    p.markerPhase += dt * 1000;
  }

  private tickProximity(now: number): void {
    const cb = this.callbacks;
    if (!cb || this.fadeDir !== 0) return;
    const p = this.player;
    if (p.isSeated || p.standMode === "standup") return;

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
        } else if (nearestMgr !== null) {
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
    this.event = { kind: chosen.kind, label: chosen.label, until: now + 4200, x: chosen.x, y: chosen.y };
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

  drawOverlays(ctx: CanvasRenderingContext2D, _now: number): void {
    if (!this.active) return;
    const p = this.player;

    if (p.scene === "office") {
      for (const door of this.doors) {
        if (door.open <= 0.02) continue;
        const w = 24 * door.open;
        ctx.save();
        ctx.fillStyle = `rgba(200, 230, 255, ${(0.35 * door.open).toFixed(2)})`;
        ctx.fillRect(Math.round(door.cx - w / 2), Math.round(door.cy - 10), Math.round(w), 20);
        ctx.restore();
      }
      this.drawExitMat(ctx);
    } else {
      this.drawCityReturnMat(ctx);
    }

    if (p.goalMarker) {
      const phase = (p.markerPhase % TARGET_MARKER_PHASE_MS) / TARGET_MARKER_PHASE_MS;
      const pulse = 0.55 + 0.45 * Math.sin(phase * Math.PI * 2);
      const s = 8 + pulse * 4;
      const gx = Math.round(p.goalMarker.x - s / 2);
      const gy = Math.round(p.goalMarker.y - s / 2);
      ctx.save();
      ctx.strokeStyle = `rgba(107, 142, 112, ${(0.55 + pulse * 0.4).toFixed(2)})`;
      ctx.lineWidth = 2;
      ctx.strokeRect(gx, gy, Math.round(s), Math.round(s));
      ctx.restore();
    }

    if (this.event?.label) {
      ctx.save();
      ctx.font = 'bold 11px "Segoe UI", "PingFang SC", system-ui, sans-serif';
      ctx.fillStyle = "rgba(60, 35, 20, 0.92)";
      ctx.textAlign = "center";
      const tx = Math.round(this.event.x);
      const ty = Math.round(this.event.y);
      const pad = 6;
      const tw = ctx.measureText(this.event.label).width + pad * 2;
      ctx.fillStyle = "rgba(255, 253, 247, 0.94)";
      ctx.fillRect(tx - tw / 2, ty - 14, tw, 18);
      ctx.strokeStyle = "#7a4e2d";
      ctx.strokeRect(tx - tw / 2 + 0.5, ty - 14 + 0.5, tw - 1, 17);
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

  drawPlayer(ctx: CanvasRenderingContext2D, _now: number, reducedMotion: boolean): void {
    if (!this.active) return;
    const p = this.player;

    if (p.isSeated) {
      const frameId = "muse_desk_0";
      const muse = MANAGER_OFFICES[1];
      officeAtlas.drawFrame(ctx, "managers", frameId, muse.deskAnchorX, muse.deskAnchorY, {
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

    if (p.standMode === "standup") {
      const u = clamp(p.standT / 0.22, 0, 1);
      const dy = Math.round(-6 * (1 - u));
      officeAtlas.drawFrame(ctx, "managers", "muse_idle_down", p.x, p.y + dy, {
        scaleX: 0.88,
        scaleY: 0.88 + u * 0.04,
        shadow: true,
        shadowAlpha: 0.22,
      });
      return;
    }

    const motion = computeWalkBodyMotion(p.stridePhase, p.facing as WalkFacing);
    const frameId = museMoveFrameId(p.facing, p.frameIndex);
    const bobY = reducedMotion ? 0 : motion.bobY;
    officeAtlas.drawFrame(ctx, "managers", frameId, p.x, p.y + bobY, {
      scaleX: 0.88 * motion.scaleX,
      scaleY: 0.88 * motion.scaleY,
      shadow: true,
      shadowAlpha: motion.shadowAlpha,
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
    ctx.fillStyle = "#fffdf7";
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
    ctx.fillStyle = "#fffdf7";
    ctx.textAlign = "center";
    ctx.fillText("回办公室", r.x + r.w / 2, r.y + 8);
    ctx.restore();
  }
}