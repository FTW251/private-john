// PNG 图集精灵加载与硬边切片渲染层（SpriteAtlas）
// - 统一加载 1 张底图（REF-08 处理）+ 3 张透明底 PNG 大图集（主管 / 家具 / 员工）+ JSON 坐标表
// - 渲染层实时离屏去毛边与色键净化（不重画磁盘素材）：清理桌底/沙发底残留浅色纸面阴影块 + 边缘 1px Alpha 收缩 + 杂边去晕染色
// - 底部深暖棕柔和接触投影 rgba(55, 32, 16, 0.28)（含柔化半影，向右下/下方偏移 2–4px），支持圆角矩形与椭圆双形态
// - 渲染时强制 ctx.imageSmoothingEnabled = false，严格按底部中心锚点（ax, ay）对齐防抖

import atlasData from "./assets/office-atlas.json";
import bgUrl from "./assets/office-bg.jpg";

const GLASS_FOREGROUND_SRC = { x0: 19, y0: 157, x1: 728, y1: 226 } as const;
import managersUrl from "./assets/atlas-managers.png";
import furnitureUrl from "./assets/atlas-furniture.png";
import employeesUrl from "./assets/atlas-employees.png";
import walkSitUrl from "./assets/atlas-walk-sit.png";
import walkChibiUrl from "./assets/atlas-walk-chibi.png";

export type AtlasId = "managers" | "furniture" | "employees" | "walkSit" | "walkChibi";
export type ContactShadowShape = "ellipse" | "rect";

export interface SpriteFrame {
  x: number;
  y: number;
  w: number;
  h: number;
  ax: number;
  ay: number;
}

interface AtlasSheetSpec {
  image: string;
  w: number;
  h: number;
  frames: Record<string, SpriteFrame>;
}

interface AtlasManifest {
  version: number;
  scene: { w: number; h: number; tileSize: number; cols: number; rows: number };
  background: { image: string; w: number; h: number };
  atlases: Record<AtlasId, AtlasSheetSpec>;
}

export const ATLAS_MANIFEST = atlasData as unknown as AtlasManifest;

export const SCENE_W = ATLAS_MANIFEST.scene.w;          // 960
export const SCENE_H = ATLAS_MANIFEST.scene.h;          // 540
export const TILE_SIZE = ATLAS_MANIFEST.scene.tileSize; // 20
export const GRID_COLS = ATLAS_MANIFEST.scene.cols;     // 48
export const GRID_ROWS = ATLAS_MANIFEST.scene.rows;     // 27

export interface ContactShadowOptions {
  shape?: ContactShadowShape;
  radiusX?: number;
  radiusY?: number;
  offsetX?: number;
  offsetY?: number;
  alpha?: number;
  /** 离地抬升时脚底阴影水平微缩（1 = 贴地标准宽） */
  scale?: number;
}

export type WalkFacing = "up" | "down" | "left" | "right";
export type SitPosture = "stand" | "squat" | "seated";
export type SitPhaseKind =
  | "pull_out"
  | "squat"
  | "settle_bounce"
  | "seated"
  | "idle_sway"
  | "stand_up";

// ---------- SPEC §20.1 / §20.2 / §20.3 & §22.1 / §22.2 精密参数常量 ----------
export const WALK_FRAME_W = 32;
export const WALK_FRAME_H = 48;
export const WALK_ANCHOR_X = 16;
export const WALK_ANCHOR_Y = 46;
export const WALK_SPEED_PX = 64;
export const STRIDE_HALF_PX = 6;
export const STRIDE_CYCLE_PX = 32;
export const WALK_FRAME_INTERVAL_MS = 125; // 8 FPS / 125ms（SPEC §22.1；步幅 §23 调至 6px 后 64px/s ≈ 10.7 切帧/s）
export const WALK_BOB_PASSING_Y = -2;
export const WALK_SHADOW_BOB_SCALE = 0.85;
export const WALK_SHADOW_BOB_ALPHA = 0.18;
export const WALK_SHADOW_BASE_SCALE = 1.0;
export const WALK_SHADOW_BASE_ALPHA = 0.28;

export const CHAIR_FRAME_W = 32;
export const CHAIR_FRAME_H = 36;
export const CHAIR_ANCHOR_X = 16;
export const CHAIR_ANCHOR_Y = 34;

export const SIT_ANCHORS: Record<SitPosture, { ax: number; ay: number }> = {
  stand: { ax: 16, ay: 46 },
  squat: { ax: 16, ay: 44 },
  seated: { ax: 16, ay: 40 },
};

export const SIT_TIMING_MS = {
  pullOut: 200,
  squat: 150,
  settleBounce: 100,
  total: 450,
  standUp: 220,
  swayDur: 1200,
  swayCycle: 800,
  swayIntervalMin: 8000,
  swayIntervalMax: 18000,
} as const;

export interface WalkStrideStep {
  stridePhase: number;
  frameIndex: number;
  moving: boolean;
}

/** SPEC §20.2 / §23.1 防滑步位移强绑定公式：每移动 STRIDE_HALF_PX(6px) 切 1 帧，静止立即锁定待机帧 0 */
export function advanceWalkStride(
  prevPhase: number,
  dist: number,
  speed: number,
): WalkStrideStep {
  if (dist > 0.01 && speed > 0) {
    const raw = (prevPhase + dist / STRIDE_HALF_PX) % 4;
    let stridePhase = raw < 0 ? raw + 4 : raw;
    // 消除 30 FPS 连续累加的 IEEE-754 舍入漂移，保证位移与切帧严格绑定
    if (stridePhase >= 4 - 1e-7) stridePhase = 0;
    return { stridePhase, frameIndex: Math.floor(stridePhase + 1e-7) % 4, moving: true };
  }
  return { stridePhase: 0, frameIndex: 0, moving: false };
}

