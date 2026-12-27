// PNG 图集精灵加载与硬边切片渲染层（SpriteAtlas）
// - 统一加载 1 张底图（REF-08 处理）+ 3 张透明底 PNG 大图集（主管 / 家具 / 员工）+ JSON 坐标表
// - 渲染层实时离屏去毛边与色键净化（不重画磁盘素材）：清理桌底/沙发底残留浅色纸面阴影块 + 边缘 1px Alpha 收缩 + 杂边去晕染色
// - 底部深暖棕柔和接触投影 rgba(55, 32, 16, 0.28)（含柔化半影，向右下/下方偏移 2–4px），支持圆角矩形与椭圆双形态
// - 渲染时强制 ctx.imageSmoothingEnabled = false，严格按底部中心锚点（ax, ay）对齐防抖

import atlasData from "./assets/office-atlas.json";
import bgUrl from "./assets/office-bg.jpg";

const GLASS_FOREGROUND_SRC = { x0: 19, y0: 144, x1: 728, y1: 214 } as const;
import managersUrl from "./assets/atlas-managers.png";
import furnitureUrl from "./assets/atlas-furniture.png";
import employeesUrl from "./assets/atlas-employees.png";

export type AtlasId = "managers" | "furniture" | "employees";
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

/** 四向 4 帧行走切片索引（迈左脚→并拢→迈右脚→并拢） */
export function walkFrameIndex(stridePhase: number): number {
  const phase = stridePhase % 4;
  return phase < 0 ? (phase + 4) % 4 : Math.floor(phase) % 4;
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

/** 迈步重心起伏、微摆与接触阴影呼吸（像素对齐 Math.round） */
export function computeWalkBodyMotion(stridePhase: number): WalkBodyMotion {
  const strideFrac = stridePhase - Math.floor(stridePhase);
  const phaseRad = strideFrac * Math.PI * 2;
  const bobMag = Math.abs(Math.sin(phaseRad)) * 1.5;
  const bobY = -Math.round(bobMag);
  const swayX = Math.round(Math.sin(phaseRad * 2) * 1);
  const landing = strideFrac < 0.12 || strideFrac > 0.88;
  const scaleX = landing ? 1.03 : 1;
  const scaleY = landing ? 0.97 : 1;
  const bobNorm = clamp01(bobMag / 1.5);
  const shadowScale = 1 - bobNorm * 0.13;
  const shadowAlpha = 0.28 - bobNorm * 0.07;
  return { bobY, swayX, scaleX, scaleY, shadowScale, shadowAlpha };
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
  };
  private loadedCount = 0;
  private readonly totalCount = 4;
  private readonly listeners = new Set<() => void>();
  private readonly thumbCache = new Map<string, string>();
  private loadingStarted = false;

  get isReady(): boolean {
    return this.loadedCount >= this.totalCount;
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

  /** 主管室玻璃隔断前景层：家具与主管绘制完成后、顶层窗光之前叠加（SPEC §14.3 #5） */
  drawGlassPartitionForeground(ctx: CanvasRenderingContext2D): void {
    if (!this.glassForeground) return;
    const { x0, y0 } = GLASS_FOREGROUND_SRC;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.glassForeground, x0, y0);
    ctx.restore();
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