export interface SitPoseState {
  phase: SitPhaseKind;
  posture: SitPosture;
  charFrameId: string;
  charAnchorX: number;
  charAnchorY: number;
  charDy: number;
  charScaleX: number;
  charScaleY: number;
  chairDy: number;
  chairDx: number;
  chairTiltDeg: number;
  chairAnimIndex: number;
  chairSwayDir: -1 | 0 | 1;
  shadowDy: number;
  shadowScale: number;
  shadowAlpha: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smooth01(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

/**
 * SPEC §20.3 坐下全过程（拉椅 200ms → 半蹲 150ms → 回弹 100ms = 450ms）精密姿态解算。
 * pullSign: +1 表示椅子向 +Y 拉出（南排工位 / 正面独立演示）；-1 表示椅子向 -Y 远离北排桌面拉出。
 */
export function computeSitDownPose(
  elapsedMs: number,
  facing: "down" | "up",
  pullSign: 1 | -1 = 1,
): SitPoseState {
  const t = Math.max(0, elapsedMs);
  const dir = facing === "up" ? "up" : "down";

  if (t < SIT_TIMING_MS.pullOut) {
    // 1. 拉椅 (0–200ms): stand 微前倾 dy=-2px，椅子拉出 dy=+6px + ±1px 水平轻抖，阴影随椅子后移
    const u = clamp01(t / SIT_TIMING_MS.pullOut);
    const eased = smooth01(u);
    const chairDy = pullSign * 6 * eased;
    const jitter = u > 0.08 && u < 0.92 ? (Math.floor(t / 50) % 2 === 0 ? 1 : -1) : 0;
    return {
      phase: "pull_out",
      posture: "stand",
      charFrameId: `sit_${dir}_stand`,
      charAnchorX: SIT_ANCHORS.stand.ax,
      charAnchorY: SIT_ANCHORS.stand.ay,
      charDy: -2 * Math.sin(u * Math.PI * 0.5),
      charScaleX: 1,
      charScaleY: 1,
      chairDy,
      chairDx: jitter,
      chairTiltDeg: 0,
      chairAnimIndex: u < 0.5 ? 1 : 0,
      chairSwayDir: jitter < 0 ? -1 : jitter > 0 ? 1 : 0,
      shadowDy: chairDy,
      shadowScale: 1,
      shadowAlpha: 0.28,
    };
  }

  const squatEnd = SIT_TIMING_MS.pullOut + SIT_TIMING_MS.squat;
  if (t < squatEnd) {
    // 2. 半蹲 (200–350ms): squat 帧重心下沉 dy=+3px，椅子保持 dy=+6px & 后倾 +2°，阴影扩至 1.08×
    const u = clamp01((t - SIT_TIMING_MS.pullOut) / SIT_TIMING_MS.squat);
    const eased = smooth01(u);
    const chairDy = pullSign * 6;
    return {
      phase: "squat",
      posture: "squat",
      charFrameId: `sit_${dir}_squat`,
      charAnchorX: SIT_ANCHORS.squat.ax,
      charAnchorY: SIT_ANCHORS.squat.ay,
      charDy: 3 * eased,
      charScaleX: 1 + 0.02 * eased,
      charScaleY: 1 - 0.03 * eased,
      chairDy,
      chairDx: 0,
      chairTiltDeg: 2 * eased,
      chairAnimIndex: 2,
      chairSwayDir: 1,
      shadowDy: chairDy,
      shadowScale: 1 + 0.08 * eased,
      shadowAlpha: 0.28 + 0.02 * eased,
    };
  }

  if (t < SIT_TIMING_MS.total) {
    // 3. 坐稳回弹 (350–450ms): seated 帧 scaleY 0.96→1.02→1.0，椅子 +6→-1→0px，倾斜 +2°→-1°→0°
    const u = clamp01((t - squatEnd) / SIT_TIMING_MS.settleBounce);
    const scaleY = u < 0.55
      ? lerp(0.96, 1.02, u / 0.55)
      : lerp(1.02, 1.0, (u - 0.55) / 0.45);
    const scaleX = Math.max(0.98, Math.min(1.04, 2 - scaleY));
    const chairDy = u < 0.65
      ? pullSign * lerp(6, -1, smooth01(u / 0.65))
      : pullSign * lerp(-1, 0, smooth01((u - 0.65) / 0.35));
    const chairTiltDeg = u < 0.65
      ? lerp(2, -1, smooth01(u / 0.65))
      : lerp(-1, 0, smooth01((u - 0.65) / 0.35));
    return {
      phase: "settle_bounce",
      posture: "seated",
      charFrameId: `sit_${dir}_seated`,
      charAnchorX: SIT_ANCHORS.seated.ax,
      charAnchorY: SIT_ANCHORS.seated.ay,
      charDy: 0,
      charScaleX: scaleX,
      charScaleY: scaleY,
      chairDy,
      chairDx: 0,
      chairTiltDeg,
      chairAnimIndex: u < 0.5 ? 1 : 0,
      chairSwayDir: 0,
      shadowDy: chairDy,
      shadowScale: lerp(1.08, 1.0, u),
      shadowAlpha: 0.28,
    };
  }

  return {
    phase: "seated",
    posture: "seated",
    charFrameId: `sit_${dir}_seated`,
    charAnchorX: SIT_ANCHORS.seated.ax,
    charAnchorY: SIT_ANCHORS.seated.ay,
    charDy: 0,
    charScaleX: 1,
    charScaleY: 1,
    chairDy: 0,
    chairDx: 0,
    chairTiltDeg: 0,
    chairAnimIndex: 0,
    chairSwayDir: 0,
    shadowDy: 0,
    shadowScale: 1,
    shadowAlpha: 0.28,
  };
}

/** SPEC §20.3 阶段 4：坐稳微晃（每 8–18s 触发，持续 1200ms，800ms sine 周期，dx=±1px / tilt=±1°，阴影固定不飘移） */
export function computeIdleChairSway(
  swayElapsedMs: number,
  facing: "down" | "up",
): SitPoseState {
  const dir = facing === "up" ? "up" : "down";
  const t = Math.max(0, Math.min(SIT_TIMING_MS.swayDur, swayElapsedMs));
  // 前 180ms 淡入、中间 840ms 满幅完成完整 800ms 正负对称正弦周期、末 180ms 淡出，确保对称 ±1px / ±1°
  const fadeMs = 180;
  const env =
    t < fadeMs
      ? smooth01(t / fadeMs)
      : t > SIT_TIMING_MS.swayDur - fadeMs
        ? smooth01((SIT_TIMING_MS.swayDur - t) / fadeMs)
        : 1;
  const wave = Math.sin(((t - 100) / SIT_TIMING_MS.swayCycle) * Math.PI * 2) * env;
  const chairDx = Math.round(wave * 1);
  const chairTiltDeg = wave * 1.0;
  const chairSwayDir: -1 | 0 | 1 = wave < -0.35 ? -1 : wave > 0.35 ? 1 : 0;
  return {
    phase: "idle_sway",
    posture: "seated",
    charFrameId: `sit_${dir}_seated`,
    charAnchorX: SIT_ANCHORS.seated.ax,
    charAnchorY: SIT_ANCHORS.seated.ay,
    charDy: 0,
    charScaleX: 1,
    charScaleY: 1,
    chairDy: 0,
    chairDx,
    chairTiltDeg,
    chairAnimIndex: chairSwayDir < 0 ? 2 : chairSwayDir > 0 ? 3 : 0,
    chairSwayDir,
    shadowDy: 0,
    shadowScale: 1,
    shadowAlpha: 0.28,
  };
}

/** SPEC §20.3 阶段 5：起身推椅（逆序 seated→squat→stand，220ms，椅子先退 +5px 再顺滑归位 0px） */
export function computeStandUpPose(
  elapsedMs: number,
  facing: "down" | "up",
  pullSign: 1 | -1 = 1,
): SitPoseState {
  const dir = facing === "up" ? "up" : "down";
  const u = clamp01(elapsedMs / SIT_TIMING_MS.standUp);

  if (u < 0.34) {
    const k = smooth01(u / 0.34);
    const chairDy = pullSign * 5 * k;
    return {
      phase: "stand_up",
      posture: "seated",
      charFrameId: `sit_${dir}_seated`,
      charAnchorX: SIT_ANCHORS.seated.ax,
      charAnchorY: SIT_ANCHORS.seated.ay,
      charDy: 0,
      charScaleX: 1,
      charScaleY: lerp(1, 0.97, k),
      chairDy,
      chairDx: 0,
      chairTiltDeg: lerp(0, 1.5, k),
      chairAnimIndex: 1,
      chairSwayDir: 0,
      shadowDy: chairDy,
      shadowScale: lerp(1, 1.05, k),
      shadowAlpha: 0.28,
    };
  }

  if (u < 0.70) {
    const k = smooth01((u - 0.34) / 0.36);
    const chairDy = pullSign * lerp(5, 2.5, k);
    return {
      phase: "stand_up",
      posture: "squat",
      charFrameId: `sit_${dir}_squat`,
      charAnchorX: SIT_ANCHORS.squat.ax,
      charAnchorY: SIT_ANCHORS.squat.ay,
      charDy: lerp(3, 0, k),
      charScaleX: 1,
      charScaleY: 1,
      chairDy,
      chairDx: 0,
      chairTiltDeg: lerp(1.5, 0.5, k),
      chairAnimIndex: 1,
      chairSwayDir: 0,
      shadowDy: chairDy,
      shadowScale: lerp(1.05, 1.0, k),
      shadowAlpha: 0.28,
    };
  }

  const k = smooth01((u - 0.70) / 0.30);
  const chairDy = pullSign * lerp(2.5, 0, k);
  return {
    phase: "stand_up",
    posture: "stand",
    charFrameId: `sit_${dir}_stand`,
    charAnchorX: SIT_ANCHORS.stand.ax,
    charAnchorY: SIT_ANCHORS.stand.ay,
    charDy: 0,
    charScaleX: 1,
    charScaleY: 1,
    chairDy,
    chairDx: 0,
    chairTiltDeg: lerp(0.5, 0, k),
    chairAnimIndex: 0,
    chairSwayDir: 0,
    shadowDy: chairDy,
    shadowScale: 1,
    shadowAlpha: 0.28,
  };
}

// ---------- SPEC §20.5：21 位员工离屏色板替换 + 小配饰叠层 ----------
export interface PaletteSwatch {
  id: string;
  label: string;
  rgb: readonly [number, number, number];
}

export const EMPLOYEE_SHIRT_PALETTES: readonly PaletteSwatch[] = [
  { id: "sage", label: "鼠尾草绿", rgb: [122, 162, 126] },
  { id: "terracotta", label: "陶土红", rgb: [206, 114, 88] },
  { id: "mustard", label: "暖芥黄", rgb: [222, 178, 84] },
  { id: "dusty_blue", label: "雾霾蓝", rgb: [118, 152, 178] },
  { id: "oatmeal", label: "燕麦米", rgb: [234, 218, 180] },
  { id: "caramel", label: "焦糖棕", rgb: [194, 132, 82] },
] as const;

export const EMPLOYEE_HAIR_PALETTES: readonly PaletteSwatch[] = [
  { id: "chestnut", label: "深栗", rgb: [120, 68, 36] },
  { id: "espresso", label: "黑褐", rgb: [54, 42, 36] },
  { id: "flax", label: "浅亚麻", rgb: [206, 168, 102] },
  { id: "auburn", label: "暖棕", rgb: [166, 82, 46] },
] as const;

export const EMPLOYEE_PANTS_PALETTES: readonly PaletteSwatch[] = [
  { id: "slate", label: "炭灰", rgb: [76, 84, 92] },
  { id: "taupe", label: "暖褐", rgb: [86, 76, 66] },
  { id: "denim", label: "牛仔蓝", rgb: [66, 82, 104] },
  { id: "walnut", label: "胡桃棕", rgb: [96, 72, 52] },
  { id: "olive", label: "深橄榄", rgb: [74, 88, 72] },
  { id: "espresso", label: "浓缩棕", rgb: [88, 64, 54] },
] as const;

export type EmployeeAccessoryKind =
  | "none"
  | "glasses_round"
  | "glasses_dark"
  | "headphones"
  | "hairpin_gold"
  | "hairpin_berry"
  | "necktie";

export const EMPLOYEE_ACCESSORY_LIST: readonly EmployeeAccessoryKind[] = [
  "none",
  "glasses_round",
  "headphones",
  "hairpin_gold",
  "glasses_dark",
  "hairpin_berry",
  "necktie",
] as const;

export interface EmployeeVariant {
  cacheKey: string;
  shirtIdx: number;
  hairIdx: number;
  pantsIdx: number;
  shirt: PaletteSwatch;
  hair: PaletteSwatch;
  pants: PaletteSwatch;
  accessory: EmployeeAccessoryKind;
  clutterSeed: number;
}

function stableKeyHash(key: string, salt = 17): number {
  let h = salt >>> 0;
  for (let i = 0; i < key.length; i++) {
    h = (h * 31 + key.charCodeAt(i)) >>> 0;
  }
  return h;
}

/**
 * 为 21 位员工生成确定性且高辨识度的外观配方（衣色 × 发色 × 裤色 × 配饰）。
 * 若 key 尾随编号（如 muse1..muse21），直接双射展开 6×4=24 组基础配色，保证同屏 21 人零撞衫！
 */
export function resolveEmployeeVariant(agentKey: string): EmployeeVariant {
  const h = stableKeyHash(agentKey, 17);
  const numMatch = agentKey.match(/(\d+)$/);
  const slot = numMatch ? Math.max(0, parseInt(numMatch[1], 10) - 1) : h;
  const combo = ((slot % 24) + 24) % 24;
  const shirtIdx = combo % EMPLOYEE_SHIRT_PALETTES.length;
  const hairIdx = Math.floor(combo / EMPLOYEE_SHIRT_PALETTES.length) % EMPLOYEE_HAIR_PALETTES.length;
  const pantsIdx = (combo * 2 + Math.floor(combo / 6)) % EMPLOYEE_PANTS_PALETTES.length;
  const accessory = EMPLOYEE_ACCESSORY_LIST[(combo + (h % 3)) % EMPLOYEE_ACCESSORY_LIST.length];
  return {
    cacheKey: `${shirtIdx}_${hairIdx}_${pantsIdx}`,
    shirtIdx,
    hairIdx,
    pantsIdx,
    shirt: EMPLOYEE_SHIRT_PALETTES[shirtIdx],
    hair: EMPLOYEE_HAIR_PALETTES[hairIdx],
    pants: EMPLOYEE_PANTS_PALETTES[pantsIdx],
    accessory,
    clutterSeed: stableKeyHash(agentKey, 53),
  };
}

export interface EmployeeWalkSprite {
  frameId: string;
  flipX: boolean;
  /** 图集缺帧时的双脚/腿部微位移（像素，渲染层兜底） */
  legNudgeX: number;
  legNudgeY: number;
}

export interface WalkBodyMotion {
  bobY: number;
  swayX: number;
  scaleX: number;
  scaleY: number;
  shadowScale: number;
  shadowAlpha: number;
}

/** 四向 4 帧行走切片索引（0:跨步A → 1:交汇 → 2:跨步B → 3:交汇） */
export function walkFrameIndex(stridePhase: number): number {
  const raw = stridePhase % 4;
  let phase = raw < 0 ? raw + 4 : raw;
  if (phase >= 4 - 1e-7) phase = 0;
  return Math.floor(phase + 1e-7) % 4;
}

/** 由四向与步幅索引解析 walkSit 真帧 ID（四向 4 帧：down / up / left / right） */
export function walkSitFrameId(facing: WalkFacing, frameIdx: number, moving: boolean): string {
  if (!moving) return `idle_${facing}`;
  const f = ((frameIdx % 4) + 4) % 4;
  return `walk_${facing}_${f}`;
}

/** 由步幅相位解析员工图集帧；缺独立行走帧时用腿部微位移兜底 */
export function resolveEmployeeWalkSprite(
  archetype: number,
  facing: WalkFacing,
  frameIdx: number,
): EmployeeWalkSprite {
  const arch = ((archetype % 4) + 4) % 4;
  const f = ((frameIdx % 4) + 4) % 4;
  const alt = f === 1 || f === 3;
  const hasDownAlt = arch === 2 || arch === 3;

  if (facing === "down") {
    if (hasDownAlt) {
      return {
        frameId: alt ? `emp${arch}_down1` : `emp${arch}_down`,
        flipX: false,
        legNudgeX: 0,
        legNudgeY: 0,
      };
    }
    return {
      frameId: `emp${arch}_down`,
      flipX: false,
      legNudgeX: alt ? 1 : -1,
      legNudgeY: f === 2 ? 1 : 0,
    };
  }

  if (facing === "up") {
    return {
      frameId: `emp${arch}_up`,
      flipX: false,
      legNudgeX: alt ? 1 : -1,
      legNudgeY: f === 2 ? 1 : 0,
    };
  }

  const sideIdx = f === 0 || f === 2 ? 0 : 1;
  return {
    frameId: `emp${arch}_side${sideIdx}`,
    flipX: facing === "left",
    legNudgeX: 0,
    legNudgeY: 0,
  };
}

/**
 * SPEC §23.1 行走身体起伏与脚底接触阴影联动（仅 Math.round() 整数像素对齐，禁浮点发糊）：
 * - 迈步交汇帧（frameIndex === 1 或 3）：bobY = -2px，阴影横宽微缩至 0.85×、alpha = 0.18
 * - 着地跨步帧（frameIndex === 0 或 2）：bobY = 0px，阴影恢复 1.0×、alpha = 0.28
 */
export function computeWalkBodyMotion(stridePhase: number, _facing?: WalkFacing): WalkBodyMotion {
  const frameIdx = walkFrameIndex(stridePhase);
  const isPassing = frameIdx === 1 || frameIdx === 3;
  const bobY = isPassing ? Math.round(WALK_BOB_PASSING_Y) : 0;
  const shadowScale = isPassing ? WALK_SHADOW_BOB_SCALE : WALK_SHADOW_BASE_SCALE;
  const shadowAlpha = isPassing ? WALK_SHADOW_BOB_ALPHA : WALK_SHADOW_BASE_ALPHA;
  return {
    bobY,
    swayX: 0,
    scaleX: 1,
    scaleY: 1,
    shadowScale,
    shadowAlpha,
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function idleEmployeeFrameId(archetype: number, facing: WalkFacing): { frameId: string; flipX: boolean } {
  const arch = ((archetype % 4) + 4) % 4;
  if (facing === "up") return { frameId: `emp${arch}_up`, flipX: false };
  if (facing === "down") return { frameId: `emp${arch}_down`, flipX: false };
  return { frameId: `emp${arch}_side0`, flipX: facing === "left" };
}

export interface DrawSpriteOptions {
  flipX?: boolean;
  scaleX?: number;
  scaleY?: number;
  alpha?: number;
  rotationDeg?: number;
  shadow?: boolean;
  shadowShape?: ContactShadowShape;
  shadowRadiusX?: number;
  shadowRadiusY?: number;
  shadowOffsetX?: number;
  shadowOffsetY?: number;
  shadowAlpha?: number;
  tintOverlay?: string;
}

// 自身主体底部即为米白/浅灰材质的物件：跳过深层底部空腔泛洪，仅做外轮廓 1px 浅色毛边收缩与去晕
const PROTECT_BOTTOM_FLOOD = new Set<string>([
  "armchair_beige",
  "cat_bed",
  "printer_large",
  "printer_compact",
  "water_cooler",
  "file_cabinet",
  "corkboard",
  "calendar",
  "ac_unit",
  "clock_wood",
  "poster_green",
  "rug_terracotta",
  "rug_round",
  "rug_striped",
  "whiteboard",
  "paper_stack",
  "fridge",
  "locker_gray",
  "shredder",
]);

function isBottomPaperShadowPixel(r: number, g: number, b: number): boolean {
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
  const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
  const sat = maxC - minC;
  const rb = r - b;
  // 源参考图奶油纸底及家具底部残留浅米灰/暖奶油纸面阴影色键阈值
  if (lum >= 150 && sat <= 38 && rb >= 6 && r >= g - 3 && g >= b - 3) {
    return true;
  }
  if (lum >= 202 && sat <= 64 && r >= g - 2 && g >= b - 2) {
    return true;
  }
  if (lum >= 214 && sat <= 26) {
    return true;
  }
  return false;
}

function isOuterHaloPixel(r: number, g: number, b: number): boolean {
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
  const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
  const sat = maxC - minC;
  const rb = r - b;
  if (lum >= 205 && sat <= 34) {
    return true;
  }
  if (lum >= 202 && sat <= 64 && r >= g - 2 && g >= b - 2) {
    return true;
  }
  if (lum >= 176 && sat <= 34 && rb >= 8 && r >= g - 2 && g >= b - 2) {
    return true;
  }
  return false;
}

function fillRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, rad);
  } else {
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }
  ctx.fill();
}

/** 贴墙挂件/名牌轻投影（SPEC §14.3 #6） */
const WALL_LEAN_SHADOW_RGBA = "rgba(55, 32, 16, 0.20)";

export class OfficeSpriteAtlas {
  private bgImg: HTMLImageElement | null = null;
  private glassForeground: HTMLCanvasElement | null = null;
  private readonly sheets: Record<AtlasId, HTMLCanvasElement | HTMLImageElement | null> = {
    managers: null,
    furniture: null,
    employees: null,
    walkSit: null,
    walkChibi: null,
  };
  private readonly variantSheetCache = new Map<string, HTMLCanvasElement>();
  private readonly walkChibiVariantSheetCache = new Map<string, HTMLCanvasElement>();
  private walkSitBaseData: ImageData | null = null;
  private walkChibiBaseData: ImageData | null = null;
  private loadedCount = 0;
  private readonly totalCount = 6;
  private readonly listeners = new Set<() => void>();
  private readonly thumbCache = new Map<string, string>();
  private loadingStarted = false;

  get isReady(): boolean {
    return this.loadedCount >= this.totalCount;
  }

  get hasWalkSit(): boolean {
    return this.isSheetUsable(this.sheets.walkSit);
  }

  get hasWalkChibi(): boolean {
    return this.isSheetUsable(this.sheets.walkChibi);
  }

  get hasBackground(): boolean {
    return this.bgImg !== null && this.bgImg.complete && this.bgImg.naturalWidth > 0;
  }

  onUpdate(cb: () => void): () => void {
    this.listeners.add(cb);
    if (this.isReady) {
      queueMicrotask(() => cb());
    }
    return () => this.listeners.delete(cb);
  }

  load(): void {
    if (this.loadingStarted) return;
    this.loadingStarted = true;

    const notify = () => {
      for (const cb of this.listeners) cb();
    };

    const loadImg = (url: string, assign: (img: HTMLImageElement) => void) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => {
        assign(img);
        this.loadedCount++;
        notify();
      };
      img.onerror = () => {
        console.warn("[office-atlas] Failed to load asset:", url);
        this.loadedCount++;
        notify();
      };
      img.src = url;
    };

    loadImg(bgUrl, (img) => {
      this.bgImg = img;
      this.glassForeground = this.buildGlassForegroundFromBg(img);
    });
    loadImg(managersUrl, (img) => {
      this.sheets.managers = this.defringeAtlasSheet("managers", img);
      this.thumbCache.clear();
    });
    loadImg(furnitureUrl, (img) => {
      this.sheets.furniture = this.defringeAtlasSheet("furniture", img);
      this.thumbCache.clear();
    });
    loadImg(employeesUrl, (img) => {
      this.sheets.employees = this.defringeAtlasSheet("employees", img);
      this.thumbCache.clear();
    });
    loadImg(walkSitUrl, (img) => {
      this.sheets.walkSit = img;
      this.walkSitBaseData = this.extractWalkSitBaseImageData(img);
      this.variantSheetCache.clear();
    });
    loadImg(walkChibiUrl, (img) => {
      this.sheets.walkChibi = img;
      this.walkChibiBaseData = this.extractWalkChibiBaseImageData(img);
      this.walkChibiVariantSheetCache.clear();
    });
  }

  private extractWalkChibiBaseImageData(img: HTMLImageElement): ImageData | null {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (w <= 0 || h <= 0) return null;
    try {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const g = c.getContext("2d", { willReadFrequently: true });
      if (!g) return null;
      g.imageSmoothingEnabled = false;
      g.drawImage(img, 0, 0, w, h, 0, 0, w, h);
      return g.getImageData(0, 0, w, h);
    } catch {
      return null;
    }
  }

  /**
   * 离屏色板替换缓存（SPEC §22.3：Q 版四向行走图集 21 人复用）：
   * 基于 atlas-walk-chibi.png（128×192，大头短身 1:1.2 比例）的米色衬衫与暖棕背带裤素体，
   * 首次使用时离屏生成 4–6 套衬衫 + 4 套发色 + 6 套裤装缓存，保留深暖棕描边、眼白、桃色肤色与深色鞋底。
   */
  private getOrBuildWalkChibiVariantSheet(variant: EmployeeVariant): HTMLCanvasElement | HTMLImageElement | null {
    const cached = this.walkChibiVariantSheetCache.get(variant.cacheKey);
    if (cached) return cached;
    const baseData = this.walkChibiBaseData;
    if (!baseData) return this.sheets.walkChibi;

    const w = baseData.width;
    const h = baseData.height;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return this.sheets.walkChibi;

    const out = new ImageData(new Uint8ClampedArray(baseData.data), w, h);
    const d = out.data;
    const [sr, sg, sb] = variant.shirt.rgb;
    const [hr, hg, hb] = variant.hair.rgb;
    const [pr, pg, pb] = variant.pants.rgb;

    for (let y = 0; y < h; y++) {
      const cellRow = Math.floor(y / 48); // 0=down, 1=up, 2=left, 3=right
      const ly = y - cellRow * 48;
      // 侧面 Row 2/3 高度 42px（y=4..45），正面/背面 Row 0/1 高度 43px（y=3..45）
      const yShift = cellRow >= 2 ? 1 : 0;
      const headMaxY = 24 + yShift;
      const shirtMinY = 24 + yShift;
      const shirtMaxY = 35;
      const pantsMaxY = 43;

      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        if (d[idx + 3] < 128) continue;

        const r = d[idx];
        const g = d[idx + 1];
        const b = d[idx + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;

        // 1. 保留深暖棕描边、瞳孔与鞋底
        if (lum < 64) continue;
        // 2. 保留头部高光眼白
        if (ly <= headMaxY && lum >= 220 && r - b <= 25) continue;
        // 3. 保留面部/耳朵/双手暖桃色肤色与阴影（Q版底图肤色 R-G >= 38，与米色衬衫 R-G <= 36 干净分离）
        if (r - g >= 38 && r >= 145 && g >= 85 && g - b >= 16) continue;

        // 4. 米色衬衫（y=24..35）
        if (ly >= shirtMinY && ly <= shirtMaxY && lum >= 140 && r - g < 38 && b >= 100) {
          const shade = lum / 212;
          d[idx] = Math.min(255, Math.max(0, Math.round(sr * shade)));
          d[idx + 1] = Math.min(255, Math.max(0, Math.round(sg * shade)));
          d[idx + 2] = Math.min(255, Math.max(0, Math.round(sb * shade)));
          continue;
        }

        // 5. Q 版大头棕色头发（y <= headMaxY，纯发色亮度上限 <= 130）
        if (ly <= headMaxY && lum <= 130 && r - b >= 12) {
          const shade = lum / 96;
          d[idx] = Math.min(255, Math.max(0, Math.round(hr * shade)));
          d[idx + 1] = Math.min(255, Math.max(0, Math.round(hg * shade)));
          d[idx + 2] = Math.min(255, Math.max(0, Math.round(hb * shade)));
          continue;
        }

        // 6. 背带与暖棕长裤（保留 y>=43 深色鞋面）
        if (ly >= shirtMinY && ly <= pantsMaxY && lum >= 64 && lum < 145 && r - b >= 14) {
          const shade = lum / 96;
          d[idx] = Math.min(255, Math.max(0, Math.round(pr * shade)));
          d[idx + 1] = Math.min(255, Math.max(0, Math.round(pg * shade)));
          d[idx + 2] = Math.min(255, Math.max(0, Math.round(pb * shade)));
        }
      }
    }

    ctx.putImageData(out, 0, 0);
    this.walkChibiVariantSheetCache.set(variant.cacheKey, canvas);
    return canvas;
  }

  private extractWalkSitBaseImageData(img: HTMLImageElement): ImageData | null {
    const w = img.naturalWidth;
    const h = Math.min(240, img.naturalHeight); // 仅角色行 (y=0..240)，椅子行不换色
    if (w <= 0 || h <= 0) return null;
    try {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const g = c.getContext("2d", { willReadFrequently: true });
      if (!g) return null;
      g.imageSmoothingEnabled = false;
      g.drawImage(img, 0, 0, w, h, 0, 0, w, h);
      return g.getImageData(0, 0, w, h);
    } catch {
      return null;
    }
  }

  /**
   * 离屏色板替换缓存（SPEC §20.5）：
   * 基于同一张 atlas-walk-sit.png 素体，在初始化/首次使用时离屏生成该员工配色的 256×240 角色精灵表并缓存，
   * 运行时仅做单次 ctx.drawImage()，零逐帧像素开销。
   */
  private getOrBuildVariantSheet(variant: EmployeeVariant): HTMLCanvasElement | HTMLImageElement | null {
    const cached = this.variantSheetCache.get(variant.cacheKey);
    if (cached) return cached;
    const baseData = this.walkSitBaseData;
    if (!baseData) return this.sheets.walkSit;

    const w = baseData.width;
    const h = baseData.height;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return this.sheets.walkSit;

    const out = new ImageData(new Uint8ClampedArray(baseData.data), w, h);
    const d = out.data;
    const [sr, sg, sb] = variant.shirt.rgb;
    const [hr, hg, hb] = variant.hair.rgb;
    const [pr, pg, pb] = variant.pants.rgb;

    for (let y = 0; y < h; y++) {
      const cellRow = Math.floor(y / 48); // 0..3 = walk, 4 = sit
      const ly = y - cellRow * 48;

      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const a = d[idx + 3];
        if (a < 128) continue;

        const r = d[idx];
        const g = d[idx + 1];
        const b = d[idx + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;

        // 保留深暖棕描边、眼睛与深色鞋底
        if (lum < 64) continue;
        // 保留肤色像素（暖桃色，不被衣服或发色污染）
        if (r - g >= 24 && r >= 165 && g >= 105 && g - b >= 18) continue;

        // 按单元格行/列识别头、衬衫、裤子垂直解剖区（适配 stand / squat / seated 高度变化）
        let headMaxY = 19;
        let shirtMinY = 15;
        let pantsMinY = 27;
        if (cellRow === 4) {
          const cellCol = Math.floor(x / 32);
          if (cellCol === 1 || cellCol === 4) {
            // squat 帧重心下蹲 3–4px
            headMaxY = 22;
            shirtMinY = 18;
            pantsMinY = 29;
          } else if (cellCol === 2 || cellCol === 5) {
            // seated 帧臀腿上移至 y=25..40
            headMaxY = 17;
            shirtMinY = 14;
            pantsMinY = 25;
          }
        }

        // 衬衫（浅奶油米色）
        if (ly >= shirtMinY && lum >= 148 && r - g < 28 && b >= 105) {
          const shade = lum / 212;
          d[idx] = Math.min(255, Math.max(0, Math.round(sr * shade)));
          d[idx + 1] = Math.min(255, Math.max(0, Math.round(sg * shade)));
          d[idx + 2] = Math.min(255, Math.max(0, Math.round(sb * shade)));
          continue;
        }

        // 头发（头部区间暖棕）
        if (ly <= headMaxY && r >= b + 8) {
          const shade = lum / 96;
          d[idx] = Math.min(255, Math.max(0, Math.round(hr * shade)));
          d[idx + 1] = Math.min(255, Math.max(0, Math.round(hg * shade)));
          d[idx + 2] = Math.min(255, Math.max(0, Math.round(hb * shade)));
          continue;
        }

        // 裤装（下身区间暖棕，避开深色鞋面）
        if (ly >= pantsMinY && lum >= 68 && r >= b + 10) {
          const shade = lum / 96;
          d[idx] = Math.min(255, Math.max(0, Math.round(pr * shade)));
          d[idx + 1] = Math.min(255, Math.max(0, Math.round(pg * shade)));
          d[idx + 2] = Math.min(255, Math.max(0, Math.round(pb * shade)));
        }
      }
    }

    ctx.putImageData(out, 0, 0);
    this.variantSheetCache.set(variant.cacheKey, canvas);
    return canvas;
  }

  /**
   * 员工配饰像素叠层（SPEC §20.5 & §22.3：眼镜 / 耳机 / 发卡 / 领结，跟随锚点与 bobY 严格 Math.round 像素对齐）。
   * chibi=true 适配新版 Q 版 1:1.2 大头短身比例；chibi=false 保持原坐姿精灵坐标不变。
   */
  drawEmployeeAccessory(
    ctx: CanvasRenderingContext2D,
    accessory: EmployeeAccessoryKind,
    facing: WalkFacing,
    posture: SitPosture,
    anchorX: number,
    anchorY: number,
    scaleX = 1,
    scaleY = 1,
    chibi = false,
  ): void {
    if (accessory === "none") return;
    const px = Math.round(anchorX);
    const py = Math.round(anchorY);

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.translate(px, py);
    if (scaleX !== 1 || scaleY !== 1) ctx.scale(scaleX, scaleY);

    if (chibi) {
      // Q 版大头短身（头顶 y=3..4，眼睛 y=17..19，领口 y=26，锚点 ay=46）
      const hb = facing === "left" || facing === "right" ? -42 : -43;
      const rect = (rx: number, ry: number, rw: number, rh: number, fill: string) => {
        ctx.fillStyle = fill;
        ctx.fillRect(Math.round(rx), Math.round(hb + ry), rw, rh);
      };

      if (accessory === "glasses_round" || accessory === "glasses_dark") {
        const frame = accessory === "glasses_dark" ? "#2e221b" : "#5a3921";
        const lens = accessory === "glasses_dark" ? "rgba(70, 92, 114, 0.72)" : "rgba(218, 240, 255, 0.52)";
        if (facing === "down") {
          rect(-6, 13, 5, 4, frame);
          rect(1, 13, 5, 4, frame);
          rect(-1, 14, 2, 1, frame);
          rect(-5, 14, 3, 2, lens);
          rect(2, 14, 3, 2, lens);
        } else if (facing === "left") {
          rect(-7, 13, 4, 4, frame);
          rect(-6, 14, 2, 2, lens);
          rect(-3, 14, 4, 1, frame);
        } else if (facing === "right") {
          rect(3, 13, 4, 4, frame);
          rect(4, 14, 2, 2, lens);
          rect(-1, 14, 4, 1, frame);
        }
      } else if (accessory === "headphones") {
        const band = "#3d2920";
        const cup = "#c86d51";
        const pad = "#563b2b";
        if (facing === "down" || facing === "up") {
          rect(-6, 0, 12, 1, band);
          rect(-8, 1, 2, 2, band);
          rect(6, 1, 2, 2, band);
          rect(-10, 3, 1, 9, band);
          rect(9, 3, 1, 9, band);
          rect(-11, 12, 2, 5, cup);
          rect(9, 12, 2, 5, cup);
          rect(-10, 13, 1, 3, pad);
          rect(9, 13, 1, 3, pad);
        } else {
          rect(-2, -1, 4, 1, band);
          rect(-1, 0, 2, 12, band);
          rect(-2, 12, 4, 5, cup);
          rect(-1, 13, 2, 3, pad);
        }
      } else if (accessory === "hairpin_gold" || accessory === "hairpin_berry") {
        const pin = accessory === "hairpin_gold" ? "#f4cb66" : "#d96459";
        const hi = "#fff4d2";
        if (facing === "down") {
          rect(4, 7, 3, 2, pin);
          rect(5, 7, 1, 1, hi);
        } else if (facing === "up") {
          rect(-6, 7, 3, 2, pin);
          rect(-5, 7, 1, 1, hi);
        } else if (facing === "left") {
          rect(-2, 6, 3, 2, pin);
          rect(-1, 6, 1, 1, hi);
        } else {
          rect(-1, 6, 3, 2, pin);
          rect(0, 6, 1, 1, hi);
        }
      } else if (accessory === "necktie") {
        if (facing === "down") {
          rect(-1, 23, 2, 2, "#8f3b2c");
          rect(-1, 25, 2, 4, "#b84f3a");
          rect(0, 29, 1, 1, "#8f3b2c");
        }
      }

      ctx.restore();
      return;
    }

    // 以标准 32×48 单元头顶基准换算到锚点相对坐标（严格 Math.round 像素对齐）
    const headBaseY =
      posture === "squat" ? -37 : posture === "seated" ? -39 : -43;

    const rect = (rx: number, ry: number, rw: number, rh: number, fill: string) => {
      ctx.fillStyle = fill;
      ctx.fillRect(Math.round(rx), Math.round(headBaseY + ry), rw, rh);
    };

    if (accessory === "glasses_round" || accessory === "glasses_dark") {
      const frame = accessory === "glasses_dark" ? "#2e221b" : "#5a3921";
      const lens = accessory === "glasses_dark" ? "rgba(70, 92, 114, 0.72)" : "rgba(218, 240, 255, 0.52)";
      if (facing === "down") {
        rect(-5, 8, 4, 3, frame);
        rect(1, 8, 4, 3, frame);
        rect(-1, 9, 2, 1, frame);
        rect(-4, 9, 2, 1, lens);
        rect(2, 9, 2, 1, lens);
      } else if (facing === "left") {
        rect(-6, 8, 4, 3, frame);
        rect(-5, 9, 2, 1, lens);
        rect(-2, 9, 3, 1, frame);
      } else if (facing === "right") {
        rect(2, 8, 4, 3, frame);
        rect(3, 9, 2, 1, lens);
        rect(-1, 9, 3, 1, frame);
      }
    } else if (accessory === "headphones") {
      // 暖铜/深棕像素头戴耳机（四向可见）
      const band = "#3d2920";
      const cup = "#c86d51";
      const pad = "#563b2b";
      rect(-6, 1, 12, 1, band);
      rect(-7, 2, 2, 4, band);
      rect(5, 2, 2, 4, band);
      if (facing === "down" || facing === "up") {
        rect(-8, 6, 2, 4, cup);
        rect(6, 6, 2, 4, cup);
        rect(-7, 7, 1, 2, pad);
        rect(6, 7, 1, 2, pad);
      } else if (facing === "left") {
        rect(-1, 6, 3, 4, cup);
        rect(0, 7, 1, 2, pad);
      } else {
        rect(-2, 6, 3, 4, cup);
        rect(-1, 7, 1, 2, pad);
      }
    } else if (accessory === "hairpin_gold" || accessory === "hairpin_berry") {
      const pin = accessory === "hairpin_gold" ? "#f4cb66" : "#d96459";
      const hi = "#fff4d2";
      if (facing === "down") {
        rect(2, 4, 3, 2, pin);
        rect(3, 4, 1, 1, hi);
      } else if (facing === "up") {
        rect(-4, 5, 3, 2, pin);
        rect(-3, 5, 1, 1, hi);
      } else if (facing === "left") {
        rect(-2, 4, 3, 2, pin);
      } else {
        rect(-1, 4, 3, 2, pin);
      }
    } else if (accessory === "necktie") {
      if (facing === "down") {
        rect(-1, 16, 2, 2, "#8f3b2c");
        rect(-1, 18, 2, 4, "#b84f3a");
        rect(0, 22, 1, 1, "#8f3b2c");
      }
    }

    ctx.restore();
  }

  /**
   * 使用 walkChibi（行走/站立真帧，SPEC §22）或 walkSit（坐下真帧，SPEC §20）与离屏换色表绘制员工，
   * 并自动叠加配饰（锚点精确对齐 (ax, ay)）。
   */
  drawWalkSitCharacter(
    ctx: CanvasRenderingContext2D,
    variant: EmployeeVariant,
    frameId: string,
    facing: WalkFacing,
    posture: SitPosture,
    anchorX: number,
    anchorY: number,
    opts?: DrawSpriteOptions & { clipBottomPx?: number; hideAccessory?: boolean },
  ): boolean {
    const isWalkOrIdle = frameId.startsWith("walk_") || frameId.startsWith("idle_");
    const useChibi = isWalkOrIdle && this.hasWalkChibi;
    let resolvedFrameId = frameId;
    let mirrorFallback = false;
    let f = this.getFrame(useChibi ? "walkChibi" : "walkSit", resolvedFrameId);

    // SPEC §22.2 镜像兜底规则：若左向切片缺失，允许水平翻转右向帧，严禁用正面帧伪造
    if (!f && useChibi) {
      if (resolvedFrameId.startsWith("walk_left_")) {
        resolvedFrameId = `walk_right_${resolvedFrameId.slice("walk_left_".length)}`;
        f = this.getFrame("walkChibi", resolvedFrameId);
        mirrorFallback = Boolean(f);
      } else if (resolvedFrameId === "idle_left") {
        resolvedFrameId = "idle_right";
        f = this.getFrame("walkChibi", resolvedFrameId);
        mirrorFallback = Boolean(f);
      }
    }
    if (!f) return false;

    const sheet = useChibi
      ? this.getOrBuildWalkChibiVariantSheet(variant)
      : this.getOrBuildVariantSheet(variant);
    if (!this.isSheetUsable(sheet)) return false;

    const sx = opts?.scaleX ?? 1;
    const sy = opts?.scaleY ?? 1;
    const flipX = Boolean(opts?.flipX) !== mirrorFallback;
    const alpha = opts?.alpha ?? 1;
    const cut = opts?.clipBottomPx ? Math.max(0, Math.min(f.h - 6, Math.round(opts.clipBottomPx))) : 0;
    const visH = f.h - cut;

    const dw = Math.max(1, Math.round(f.w * sx));
    const dh = Math.max(1, Math.round(visH * sy));
    const dax = Math.round(f.ax * sx);
    const day = Math.round((f.ay - cut) * sy);
    const px = Math.round(anchorX);
    const py = Math.round(anchorY);

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    if (alpha < 1) ctx.globalAlpha *= alpha;

    if (opts?.shadow) {
      this.drawContactShadow(ctx, px, py, {
        shape: opts.shadowShape ?? "ellipse",
        radiusX: opts.shadowRadiusX ?? 9.5,
        radiusY: opts.shadowRadiusY ?? 3.8,
        offsetX: opts.shadowOffsetX ?? 2,
        offsetY: opts.shadowOffsetY ?? 2.5,
        alpha: opts.shadowAlpha ?? 0.28,
      });
    }

    if (flipX || (opts?.rotationDeg && Math.abs(opts.rotationDeg) > 0.01)) {
      ctx.translate(px, py);
      if (opts?.rotationDeg) ctx.rotate((opts.rotationDeg * Math.PI) / 180);
      if (flipX) ctx.scale(-1, 1);
      ctx.drawImage(sheet, f.x, f.y, f.w, visH, -dax, -day, dw, dh);
    } else {
      ctx.drawImage(sheet, f.x, f.y, f.w, visH, px - dax, py - day, dw, dh);
    }

    ctx.restore();

    if (!opts?.hideAccessory) {
      this.drawEmployeeAccessory(
        ctx,
        variant.accessory,
        facing,
        posture,
        px,
        py + (cut > 0 ? Math.round(cut * sy) : 0),
        sx,
        sy,
        useChibi,
      );
    }
    return true;
  }

  /**
   * 绘制分层椅子切片（chair_back / chair_front / chair_anim_*），旋转以滚轮触地锚点 (16, 34) 为轴心，
   * 确保靠背 ±1–2° 倾斜/晃动时底部滚轮稳稳贴地不漂移。
   */
  drawChairLayer(
    ctx: CanvasRenderingContext2D,
    frameId: string,
    anchorX: number,
    anchorY: number,
    opts?: { tiltDeg?: number; scaleX?: number; scaleY?: number; flipX?: boolean; alpha?: number },
  ): boolean {
    const sheet = this.sheets.walkSit;
    if (!this.isSheetUsable(sheet)) return false;
    const f = this.getFrame("walkSit", frameId);
    if (!f) return false;

    const sx = opts?.scaleX ?? 1;
    const sy = opts?.scaleY ?? 1;
    const dw = Math.max(1, Math.round(f.w * sx));
    const dh = Math.max(1, Math.round(f.h * sy));
    const dax = Math.round(f.ax * sx);
    const day = Math.round(f.ay * sy);
    const px = Math.round(anchorX);
    const py = Math.round(anchorY);
    const tiltDeg = opts?.tiltDeg ?? 0;

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    if (opts?.alpha !== undefined && opts.alpha < 1) ctx.globalAlpha *= opts.alpha;

    if (Math.abs(tiltDeg) > 0.02 || opts?.flipX) {
      ctx.translate(px, py);
      if (Math.abs(tiltDeg) > 0.02) ctx.rotate((tiltDeg * Math.PI) / 180);
      if (opts?.flipX) ctx.scale(-1, 1);
      ctx.drawImage(sheet, f.x, f.y, f.w, f.h, -dax, -day, dw, dh);
    } else {
      ctx.drawImage(sheet, f.x, f.y, f.w, f.h, px - dax, py - day, dw, dh);
    }
    ctx.restore();
    return true;
  }

  /**
   * 严格按 SPEC §20.4 五层 Z-Order 渲染「椅子 + 坐姿/起坐角色」：
   *   1. 底层接触阴影（随椅子位移，闲置微晃时固定地面）
   *   2. chair_back（滚轮+气压杆+坐垫+正面椅背）
   *   3. 角色本体（stand/squat/seated 切片 + 配饰，按各自锚点对齐）
   *   4. chair_front（背坐 up 时完整靠背遮挡角色腰背；正坐 down 时扶手前缘轻遮大腿外侧）
   */
  drawLayeredSeatedEmployee(
    ctx: CanvasRenderingContext2D,
    variant: EmployeeVariant,
    facing: "down" | "up",
    seatX: number,
    seatY: number,
    pose: SitPoseState,
    opts?: {
      charX?: number;
      charY?: number;
      typingBobY?: number;
      clipBottomPx?: number;
      alpha?: number;
      showShadow?: boolean;
      hideChair?: boolean;
      hideCharacter?: boolean;
    },
  ): boolean {
    if (!this.hasWalkSit) return false;
    const isUp = facing === "up";
    const chairX = Math.round(seatX + pose.chairDx);
    const chairY = Math.round(seatY + pose.chairDy);
    const charX = Math.round(opts?.charX ?? seatX);
    const charY = Math.round((opts?.charY ?? seatY) + pose.charDy + (opts?.typingBobY ?? 0));

    // Layer 0: 地面接触阴影
    if (opts?.showShadow !== false) {
      this.drawContactShadow(ctx, seatX, seatY + pose.shadowDy, {
        shape: "ellipse",
        radiusX: 10.5,
        radiusY: 4,
        offsetX: 2,
        offsetY: 2.5,
        alpha: pose.shadowAlpha,
        scale: pose.shadowScale,
      });
    }

    // Layer 1: chair_back（滚轮底座 + 气压杆 + 坐垫；正面坐下时含椅背）
    if (!opts?.hideChair) {
      let backFrame: string;
      if (isUp) {
        backFrame = "chair_up_back";
      } else if (pose.chairSwayDir < 0) {
        backFrame = "chair_down_back_l";
      } else if (pose.chairSwayDir > 0) {
        backFrame = "chair_down_back_r";
      } else if (pose.phase === "pull_out" || pose.phase === "settle_bounce") {
        backFrame = pose.chairAnimIndex === 1 ? "chair_anim_1" : "chair_down_back";
      } else {
        backFrame = "chair_down_back";
      }
      // 背坐时滚轮底座保持稳固不倾斜；正坐时以滚轮锚点为轴心微倾
      this.drawChairLayer(ctx, backFrame, isUp ? Math.round(seatX) : chairX, chairY, {
        tiltDeg: isUp ? 0 : pose.chairTiltDeg,
        alpha: opts?.alpha,
      });
    }

    // Layer 2: 角色本体（stand / squat / seated）+ 配饰
    if (!opts?.hideCharacter) {
      this.drawWalkSitCharacter(
        ctx,
        variant,
        pose.charFrameId,
        facing,
        pose.posture,
        charX,
        charY,
        {
          scaleX: pose.charScaleX,
          scaleY: pose.charScaleY,
          alpha: opts?.alpha,
          clipBottomPx: opts?.clipBottomPx,
          shadow: false,
        },
      );
    }

    // Layer 3: chair_front（背坐 up 时靠背遮挡角色腰背；正坐 down 时扶手前缘轻遮大腿两侧）
    if (!opts?.hideChair) {
      let frontFrame: string;
      if (isUp) {
        frontFrame =
          pose.chairSwayDir < 0
            ? "chair_up_front_l"
            : pose.chairSwayDir > 0
              ? "chair_up_front_r"
              : "chair_up_front";
      } else {
        frontFrame = "chair_down_front";
      }
      this.drawChairLayer(ctx, frontFrame, chairX, chairY, {
        tiltDeg: pose.chairTiltDeg,
        alpha: opts?.alpha,
      });
    }

    return true;
  }

  /** 绘制无人空工位转椅（复用分层 chair_back + chair_front，支持空位微归位） */
  drawEmptyWorkstationChair(
    ctx: CanvasRenderingContext2D,
    facing: "down" | "up",
    seatX: number,
    seatY: number,
    opts?: { dy?: number; tiltDeg?: number; showShadow?: boolean },
  ): boolean {
    if (!this.hasWalkSit) return false;
    const dy = opts?.dy ?? 0;
    const isUp = facing === "up";
    if (opts?.showShadow !== false) {
      this.drawContactShadow(ctx, seatX, seatY + dy, {
        shape: "ellipse",
        radiusX: 10,
        radiusY: 3.8,
        offsetX: 2,
        offsetY: 2.5,
        alpha: 0.28,
      });
    }
    this.drawChairLayer(ctx, isUp ? "chair_up_back" : "chair_down_back", seatX, seatY + dy, {
      tiltDeg: isUp ? 0 : (opts?.tiltDeg ?? 0),
    });
    this.drawChairLayer(ctx, isUp ? "chair_up_front" : "chair_down_front", seatX, seatY + dy, {
      tiltDeg: opts?.tiltDeg ?? 0,
    });
    return true;
  }

  /**
   * 21 工位桌面小杂物差异化叠层（SPEC §20.5：双咖啡杯 / 迷你多肉 / 便签 / 小台灯，零额外精灵帧）。
   */
  drawDeskClutter(
    ctx: CanvasRenderingContext2D,
    seed: number,
    deskAnchorX: number,
    deskBottomY: number,
    isNorth: boolean,
  ): void {
    const px = Math.round(deskAnchorX);
    const py = Math.round(deskBottomY - (isNorth ? 22 : 27));
    const kindA = seed % 4;
    const kindB = (Math.floor(seed / 4) + 1) % 4;

    ctx.save();
    ctx.imageSmoothingEnabled = false;

    const drawProp = (kind: number, ox: number, oy: number) => {
      const x = px + ox;
      const y = py + oy;
      if (kind === 0) {
        // 陶瓷咖啡杯（带热气点）
        ctx.fillStyle = "#4d2b14";
        ctx.fillRect(x, y, 5, 5);
        ctx.fillStyle = "#f7eedc";
        ctx.fillRect(x + 1, y + 1, 3, 3);
        ctx.fillStyle = "#7a4420";
        ctx.fillRect(x + 1, y + 1, 3, 1);
        ctx.fillStyle = "#4d2b14";
        ctx.fillRect(x + 5, y + 1, 1, 3);
      } else if (kind === 1) {
        // 迷你桌角绿植/多肉
        ctx.fillStyle = "#5c3418";
        ctx.fillRect(x + 1, y + 3, 4, 3);
        ctx.fillStyle = "#c86d51";
        ctx.fillRect(x + 2, y + 3, 2, 2);
        ctx.fillStyle = "#4e7a4c";
        ctx.fillRect(x, y + 1, 6, 2);
        ctx.fillStyle = "#76a868";
        ctx.fillRect(x + 1, y, 4, 2);
      } else if (kind === 2) {
        // 暖黄便利贴/笔记本
        ctx.fillStyle = "#6e4b26";
        ctx.fillRect(x, y + 1, 6, 4);
        ctx.fillStyle = "#f4dc86";
        ctx.fillRect(x + 1, y + 1, 4, 3);
        ctx.fillStyle = "#b89046";
        ctx.fillRect(x + 1, y + 2, 3, 1);
      } else {
        // 迷你暖灯/摆件
        ctx.fillStyle = "#4d2b14";
        ctx.fillRect(x + 1, y + 4, 4, 2);
        ctx.fillStyle = "#8a6848";
        ctx.fillRect(x + 2, y + 2, 2, 2);
        ctx.fillStyle = "#f5cf78";
        ctx.fillRect(x, y, 6, 2);
      }
    };

    drawProp(kindA, -22, 0);
    if ((seed >> 3) % 2 === 0) {
      drawProp(kindB, 17, 1);
    }
    ctx.restore();
  }

  /**
   * 渲染层离屏图集边缘去毛边与底部浅色纸影净化（SPEC §14.1，不重画原 PNG 文件）：
   * 1. 清除桌腿/柜底/沙发腿间隙残留的奶油色底与浅灰纸面阴影块，露出真实暖木地板与接触阴影；
   * 2. 外轮廓 1px Alpha 收缩（2 轮色键阈值判定），剥离浅色白边/奶油杂边；
   * 3. 剩余外边界浅色像素向相邻深暖棕描边做色彩去污融合（Color Decontamination），消除贴纸白晕。
   */
  private defringeAtlasSheet(
    atlasId: AtlasId,
    img: HTMLImageElement,
  ): HTMLCanvasElement | HTMLImageElement {
    const W = img.naturalWidth;
    const H = img.naturalHeight;
    if (W <= 0 || H <= 0) return img;

    try {
      const canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return img;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, 0, 0);

      const imgData = ctx.getImageData(0, 0, W, H);
      const data = imgData.data;
      const frames = ATLAS_MANIFEST.atlases[atlasId]?.frames ?? {};

      // Pass 1: 家具与主管办公桌底部空腔浅色纸影泛洪剥离
      if (atlasId === "managers" || atlasId === "furniture") {
        const yRatio = atlasId === "managers" ? 0.70 : 0.62;
        for (const [fid, fr] of Object.entries(frames)) {
          if (PROTECT_BOTTOM_FLOOD.has(fid)) continue;
          const fw = fr.w;
          const fh = fr.h;
          const yMin = Math.floor(fh * yRatio);
          const vis = new Uint8Array(fw * fh);
          const qx: number[] = [];
          const qy: number[] = [];

          for (let ly = yMin; ly < fh; ly++) {
            const gy = fr.y + ly;
            if (gy < 0 || gy >= H) continue;
            for (let lx = 0; lx < fw; lx++) {
              const gx = fr.x + lx;
              if (gx < 0 || gx >= W) continue;
              const pIdx = (gy * W + gx) * 4;
              const lIdx = ly * fw + lx;
              if (data[pIdx + 3] === 0) {
                vis[lIdx] = 1;
                qx.push(lx);
                qy.push(ly);
              } else if (ly === fh - 1 || lx === 0 || lx === fw - 1) {
                if (isBottomPaperShadowPixel(data[pIdx], data[pIdx + 1], data[pIdx + 2])) {
                  vis[lIdx] = 1;
                  data[pIdx + 3] = 0;
                  qx.push(lx);
                  qy.push(ly);
                }
              }
            }
          }

          let head = 0;
          const dxs = [0, 0, -1, 1];
          const dys = [-1, 1, 0, 0];
          while (head < qx.length) {
            const cx = qx[head];
            const cy = qy[head];
            head++;
            for (let d = 0; d < 4; d++) {
              const nx = cx + dxs[d];
              const ny = cy + dys[d];
              if (nx < 0 || nx >= fw || ny < yMin || ny >= fh) continue;
              const lIdx = ny * fw + nx;
              if (vis[lIdx]) continue;
              vis[lIdx] = 1;
              const gx = fr.x + nx;
              const gy = fr.y + ny;
              if (gx < 0 || gx >= W || gy < 0 || gy >= H) continue;
              const pIdx = (gy * W + gx) * 4;
              if (
                data[pIdx + 3] > 0 &&
                isBottomPaperShadowPixel(data[pIdx], data[pIdx + 1], data[pIdx + 2])
              ) {
                data[pIdx + 3] = 0;
                qx.push(nx);
                qy.push(ny);
              }
            }
          }
        }
      }

      // Pass 2: 全切片外轮廓 1px Alpha 收缩（剥离边缘浅色奶油白边）
      for (const fr of Object.values(frames)) {
        const fw = fr.w;
        const fh = fr.h;
        for (let pass = 0; pass < 2; pass++) {
          const toClear: number[] = [];
          for (let ly = 0; ly < fh; ly++) {
            const gy = fr.y + ly;
            if (gy < 0 || gy >= H) continue;
            for (let lx = 0; lx < fw; lx++) {
              const gx = fr.x + lx;
              if (gx < 0 || gx >= W) continue;
              const pIdx = (gy * W + gx) * 4;
              if (data[pIdx + 3] === 0) continue;

              let t4 = 0;
              let t8 = 0;
              for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                  if (dx === 0 && dy === 0) continue;
                  const nx = lx + dx;
                  const ny = ly + dy;
                  const isTrans =
                    nx < 0 ||
                    nx >= fw ||
                    ny < 0 ||
                    ny >= fh ||
                    data[((fr.y + ny) * W + (fr.x + nx)) * 4 + 3] === 0;
                  if (isTrans) {
                    t8++;
                    if (dx === 0 || dy === 0) t4++;
                  }
                }
              }

              if (t4 >= 1 && t8 >= 2 && isOuterHaloPixel(data[pIdx], data[pIdx + 1], data[pIdx + 2])) {
                toClear.push(pIdx);
              } else if (ly >= fh - 4 && t8 >= 7) {
                // 清理底部剥离纸影后残留的孤立 1px 噪点
                toClear.push(pIdx);
              }
            }
          }
          if (toClear.length === 0) break;
          for (let i = 0; i < toClear.length; i++) {
            data[toClear[i] + 3] = 0;
          }
        }

        // Pass 3: 剩余凹角边界像素去晕染色（将残余微亮暖灰边拉向深暖棕内邻描边，保持硬边干净）
        for (let ly = 0; ly < fh; ly++) {
          const gy = fr.y + ly;
          if (gy < 0 || gy >= H) continue;
          for (let lx = 0; lx < fw; lx++) {
            const gx = fr.x + lx;
            if (gx < 0 || gx >= W) continue;
            const pIdx = (gy * W + gx) * 4;
            if (data[pIdx + 3] === 0) continue;

            const r = data[pIdx];
            const g = data[pIdx + 1];
            const b = data[pIdx + 2];
            if (!isOuterHaloPixel(r, g, b)) continue;

            let touchesTrans = false;
            let bestLum = 999;
            let darkR = 76;
            let darkG = 45;
            let darkB = 22;

            for (let dy = -1; dy <= 1; dy++) {
              for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nx = lx + dx;
                const ny = ly + dy;
                if (nx < 0 || nx >= fw || ny < 0 || ny >= fh) {
                  if (dx === 0 || dy === 0) touchesTrans = true;
                  continue;
                }
                const nIdx = ((fr.y + ny) * W + (fr.x + nx)) * 4;
                if (data[nIdx + 3] === 0) {
                  if (dx === 0 || dy === 0) touchesTrans = true;
                } else {
                  const nl = 0.299 * data[nIdx] + 0.587 * data[nIdx + 1] + 0.114 * data[nIdx + 2];
                  if (nl < bestLum) {
                    bestLum = nl;
                    darkR = data[nIdx];
                    darkG = data[nIdx + 1];
                    darkB = data[nIdx + 2];
                  }
                }
              }
            }

            if (touchesTrans) {
              data[pIdx] = Math.round(r * 0.52 + darkR * 0.48);
              data[pIdx + 1] = Math.round(g * 0.52 + darkG * 0.48);
              data[pIdx + 2] = Math.round(b * 0.52 + darkB * 0.48);
            }
          }
        }
      }

      ctx.putImageData(imgData, 0, 0);
      return canvas;
    } catch (err) {
      console.warn("[office-atlas] Defringe fallback to raw image:", err);
      return img;
    }
  }

  private isSheetUsable(sheet: HTMLCanvasElement | HTMLImageElement | null): sheet is HTMLCanvasElement | HTMLImageElement {
    if (!sheet) return false;
    if (sheet instanceof HTMLCanvasElement) return sheet.width > 0 && sheet.height > 0;
    return sheet.complete && sheet.naturalWidth > 0;
  }

  getFrame(atlas: AtlasId, frameId: string): SpriteFrame | null {
    return ATLAS_MANIFEST.atlases[atlas]?.frames[frameId] ?? null;
  }

  private buildGlassForegroundFromBg(img: HTMLImageElement): HTMLCanvasElement | null {
    const { x0, y0, x1, y1 } = GLASS_FOREGROUND_SRC;
    const w = x1 - x0;
    const h = y1 - y0;
    if (w <= 0 || h <= 0) return null;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext("2d");
    if (!g) return null;
    g.imageSmoothingEnabled = false;
    g.drawImage(img, x0, y0, w, h, 0, 0, w, h);
    return canvas;
  }

  /**
   * 主管室玻璃隔断前景层（支持按 X 区间跳过当前打开/半开的门洞，避免静态关门贴图盖住开门动画或穿过门洞的主角）。
   */
  drawGlassPartitionForeground(
    ctx: CanvasRenderingContext2D,
    excludeXRanges?: ReadonlyArray<{ x0: number; x1: number }>,
  ): void {
    if (!this.glassForeground) return;
    const { x0, y0, x1, y1 } = GLASS_FOREGROUND_SRC;
    const h = y1 - y0;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    if (!excludeXRanges || excludeXRanges.length === 0) {
      ctx.drawImage(this.glassForeground, x0, y0);
      ctx.restore();
      return;
    }

    const sorted = [...excludeXRanges]
      .map((r) => ({ x0: Math.max(x0, Math.floor(r.x0)), x1: Math.min(x1, Math.ceil(r.x1)) }))
      .filter((r) => r.x1 > r.x0)
      .sort((a, b) => a.x0 - b.x0);

    let cursor: number = x0;
    for (const ex of sorted) {
      if (ex.x0 > cursor) {
        const segW = ex.x0 - cursor;
        ctx.drawImage(this.glassForeground, cursor - x0, 0, segW, h, cursor, y0, segW, h);
      }
      cursor = Math.max(cursor, ex.x1);
    }
    if (cursor < x1) {
      const segW = x1 - cursor;
      ctx.drawImage(this.glassForeground, cursor - x0, 0, segW, h, cursor, y0, segW, h);
    }
    ctx.restore();
  }

  /**
   * 拆分绘制主管行政办公桌（desk_exec）：
   * - chair: 上半高背转椅靠背（画在坐姿主角背后）
   * - desk: 下半桌面与桌前挡板（画在坐姿主角腿前，避免穿模且离座后桌椅保留）
   */
  drawDeskExecSplit(
    ctx: CanvasRenderingContext2D,
    anchorX: number,
    anchorY: number,
    part: "chair" | "desk",
    scale = 1,
  ): boolean {
    const sheet = this.sheets.furniture;
    if (!this.isSheetUsable(sheet)) return false;
    const f = this.getFrame("furniture", "desk_exec");
    if (!f) return false;

    const splitY = 24; // 0..24 为皮椅靠背，24..63 为行政木桌体
    const px = Math.round(anchorX);
    const py = Math.round(anchorY);
    const dw = Math.max(1, Math.round(f.w * scale));
    const dax = Math.round(f.ax * scale);
    const day = Math.round(f.ay * scale);

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    if (part === "chair") {
      const dh = Math.max(1, Math.round(splitY * scale));
      ctx.drawImage(sheet, f.x, f.y, f.w, splitY, px - dax, py - day, dw, dh);
    } else {
      const deskH = f.h - splitY;
      const dh = Math.max(1, Math.round(deskH * scale));
      this.drawContactShadow(ctx, px, py, {
        shape: "rect",
        radiusX: Math.round(dw * 0.46),
        radiusY: 5,
        offsetX: 2,
        offsetY: 3,
        alpha: 0.28,
      });
      ctx.drawImage(
        sheet,
        f.x,
        f.y + splitY,
        f.w,
        deskH,
        px - dax,
        py - day + Math.round(splitY * scale),
        dw,
        dh,
      );
    }
    ctx.restore();
    return true;
  }

  /**
   * 墙面挂件 / 靠墙道具的 1–3px 贴墙柔投影（底部或右下偏移）。
   */
  drawWallLeanShadow(
    ctx: CanvasRenderingContext2D,
    anchorX: number,
    anchorY: number,
    halfW = 10,
    opts?: { bottom?: boolean },
  ): void {
    const px = Math.round(anchorX);
    const py = Math.round(anchorY);
    ctx.save();
    ctx.fillStyle = WALL_LEAN_SHADOW_RGBA;
    if (opts?.bottom !== false) {
      const w = Math.max(6, halfW * 2);
      fillRoundedRectPath(ctx, px - halfW + 2, py + 1, w, 2.5, 1.2);
    }
    ctx.fillRect(px + halfW - 2, py - 4, 2, 8);
    ctx.restore();
  }

  drawBackground(ctx: CanvasRenderingContext2D): boolean {
    if (!this.bgImg || !this.bgImg.complete || this.bgImg.naturalWidth === 0) {
      return false;
    }
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.bgImg, 0, 0, this.bgImg.naturalWidth, this.bgImg.naturalHeight, 0, 0, SCENE_W, SCENE_H);
    return true;
  }

  /**
   * 绘制深暖棕柔和底部接触投影（SPEC §14.1：rgba(55, 32, 16, 0.28)，向右下/下方偏移 2–4px）。
   * 采用核心投影 + 外圈柔化半影双层叠加，使硬边像素家具与人物真正沉稳落在木地板上。
   */
  drawContactShadow(
    ctx: CanvasRenderingContext2D,
    anchorX: number,
    anchorY: number,
    opts?: ContactShadowOptions,
  ): void {
    const shape = opts?.shape ?? "ellipse";
    const rx = Math.max(4, opts?.radiusX ?? 12);
    const ry = Math.max(2.5, opts?.radiusY ?? 4);
    const ox = opts?.offsetX ?? 2;
    const oy = opts?.offsetY ?? 3;
    const shadowScale = opts?.scale ?? 1;
    const coreAlpha = opts?.alpha ?? 0.28;
    const outerAlpha = +(coreAlpha * 0.44).toFixed(3);
    const rxS = rx * shadowScale;
    const ryS = ry * shadowScale;

    const px = Math.round(anchorX);
    const py = Math.round(anchorY);

    ctx.save();
    if (shape === "rect") {
      // 圆角矩形底部投影：顶边贴在物件底沿内侧，底边向下偏移 oy (2–4px)，水平向右偏移 ox (2–3px)
      const w = rxS * 2;
      const h = ryS * 2;
      const x = px - rxS + ox;
      const y = py - h + oy;
      const r = Math.min(ry, 5);

      ctx.fillStyle = `rgba(55, 32, 16, ${outerAlpha})`;
      fillRoundedRectPath(ctx, x - 1.5, y - 1, w + 3, h + 2.5, r + 1.5);

      ctx.fillStyle = `rgba(55, 32, 16, ${coreAlpha})`;
      fillRoundedRectPath(ctx, x, y, w, h, r);
    } else {
      // 柔和椭圆脚底/盆底接触投影：中心落点相对脚底基线向右下偏移 2–4px
      const cx = px + ox;
      const cy = py - Math.max(1, ry * 0.45) + oy;

      ctx.fillStyle = `rgba(55, 32, 16, ${outerAlpha})`;
      ctx.beginPath();
      ctx.ellipse(cx, cy + 0.5, rxS + 1.8, ryS + 1.1, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = `rgba(55, 32, 16, ${coreAlpha})`;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rxS, ryS, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /**
   * 按底部中心锚点 (anchorX, anchorY) 硬边绘制图集切片，彻底消除帧间漂移抖动。
   */
  drawFrame(
    ctx: CanvasRenderingContext2D,
    atlas: AtlasId,
    frameId: string,
    anchorX: number,
    anchorY: number,
    opts?: DrawSpriteOptions,
  ): boolean {
    const sheet = this.sheets[atlas];
    if (!this.isSheetUsable(sheet)) return false;
    const f = this.getFrame(atlas, frameId);
    if (!f) return false;

    const sx = opts?.scaleX ?? 1;
    const sy = opts?.scaleY ?? 1;
    const flipX = Boolean(opts?.flipX);
    const alpha = opts?.alpha ?? 1;

    const dw = Math.max(1, Math.round(f.w * sx));
    const dh = Math.max(1, Math.round(f.h * sy));
    const dax = Math.round(f.ax * sx);
    const day = Math.round(f.ay * sy);
    const px = Math.round(anchorX);
    const py = Math.round(anchorY);

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    if (alpha < 1) ctx.globalAlpha *= alpha;

    // 底部深暖棕柔和接触阴影（SPEC §14.1：rgba(55, 32, 16, 0.28)，偏移 2–4px）
    if (opts?.shadow) {
      const shape = opts.shadowShape ?? (atlas === "employees" ? "ellipse" : "rect");
      const rx =
        opts.shadowRadiusX ??
        (shape === "rect"
          ? Math.max(8, Math.round(dw * 0.45))
          : Math.max(8, Math.round(dw * 0.40)));
      const ry =
        opts.shadowRadiusY ??
        (shape === "rect"
          ? Math.max(3.5, Math.min(6, Math.round(dh * 0.095)))
          : Math.max(3.2, Math.round(rx * 0.36)));
      this.drawContactShadow(ctx, px, py, {
        shape,
        radiusX: rx,
        radiusY: ry,
        offsetX: opts.shadowOffsetX ?? 2,
        offsetY: opts.shadowOffsetY ?? (atlas === "employees" ? 2.5 : 3),
        alpha: opts.shadowAlpha ?? 0.28,
      });
    }

    if (flipX) {
      ctx.translate(px, py);
      ctx.scale(-1, 1);
      const dx = -(dw - dax);
      const dy = -day;
      ctx.drawImage(sheet, f.x, f.y, f.w, f.h, dx, dy, dw, dh);
    } else {
      const dx = px - dax;
      const dy = py - day;
      ctx.drawImage(sheet, f.x, f.y, f.w, f.h, dx, dy, dw, dh);
    }

    if (opts?.tintOverlay) {
      ctx.fillStyle = opts.tintOverlay;
      ctx.globalCompositeOperation = "source-atop";
      ctx.fillRect(px - dw, py - dh - 4, dw * 2, dh + 8);
    }

    ctx.restore();
    return true;
  }

  /**
   * 仅绘制精灵上半身（例如北排坐在桌后或坐于沙发靠垫上防遮挡），裁剪下半截像素。
   */
  drawFrameClippedBottom(
    ctx: CanvasRenderingContext2D,
    atlas: AtlasId,
    frameId: string,
    anchorX: number,
    anchorY: number,
    clipBottomPx: number,
    opts?: DrawSpriteOptions,
  ): boolean {
    const sheet = this.sheets[atlas];
    if (!this.isSheetUsable(sheet)) return false;
    const f = this.getFrame(atlas, frameId);
    if (!f) return false;

    const cut = Math.max(0, Math.min(f.h - 4, Math.round(clipBottomPx)));
    const visH = f.h - cut;
    const sx = opts?.scaleX ?? 1;
    const sy = opts?.scaleY ?? 1;
    const dw = Math.max(1, Math.round(f.w * sx));
    const dh = Math.max(1, Math.round(visH * sy));
    const dax = Math.round(f.ax * sx);
    const day = Math.round((f.ay - cut) * sy);
    const px = Math.round(anchorX);
    const py = Math.round(anchorY);

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    if (opts?.alpha !== undefined && opts.alpha < 1) ctx.globalAlpha *= opts.alpha;
    if (opts?.shadow) {
      this.drawContactShadow(ctx, px, py, {
        shape: opts.shadowShape ?? "ellipse",
        radiusX: opts.shadowRadiusX ?? Math.max(7, Math.round(dw * 0.38)),
        radiusY: opts.shadowRadiusY ?? 3,
        offsetX: opts.shadowOffsetX ?? 1.5,
        offsetY: opts.shadowOffsetY ?? 2,
        alpha: opts.shadowAlpha ?? 0.22,
      });
    }
    if (opts?.flipX) {
      ctx.translate(px, py);
      ctx.scale(-1, 1);
      ctx.drawImage(sheet, f.x, f.y, f.w, visH, -(dw - dax), -day, dw, dh);
    } else {
      ctx.drawImage(sheet, f.x, f.y, f.w, visH, px - dax, py - day, dw, dh);
    }
    ctx.restore();
    return true;
  }

  /**
   * 导出单个家具切片的透明小缩略图 dataURL，用于 DIY 装修物件栏按钮展示净化后图集贴图。
   */
  getThumbnailDataUrl(atlas: AtlasId, frameId: string, boxSize = 36): string | null {
    const key = `${atlas}:${frameId}:${boxSize}`;
    const cached = this.thumbCache.get(key);
    if (cached) return cached;

    const sheet = this.sheets[atlas];
    if (!this.isSheetUsable(sheet)) return null;
    const f = this.getFrame(atlas, frameId);
    if (!f) return null;

    const c = document.createElement("canvas");
    c.width = boxSize;
    c.height = boxSize;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = false;
    const scale = Math.min((boxSize - 4) / f.w, (boxSize - 4) / f.h, 1.2);
    const dw = Math.max(1, Math.round(f.w * scale));
    const dh = Math.max(1, Math.round(f.h * scale));
    const dx = Math.round((boxSize - dw) / 2);
    const dy = Math.round((boxSize - dh) / 2);
    ctx.drawImage(sheet, f.x, f.y, f.w, f.h, dx, dy, dw, dh);
    const url = c.toDataURL("image/png");
    this.thumbCache.set(key, url);
    return url;
  }
}

export const officeAtlas = new OfficeSpriteAtlas();
