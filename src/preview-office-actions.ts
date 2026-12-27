/**
 * 派活 #33 预览与验收 Harness：行走坐下真帧接入 + 开源像素标尺/锚点检查器
 *
 * 支持 URL 参数：
 *   ?tab=overview|walk|sit|palette|office  （默认 overview）
 *   ?ruler=1|0                              （默认 1 显示像素标尺/锚点十字/基线）
 *   ?t=275                                  （可选：固定坐下时间轴 ms 便于截图）
 *   ?dist=32                                （可选：固定行走位移 px 便于截图）
 *   ?facing=down|up|left|right              （可选：行走朝向）
 *   ?sitMode=sitdown|sway|standup           （可选：坐姿时序模式）
 *
 * 暴露 window.__officePreview 供截图/录帧自动化精确步进。
 */

import "./tokens.css";
import "./office.css";
import {
  CHAIR_ANCHOR_X,
  CHAIR_ANCHOR_Y,
  CHAIR_FRAME_H,
  CHAIR_FRAME_W,
  SIT_ANCHORS,
  SIT_TIMING_MS,
  STRIDE_CYCLE_PX,
  STRIDE_HALF_PX,
  WALK_ANCHOR_X,
  WALK_ANCHOR_Y,
  WALK_FRAME_H,
  WALK_FRAME_INTERVAL_MS,
  WALK_FRAME_W,
  WALK_SPEED_PX,
  advanceWalkStride,
  computeIdleChairSway,
  computeSitDownPose,
  computeStandUpPose,
  computeWalkBodyMotion,
  officeAtlas,
  resolveEmployeeVariant,
  walkSitFrameId,
  type EmployeeVariant,
  type SitPoseState,
  type WalkFacing,
} from "./office-atlas";
import {
  OFFICE_SEATS,
  renderOfficeHtml,
  startOfficeAnimations,
  type OfficeAgentInput,
  type OfficePresence,
} from "./office";

type HarnessTab = "overview" | "walk" | "sit" | "palette" | "office";
type SitMode = "sitdown" | "sway" | "standup";

interface PreviewApi {
  isAtlasReady: () => boolean;
  setTab: (tab: HarnessTab) => void;
  setRuler: (on: boolean) => void;
  setPaused: (paused: boolean) => void;
  setWalkState: (opts: { dist?: number; speed?: number; facing?: WalkFacing }) => void;
  setSitState: (opts: { mode?: SitMode; elapsedMs?: number }) => void;
  renderNow: () => void;
  getTelemetry: () => Record<string, unknown>;
  captureContactSheet: (kind: "walk" | "sit") => string;
}

declare global {
  interface Window {
    __officePreview?: PreviewApi;
  }
}

const ALL_21_KEYS = Array.from({ length: OFFICE_SEATS }, (_, i) => `muse${i + 1}`);
const ALL_21_VARIANTS: EmployeeVariant[] = ALL_21_KEYS.map((k) => resolveEmployeeVariant(k));

function buildMockOfficeAgents(): OfficeAgentInput[] {
  const presences: OfficePresence[] = [
    "online", "online", "low", "online", "limited", "online", "online",
    "low", "online", "online", "limited", "online", "online", "offline",
    "online", "low", "online", "online", "limited", "online", "online",
  ];
  return ALL_21_KEYS.map((key, i) => {
    const p = presences[i % presences.length];
    return {
      key,
      providerId: "muse",
      uuid: `uuid-${key}`,
      name: key,
      providerName: "Muse",
      presence: p,
      presenceLabel: p,
      unread: i === 2 ? 3 : i === 8 ? 1 : 0,
      active: i === 0,
    };
  });
}

// ---------- 开源像素规范标尺与锚点绘制工具（对齐 LPC / Stardew 32×48 & 32×36 标准） ----------
function drawPixelRulerBox(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  cellW: number,
  cellH: number,
  zoom: number,
  anchorX: number,
  anchorY: number,
  showRuler: boolean,
  label?: string,
  extraBaselines?: Array<{ y: number; color: string; tag: string }>,
): void {
  const pw = cellW * zoom;
  const ph = cellH * zoom;

  ctx.save();
  // 背景棋盘微格（1px 单元清晰可见）
  ctx.fillStyle = "#efe6d4";
  ctx.fillRect(ox, oy, pw, ph);
  if (showRuler && zoom >= 3) {
    ctx.fillStyle = "rgba(122, 78, 45, 0.055)";
    for (let gy = 0; gy < cellH; gy += 4) {
      for (let gx = 0; gx < cellW; gx += 4) {
        if (((gx + gy) >> 2) % 2 === 0) {
          ctx.fillRect(ox + gx * zoom, oy + gy * zoom, 4 * zoom, 4 * zoom);
        }
      }
    }
    // 底部 2px 阴影留白带（y = anchorY .. cellH）
    if (cellH - anchorY >= 2) {
      ctx.fillStyle = "rgba(200, 109, 81, 0.14)";
      ctx.fillRect(ox, oy + anchorY * zoom, pw, (cellH - anchorY) * zoom);
    }
  }

  ctx.strokeStyle = "#b59672";
  ctx.lineWidth = 1;
  ctx.strokeRect(ox + 0.5, oy + 0.5, pw - 1, ph - 1);

  if (showRuler) {
    // 顶部 X 像素标尺刻度（每 4px 细刻度，每 8px 粗刻度 + 数字）
    ctx.fillStyle = "#6e4f37";
    ctx.strokeStyle = "rgba(110, 79, 55, 0.55)";
    ctx.font = '600 9px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    for (let x = 0; x <= cellW; x += 4) {
      const px = ox + x * zoom + 0.5;
      const isCenter = x === anchorX;
      const major = x % 8 === 0 || isCenter;
      ctx.strokeStyle = isCenter ? "#c8402e" : "rgba(110, 79, 55, 0.55)";
      ctx.beginPath();
      ctx.moveTo(px, oy);
      ctx.lineTo(px, oy - (major ? 5 : 3));
      ctx.stroke();
      if (major && x > 0 && x < cellW) {
        ctx.fillStyle = isCenter ? "#c8402e" : "#6e4f37";
        ctx.fillText(String(x), px, oy - 5);
      }
    }
    // 左侧 Y 像素标尺刻度
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let y = 0; y <= cellH; y += 4) {
      const py = oy + y * zoom + 0.5;
      const major = y % 8 === 0;
      ctx.beginPath();
      ctx.moveTo(ox, py);
      ctx.lineTo(ox - (major ? 5 : 3), py);
      ctx.stroke();
      if (major && y > 0 && y < cellH) {
        ctx.fillText(String(y), ox - 6, py);
      }
    }

    // 额外参考基线（如臀部椅面 y=40）
    if (extraBaselines) {
      for (const b of extraBaselines) {
        const by = oy + b.y * zoom + 0.5;
        ctx.save();
        ctx.strokeStyle = b.color;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(ox, by);
        ctx.lineTo(ox + pw, by);
        ctx.stroke();
        ctx.fillStyle = b.color;
        ctx.font = '700 9px "JetBrains Mono", ui-monospace, monospace';
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        ctx.fillText(b.tag, ox + 3, by - 1);
        ctx.restore();
      }
    }
  }

  if (label) {
    ctx.fillStyle = "#3c2314";
    ctx.font = '700 10px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(label, ox + 4, oy + 3);
  }
  ctx.restore();
}

function drawAnchorCrosshair(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  cellW: number,
  zoom: number,
  anchorX: number,
  anchorY: number,
  showRuler: boolean,
): void {
  if (!showRuler) return;
  const ax = ox + anchorX * zoom + 0.5;
  const ay = oy + anchorY * zoom + 0.5;
  ctx.save();
  // 水平基线（红橙虚线）
  ctx.strokeStyle = "rgba(214, 58, 42, 0.72)";
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 2]);
  ctx.beginPath();
  ctx.moveTo(ox, ay);
  ctx.lineTo(ox + cellW * zoom, ay);
  ctx.stroke();
  ctx.setLineDash([]);
  // 垂直中轴（淡青）
  ctx.strokeStyle = "rgba(68, 128, 152, 0.35)";
  ctx.beginPath();
  ctx.moveTo(ax, oy);
  ctx.lineTo(ax, ay + 6);
  ctx.stroke();
  // 锚点十字
  ctx.strokeStyle = "#d62e1f";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(ax - 5, ay);
  ctx.lineTo(ax + 5, ay);
  ctx.moveTo(ax, ay - 5);
  ctx.lineTo(ax, ay + 5);
  ctx.stroke();
  ctx.restore();
}

// ---------- 离屏放大绘制单个精灵（确保绝对硬边 pixelated） ----------
const scratchCell = document.createElement("canvas");
scratchCell.width = 96;
scratchCell.height = 96;
const scratchCtx = scratchCell.getContext("2d")!;

function blitPixelScaled(
  dst: CanvasRenderingContext2D,
  dstX: number,
  dstY: number,
  logicalW: number,
  logicalH: number,
  zoom: number,
  drawLogical: (c: CanvasRenderingContext2D) => void,
): void {
  if (scratchCell.width < logicalW || scratchCell.height < logicalH) {
    scratchCell.width = Math.max(scratchCell.width, logicalW);
    scratchCell.height = Math.max(scratchCell.height, logicalH);
  }
  scratchCtx.clearRect(0, 0, logicalW, logicalH);
  scratchCtx.imageSmoothingEnabled = false;
  drawLogical(scratchCtx);
  dst.save();
  dst.imageSmoothingEnabled = false;
  dst.drawImage(scratchCell, 0, 0, logicalW, logicalH, dstX, dstY, logicalW * zoom, logicalH * zoom);
  dst.restore();
}

// ---------- 主 Harness 状态与控制器 ----------
class OfficeActionsHarness {
  private readonly root: HTMLElement;
  private tab: HarnessTab = "overview";
  private showRuler = true;
  private paused = false;
  private slowMo = false;

  // 行走跑步机状态（严格绑定 SPEC §20.2 公式）
  private walkFacing: WalkFacing = "right";
  private walkSpeed = WALK_SPEED_PX; // 64 px/s
  private walkDist = 0;
  private walkStridePhase = 0;
  private walkFrameIndex = 0;
  private walkTransitionsIn64 = 0;
  private walkVariantIdx = 0;

  // 坐下时序状态（SPEC §20.3）
  private sitMode: SitMode = "sitdown";
  private sitElapsedMs = 260;
  private sitAutoLoop = true;
  private sitVariantIdx = 1;

  // 渲染元素
  private canvasEl!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;
  private officeHostEl!: HTMLDivElement;
  private telemetryEl!: HTMLDivElement;
  private fpsBadgeEl!: HTMLSpanElement;
  private sitSliderEl!: HTMLInputElement;
  private sitTimeReadoutEl!: HTMLSpanElement;
  private walkDistSliderEl!: HTMLInputElement;
  private lastTick = 0;
  private fpsSamples: number[] = [];
  private officeMounted = false;

  constructor(root: HTMLElement) {
    this.root = root;
    this.parseQueryParams();
    this.injectStyles();
    this.buildDom();
    this.bindControls();
    this.exposeApi();

    officeAtlas.onUpdate(() => this.renderCurrentTab());
    officeAtlas.load();

    this.lastTick = performance.now();
    requestAnimationFrame(this.loop);
  }

  private parseQueryParams(): void {
    const sp = new URLSearchParams(window.location.search);
    const t = sp.get("tab");
    if (t === "overview" || t === "walk" || t === "sit" || t === "palette" || t === "office") {
      this.tab = t;
    }
    if (sp.get("ruler") === "0") this.showRuler = false;
    const f = sp.get("facing");
    if (f === "down" || f === "up" || f === "left" || f === "right") this.walkFacing = f;
    const sm = sp.get("sitMode");
    if (sm === "sitdown" || sm === "sway" || sm === "standup") this.sitMode = sm;
    if (sp.has("t")) {
      const val = Number(sp.get("t"));
      if (Number.isFinite(val)) {
        this.sitElapsedMs = Math.max(0, val);
        this.sitAutoLoop = false;
        this.paused = true;
      }
    }
    if (sp.has("dist")) {
      const d = Number(sp.get("dist"));
      if (Number.isFinite(d)) {
        this.setWalkDistance(d, sp.get("speed") === "0" ? 0 : WALK_SPEED_PX);
        this.paused = true;
      }
    }
  }

  private setWalkDistance(distPx: number, speed = this.walkSpeed): void {
    this.walkDist = Math.max(0, distPx);
    this.walkSpeed = speed;
    if (speed <= 0) {
      const s = advanceWalkStride(0, 0, 0);
      this.walkStridePhase = s.stridePhase;
      this.walkFrameIndex = s.frameIndex;
      this.walkTransitionsIn64 = 0;
    } else {
      const totalSteps = this.walkDist / STRIDE_HALF_PX;
      this.walkStridePhase = ((totalSteps % 4) + 4) % 4;
      this.walkFrameIndex = Math.floor(this.walkStridePhase);
      this.walkTransitionsIn64 = Math.floor((this.walkDist % 64) / STRIDE_HALF_PX);
    }
  }

  private injectStyles(): void {
    const style = document.createElement("style");
    style.textContent = `
      * { box-sizing: border-box; }
      html, body, #office-actions-harness {
        margin: 0; padding: 0; width: 100%; min-height: 100vh;
        background: #f6efe2; color: #3c2314;
        font-family: system-ui, "PingFang SC", "Segoe UI", sans-serif;
      }
      .oa-shell {
        max-width: 1440px; margin: 0 auto; padding: 12px 16px 18px;
        display: flex; flex-direction: column; gap: 10px;
      }
      .oa-header {
        display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;
        background: #e8d4b4; border: 2px solid #7a4e2d; border-radius: 12px; padding: 8px 14px;
        box-shadow: 0 3px 0 rgba(60, 35, 20, 0.14);
      }
      .oa-title {
        display: flex; align-items: center; gap: 10px; font-weight: 800; font-size: 15px;
      }
      .oa-plaque {
        background: #e8be7a; border: 2px solid #7a4e2d; border-radius: 8px;
        padding: 2px 10px; font-size: 12px; font-weight: 800; color: #3c2314;
      }
      .oa-tabs { display: flex; gap: 6px; flex-wrap: wrap; }
      .oa-btn {
        border: 2px solid #7a4e2d; background: #fffdf7; color: #3c2314;
        border-radius: 9px; padding: 4px 11px; font-size: 12px; font-weight: 700;
        cursor: pointer; box-shadow: 0 2px 0 rgba(60, 35, 20, 0.22);
        transition: transform 140ms ease, background 140ms ease;
      }
      .oa-btn:hover { background: #fbf5e9; transform: translateY(-1px); }
      .oa-btn:active { transform: translateY(2px); box-shadow: none; }
      .oa-btn.is-active { background: #6b8e70; color: #fffdf7; }
      .oa-btn.is-warn { background: #c86d51; color: #fffdf7; }
      .oa-toolbar {
        display: flex; align-items: center; flex-wrap: wrap; gap: 10px;
        background: #fffdf7; border: 1.5px solid #d8c5a8; border-radius: 10px; padding: 7px 12px;
        font-size: 12px; font-variant-numeric: tabular-nums;
      }
      .oa-group { display: inline-flex; align-items: center; gap: 6px; }
      .oa-sep { width: 1px; height: 20px; background: #d8c5a8; }
      .oa-mono { font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 11.5px; }
      .oa-fps {
        background: #e3ede4; color: #2f5436; border: 1px solid #6b8e70;
        border-radius: 999px; padding: 2px 9px; font-weight: 700; font-size: 11px;
      }
      .oa-stage-card {
        background: #fffdf7; border: 2px solid #7a4e2d; border-radius: 14px; padding: 10px;
        box-shadow: 0 4px 0 rgba(60, 35, 20, 0.10), 0 8px 20px rgba(60, 35, 20, 0.12);
      }
      .oa-canvas {
        display: block; width: 100%; height: auto; border-radius: 8px;
        image-rendering: pixelated; background: #f8f2e6;
      }
      .oa-office-host {
        width: 100%; height: 640px; display: none; border-radius: 10px; overflow: hidden;
      }
      .oa-office-host.is-visible { display: flex; }
      .oa-telemetry {
        display: flex; flex-wrap: wrap; gap: 10px; align-items: center;
        background: #f1e6d2; border: 1.5px solid #d8c5a8; border-radius: 10px; padding: 7px 12px;
        font-size: 11.5px; font-family: "JetBrains Mono", ui-monospace, monospace;
        font-variant-numeric: tabular-nums; color: #3c2314;
      }
      .oa-chip {
        background: #fffdf7; border: 1px solid #c9b08e; border-radius: 6px; padding: 2px 7px;
      }
      .oa-chip b { color: #7a4e2d; }
    `;
    document.head.appendChild(style);
  }

  private buildDom(): void {
    this.root.innerHTML = `
      <div class="oa-shell">
        <header class="oa-header">
          <div class="oa-title">
            <span class="oa-plaque">派活 #35 · SPEC §20/§22</span>
            <span>Q 版四向行走 & 坐下椅子真帧预览与像素标尺/锚点 Harness</span>
            <span class="oa-fps" data-fps>-- FPS</span>
          </div>
          <nav class="oa-tabs">
            <button type="button" class="oa-btn" data-tab="overview">总览验收板</button>
            <button type="button" class="oa-btn" data-tab="walk">四向行走 & 防滑步</button>
            <button type="button" class="oa-btn" data-tab="sit">坐下时序 & 椅子分层</button>
            <button type="button" class="oa-btn" data-tab="palette">21 员工换色复用</button>
            <button type="button" class="oa-btn" data-tab="office">实景办公室 (30 FPS)</button>
          </nav>
        </header>

        <div class="oa-toolbar">
          <div class="oa-group">
            <button type="button" class="oa-btn" data-act="ruler">标尺/锚点: 开</button>
            <button type="button" class="oa-btn" data-act="pause">暂停</button>
            <button type="button" class="oa-btn" data-act="slow">0.5× 慢放</button>
          </div>
          <span class="oa-sep"></span>
          <div class="oa-group">
            <span>行走方向:</span>
            <button type="button" class="oa-btn" data-dir="down">↓</button>
            <button type="button" class="oa-btn" data-dir="up">↑</button>
            <button type="button" class="oa-btn" data-dir="left">←</button>
            <button type="button" class="oa-btn" data-dir="right">→</button>
            <button type="button" class="oa-btn" data-act="stop-walk">急停 speed=0</button>
            <label class="oa-mono">位移
              <input type="range" min="0" max="64" step="1" value="0" data-walk-dist style="width:92px;vertical-align:middle;" />
            </label>
          </div>
          <span class="oa-sep"></span>
          <div class="oa-group">
            <span>坐姿时序:</span>
            <button type="button" class="oa-btn" data-sitmode="sitdown">坐下 450ms</button>
            <button type="button" class="oa-btn" data-sitmode="sway">微晃 1200ms</button>
            <button type="button" class="oa-btn" data-sitmode="standup">起身 220ms</button>
            <input type="range" min="0" max="450" step="5" value="260" data-sit-slider style="width:108px;vertical-align:middle;" />
            <span class="oa-mono" data-sit-time>260ms</span>
          </div>
          <span class="oa-sep"></span>
          <div class="oa-group">
            <button type="button" class="oa-btn" data-export="walk">导出行走录帧条</button>
            <button type="button" class="oa-btn" data-export="sit">导出坐下录帧条</button>
          </div>
        </div>

        <div class="oa-stage-card">
          <canvas class="oa-canvas" width="1360" height="780"></canvas>
          <div class="oa-office-host"></div>
        </div>

        <div class="oa-telemetry" data-telemetry></div>
      </div>
    `;

    this.canvasEl = this.root.querySelector<HTMLCanvasElement>(".oa-canvas")!;
    this.ctx = this.canvasEl.getContext("2d")!;
    this.officeHostEl = this.root.querySelector<HTMLDivElement>(".oa-office-host")!;
    this.telemetryEl = this.root.querySelector<HTMLDivElement>("[data-telemetry]")!;
    this.fpsBadgeEl = this.root.querySelector<HTMLSpanElement>("[data-fps]")!;
    this.sitSliderEl = this.root.querySelector<HTMLInputElement>("[data-sit-slider]")!;
    this.sitTimeReadoutEl = this.root.querySelector<HTMLSpanElement>("[data-sit-time]")!;
    this.walkDistSliderEl = this.root.querySelector<HTMLInputElement>("[data-walk-dist]")!;
    this.syncToolbarUi();
  }

  private bindControls(): void {
    this.root.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.setTab(btn.dataset.tab as HarnessTab);
      });
    });

    this.root.querySelector<HTMLButtonElement>('[data-act="ruler"]')?.addEventListener("click", () => {
      this.showRuler = !this.showRuler;
      this.syncToolbarUi();
      this.renderCurrentTab();
    });

    this.root.querySelector<HTMLButtonElement>('[data-act="pause"]')?.addEventListener("click", () => {
      this.paused = !this.paused;
      this.syncToolbarUi();
    });

    this.root.querySelector<HTMLButtonElement>('[data-act="slow"]')?.addEventListener("click", () => {
      this.slowMo = !this.slowMo;
      this.syncToolbarUi();
    });

    this.root.querySelector<HTMLButtonElement>('[data-act="stop-walk"]')?.addEventListener("click", () => {
      this.walkSpeed = this.walkSpeed > 0 ? 0 : WALK_SPEED_PX;
      if (this.walkSpeed === 0) {
        this.setWalkDistance(this.walkDist, 0);
      }
      this.syncToolbarUi();
      this.renderCurrentTab();
    });

    this.root.querySelectorAll<HTMLButtonElement>("[data-dir]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.walkFacing = btn.dataset.dir as WalkFacing;
        this.walkSpeed = WALK_SPEED_PX;
        this.syncToolbarUi();
        this.renderCurrentTab();
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>("[data-sitmode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.sitMode = btn.dataset.sitmode as SitMode;
        this.sitElapsedMs = 0;
        this.sitAutoLoop = true;
        this.sitSliderEl.max = String(
          this.sitMode === "sitdown"
            ? SIT_TIMING_MS.total
            : this.sitMode === "sway"
              ? SIT_TIMING_MS.swayDur
              : SIT_TIMING_MS.standUp,
        );
        this.syncToolbarUi();
        this.renderCurrentTab();
      });
    });

    this.sitSliderEl.addEventListener("input", () => {
      this.sitAutoLoop = false;
      this.sitElapsedMs = Number(this.sitSliderEl.value);
      this.sitTimeReadoutEl.textContent = `${Math.round(this.sitElapsedMs)}ms`;
      this.renderCurrentTab();
    });

    this.walkDistSliderEl.addEventListener("input", () => {
      this.paused = true;
      this.setWalkDistance(Number(this.walkDistSliderEl.value), WALK_SPEED_PX);
      this.syncToolbarUi();
      this.renderCurrentTab();
    });

    this.root.querySelectorAll<HTMLButtonElement>("[data-export]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const kind = btn.dataset.export as "walk" | "sit";
        const url = this.captureContactSheet(kind);
        const a = document.createElement("a");
        a.href = url;
        a.download = `dispatch33-${kind}-filmstrip.png`;
        a.click();
      });
    });
  }

  private syncToolbarUi(): void {
    this.root.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.tab === this.tab);
    });
    const rulerBtn = this.root.querySelector<HTMLButtonElement>('[data-act="ruler"]');
    if (rulerBtn) {
      rulerBtn.textContent = this.showRuler ? "标尺/锚点: 开" : "标尺/锚点: 关";
      rulerBtn.classList.toggle("is-active", this.showRuler);
    }
    const pauseBtn = this.root.querySelector<HTMLButtonElement>('[data-act="pause"]');
    if (pauseBtn) {
      pauseBtn.textContent = this.paused ? "▶ 继续" : "⏸ 暂停";
      pauseBtn.classList.toggle("is-warn", this.paused);
    }
    const slowBtn = this.root.querySelector<HTMLButtonElement>('[data-act="slow"]');
    if (slowBtn) slowBtn.classList.toggle("is-active", this.slowMo);
    const stopBtn = this.root.querySelector<HTMLButtonElement>('[data-act="stop-walk"]');
    if (stopBtn) {
      stopBtn.classList.toggle("is-warn", this.walkSpeed === 0);
      stopBtn.textContent = this.walkSpeed === 0 ? "已急停 (frame=0)" : "急停 speed=0";
    }
    this.root.querySelectorAll<HTMLButtonElement>("[data-dir]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.dir === this.walkFacing);
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-sitmode]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.sitmode === this.sitMode);
    });
    this.sitSliderEl.max = String(
      this.sitMode === "sitdown"
        ? SIT_TIMING_MS.total
        : this.sitMode === "sway"
          ? SIT_TIMING_MS.swayDur
          : SIT_TIMING_MS.standUp,
    );
    this.sitSliderEl.value = String(Math.round(this.sitElapsedMs));
    this.sitTimeReadoutEl.textContent = `${Math.round(this.sitElapsedMs)}ms`;
    this.walkDistSliderEl.value = String(Math.round(this.walkDist % 65));

    const isOffice = this.tab === "office";
    this.canvasEl.style.display = isOffice ? "none" : "block";
    this.officeHostEl.classList.toggle("is-visible", isOffice);
    if (isOffice && !this.officeMounted) {
      this.officeMounted = true;
      const mockAgents = buildMockOfficeAgents();
      const onlineCount = mockAgents.filter((a) => a.presence !== "offline").length;
      this.officeHostEl.innerHTML = renderOfficeHtml(mockAgents, 0, 1, mockAgents.length, onlineCount);
      startOfficeAnimations();
    }
  }

  setTab(tab: HarnessTab): void {
    this.tab = tab;
    this.syncToolbarUi();
    this.renderCurrentTab();
  }

  private getCurrentSitPose(facing: "down" | "up"): SitPoseState {
    if (this.sitMode === "sway") return computeIdleChairSway(this.sitElapsedMs, facing);
    if (this.sitMode === "standup") return computeStandUpPose(this.sitElapsedMs, facing, 1);
    return computeSitDownPose(this.sitElapsedMs, facing, 1);
  }

  // ---------- 主循环（同样封顶 30 FPS 校验观察预算） ----------
  private readonly loop = (now: number): void => {
    requestAnimationFrame(this.loop);
    const dtMs = Math.min(60, Math.max(1, now - this.lastTick));
    if (dtMs < 1000 / 30 - 0.5) return;
    this.lastTick = now;

    this.fpsSamples.push(1000 / dtMs);
    if (this.fpsSamples.length > 20) this.fpsSamples.shift();
    const avgFps = this.fpsSamples.reduce((a, b) => a + b, 0) / this.fpsSamples.length;
    this.fpsBadgeEl.textContent = `${avgFps.toFixed(1)} FPS (≤30 封顶)`;

    if (!this.paused && this.tab !== "office") {
      const scale = this.slowMo ? 0.5 : 1;
      const dtSec = (dtMs / 1000) * scale;

      if (this.walkSpeed > 0) {
        const step = this.walkSpeed * dtSec;
        this.walkDist += step;
        const adv = advanceWalkStride(this.walkStridePhase, step, this.walkSpeed);
        this.walkStridePhase = adv.stridePhase;
        this.walkFrameIndex = adv.frameIndex;
        this.walkTransitionsIn64 = Math.floor((this.walkDist % 64) / STRIDE_HALF_PX);
      } else {
        const adv = advanceWalkStride(0, 0, 0);
        this.walkStridePhase = adv.stridePhase;
        this.walkFrameIndex = adv.frameIndex;
      }

      if (this.sitAutoLoop) {
        const cycleDur =
          this.sitMode === "sitdown"
            ? SIT_TIMING_MS.total + 950
            : this.sitMode === "sway"
              ? SIT_TIMING_MS.swayDur + 400
              : SIT_TIMING_MS.standUp + 600;
        this.sitElapsedMs = (this.sitElapsedMs + dtMs * scale) % cycleDur;
        const clampedMax =
          this.sitMode === "sitdown"
            ? SIT_TIMING_MS.total
            : this.sitMode === "sway"
              ? SIT_TIMING_MS.swayDur
              : SIT_TIMING_MS.standUp;
        this.sitSliderEl.value = String(Math.round(Math.min(clampedMax, this.sitElapsedMs)));
        this.sitTimeReadoutEl.textContent = `${Math.round(Math.min(clampedMax, this.sitElapsedMs))}ms`;
      }

      this.renderCurrentTab();
    }
  };

  // ---------- 渲染各验收面板 ----------
  renderCurrentTab(): void {
    if (this.tab === "office") {
      this.updateTelemetry();
      return;
    }
    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = "#f8f2e6";
    ctx.fillRect(0, 0, this.canvasEl.width, this.canvasEl.height);

    if (!officeAtlas.hasWalkSit || !officeAtlas.hasWalkChibi) {
      ctx.fillStyle = "#6e4f37";
      ctx.font = '700 15px system-ui, sans-serif';
      ctx.fillText("正在加载 atlas-walk-chibi.png 与 atlas-walk-sit.png 真帧精灵图集…", 32, 48);
      return;
    }

    if (this.tab === "overview") this.renderOverview(ctx);
    else if (this.tab === "walk") this.renderWalkDeepDive(ctx);
    else if (this.tab === "sit") this.renderSitDeepDive(ctx);
    else if (this.tab === "palette") this.renderPaletteGallery(ctx);

    this.updateTelemetry();
  }

  private drawPanelFrame(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, title: string): void {
    ctx.save();
    ctx.fillStyle = "#fffdf7";
    ctx.strokeStyle = "#c9b08e";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#e8d4b4";
    ctx.beginPath();
    ctx.roundRect(x + 1, y + 1, w - 2, 26, [9, 9, 0, 0]);
    ctx.fill();
    ctx.fillStyle = "#3c2314";
    ctx.font = '700 12px system-ui, "PingFang SC", sans-serif';
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(title, x + 12, y + 14);
    ctx.restore();
  }

  private renderOverview(ctx: CanvasRenderingContext2D): void {
    // 1. 左上：四向 4 帧行走跑步机 & 防滑步标尺
    this.drawPanelFrame(ctx, 12, 12, 662, 370, `① Q 版四向行走 (32×48, 锚点 16,46, ${WALK_FRAME_INTERVAL_MS}ms) & 防滑步 (64px/s ÷ 8px = 8切帧/2循环)`);
    const vWalk = ALL_21_VARIANTS[this.walkVariantIdx];
    const moving = this.walkSpeed > 0;
    const motion = moving
      ? computeWalkBodyMotion(this.walkStridePhase)
      : { bobY: 0, swayX: 0, scaleX: 1, scaleY: 1, shadowScale: 1, shadowAlpha: 0.28 };

    // 4 个方向同时并排跑在木地板标尺跑道上！
    const dirs: WalkFacing[] = ["down", "up", "left", "right"];
    const dirLabels: Record<WalkFacing, string> = { down: "DOWN ↓", up: "UP ↑", left: "LEFT ←", right: "RIGHT →" };
    const zWalk = 3;
    dirs.forEach((d, idx) => {
      const bx = 40 + idx * 154;
      const by = 64;
      drawPixelRulerBox(ctx, bx, by, WALK_FRAME_W, WALK_FRAME_H, zWalk, WALK_ANCHOR_X, WALK_ANCHOR_Y, this.showRuler, dirLabels[d]);
      const fid = walkSitFrameId(d, this.walkFrameIndex, moving);
      blitPixelScaled(ctx, bx, by, WALK_FRAME_W, WALK_FRAME_H, zWalk, (c) => {
        // 暖木地板参考缝隙（随 walkDist 同步反向移动验证防滑步）
        const plankShift = Math.round(this.walkDist % 8);
        c.fillStyle = "rgba(138, 92, 52, 0.22)";
        if (d === "left" || d === "right") {
          const sgn = d === "right" ? -1 : 1;
          for (let px = -8; px < WALK_FRAME_W + 8; px += 8) {
            c.fillRect(px + sgn * plankShift, WALK_ANCHOR_Y, 1, 2);
          }
        }
        officeAtlas.drawContactShadow(c, WALK_ANCHOR_X, WALK_ANCHOR_Y, {
          shape: "ellipse",
          radiusX: 9,
          radiusY: 3.2,
          offsetX: 1,
          offsetY: 1,
          scale: motion.shadowScale,
          alpha: motion.shadowAlpha,
        });
        officeAtlas.drawWalkSitCharacter(
          c,
          ALL_21_VARIANTS[(this.walkVariantIdx + idx) % ALL_21_VARIANTS.length],
          fid,
          d,
          "stand",
          WALK_ANCHOR_X + motion.swayX,
          WALK_ANCHOR_Y + motion.bobY,
          { scaleX: motion.scaleX, scaleY: motion.scaleY, shadow: false },
        );
      });
      drawAnchorCrosshair(ctx, bx, by, WALK_FRAME_W, zWalk, WALK_ANCHOR_X, WALK_ANCHOR_Y, this.showRuler);
    });

    // 下半部：当前选定方向的 4 帧完整循环 [0:左脚前, 1:并拢, 2:右脚前, 3:并拢]
    const stripY = 234;
    const fNames = ["[0] 左脚前", "[1] 并拢", "[2] 右脚前", "[3] 并拢"];
    for (let f = 0; f < 4; f++) {
      const fx = 40 + f * 154;
      const active = moving && this.walkFrameIndex === f;
      if (active) {
        ctx.fillStyle = "rgba(107, 142, 112, 0.20)";
        ctx.fillRect(fx - 4, stripY - 4, WALK_FRAME_W * 2.5 + 8, WALK_FRAME_H * 2.5 + 24);
      }
      drawPixelRulerBox(ctx, fx, stripY, WALK_FRAME_W, WALK_FRAME_H, 2.5, WALK_ANCHOR_X, WALK_ANCHOR_Y, false, fNames[f]);
      blitPixelScaled(ctx, fx, stripY, WALK_FRAME_W, WALK_FRAME_H, 2.5, (c) => {
        officeAtlas.drawWalkSitCharacter(c, vWalk, `walk_${this.walkFacing}_${f}`, this.walkFacing, "stand", WALK_ANCHOR_X, WALK_ANCHOR_Y);
      });
      drawAnchorCrosshair(ctx, fx, stripY, WALK_FRAME_W, 2.5, WALK_ANCHOR_X, WALK_ANCHOR_Y, this.showRuler);
    }

    // 2. 右上：坐下全过程实时舞台（正面 down + 背面 up 双机位对照！）
    this.drawPanelFrame(ctx, 686, 12, 662, 370, "② 坐下时序 (拉椅200 / 半蹲150 / 回弹100ms) + 椅子微晃 & 5层Z-Order遮挡");
    const vSit = ALL_21_VARIANTS[this.sitVariantIdx];
    const poseDown = this.getCurrentSitPose("down");
    const poseUp = this.getCurrentSitPose("up");

    const sitStages: Array<{ title: string; facing: "down" | "up"; pose: SitPoseState; ox: number }> = [
      { title: "正面正坐 DOWN (扶手前缘轻遮)", facing: "down", pose: poseDown, ox: 724 },
      { title: "背面背坐 UP (靠背遮挡腰背)", facing: "up", pose: poseUp, ox: 944 },
    ];
    for (const s of sitStages) {
      const oy = 64;
      const cellW = 44;
      const cellH = 58;
      const z = 4;
      drawPixelRulerBox(ctx, s.ox, oy, cellW, cellH, z, 22, 48, this.showRuler, s.title);
      blitPixelScaled(ctx, s.ox, oy, cellW, cellH, z, (c) => {
        officeAtlas.drawLayeredSeatedEmployee(c, vSit, s.facing, 22, 48, s.pose, { showShadow: true });
      });
      drawAnchorCrosshair(ctx, s.ox, oy, cellW, z, 22, 48, this.showRuler);
    }

    // 右侧实时参数表 + 时序条
    const infoX = 1146;
    const infoY = 66;
    const lines = [
      `阶段: ${poseDown.phase}`,
      `姿态: ${poseDown.posture}`,
      `锚点: (${poseDown.charAnchorX}, ${poseDown.charAnchorY})`,
      `角色 dy: ${poseDown.charDy.toFixed(1)}px`,
      `角色 scaleY: ${poseDown.charScaleY.toFixed(3)}`,
      `椅子 dy: ${poseDown.chairDy.toFixed(1)}px`,
      `椅子 dx: ${poseDown.chairDx}px`,
      `椅子 tilt: ${poseDown.chairTiltDeg.toFixed(2)}°`,
      `阴影 dy: ${poseDown.shadowDy.toFixed(1)}px`,
      `阴影 scale: ${poseDown.shadowScale.toFixed(2)}×`,
      `阴影 alpha: ${poseDown.shadowAlpha.toFixed(2)}`,
    ];
    ctx.fillStyle = "#f5ecdc";
    ctx.strokeStyle = "#c9b08e";
    ctx.lineWidth = 1;
    ctx.fillRect(infoX, infoY, 188, 226);
    ctx.strokeRect(infoX, infoY, 188, 226);
    ctx.fillStyle = "#3c2314";
    ctx.font = '600 11px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    lines.forEach((ln, i) => ctx.fillText(ln, infoX + 8, infoY + 8 + i * 19));

    // 时序进度条（0..200 pull_out | 200..350 squat | 350..450 settle_bounce）
    const barX = 724;
    const barY = 326;
    const barW = 608;
    const barH = 26;
    const segs = [
      { label: "1.拉椅 0-200ms (+6px)", w: barW * (200 / 450), color: "#e8be7a" },
      { label: "2.半蹲 200-350ms (+2°)", w: barW * (150 / 450), color: "#c86d51" },
      { label: "3.回弹 350-450ms (-1→0)", w: barW * (100 / 450), color: "#6b8e70" },
    ];
    let sx = barX;
    for (const seg of segs) {
      ctx.fillStyle = seg.color;
      ctx.fillRect(sx, barY, seg.w, barH);
      ctx.strokeStyle = "#5c381a";
      ctx.strokeRect(sx, barY, seg.w, barH);
      ctx.fillStyle = "#fffdf7";
      ctx.font = '700 10.5px system-ui, sans-serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(seg.label, sx + seg.w / 2, barY + barH / 2);
      sx += seg.w;
    }
    if (this.sitMode === "sitdown") {
      const curX = barX + (Math.min(450, this.sitElapsedMs) / 450) * barW;
      ctx.fillStyle = "#2b160a";
      ctx.fillRect(curX - 2, barY - 4, 4, barH + 8);
    }

    // 3. 左下：椅子 5 层 Z-Order 拆解条（背坐 UP + 椅子动画 4 帧）
    this.drawPanelFrame(ctx, 12, 394, 662, 374, "③ 椅子分层 Z-Order 拆解 (32×36, 锚点 16,34) + 椅子动画 4 帧 (拉/推/倾/晃)");
    const zLayer = 3;
    const layerItems: Array<{ label: string; draw: (c: CanvasRenderingContext2D) => void }> = [
      {
        label: "L1: shadow+back",
        draw: (c) => {
          officeAtlas.drawContactShadow(c, 18, 44, { radiusX: 10, radiusY: 3.8, offsetX: 2, offsetY: 2, alpha: 0.28 });
          officeAtlas.drawChairLayer(c, "chair_up_back", 18, 44);
        },
      },
      {
        label: "L2: +char(up)",
        draw: (c) => {
          officeAtlas.drawContactShadow(c, 18, 44, { radiusX: 10, radiusY: 3.8, offsetX: 2, offsetY: 2, alpha: 0.28 });
          officeAtlas.drawChairLayer(c, "chair_up_back", 18, 44);
          officeAtlas.drawWalkSitCharacter(c, vSit, "sit_up_seated", "up", "seated", 18, 44);
        },
      },
      {
        label: "L3: chair_front",
        draw: (c) => {
          officeAtlas.drawChairLayer(c, "chair_up_front", 18, 44);
        },
      },
      {
        label: "L4: 合成遮挡(UP)",
        draw: (c) => {
          officeAtlas.drawLayeredSeatedEmployee(c, vSit, "up", 18, 44, computeSitDownPose(450, "up", 1));
        },
      },
      {
        label: "L5: 正坐扶手(DN)",
        draw: (c) => {
          officeAtlas.drawLayeredSeatedEmployee(c, vSit, "down", 18, 44, computeSitDownPose(450, "down", 1));
        },
      },
    ];
    layerItems.forEach((it, i) => {
      const lx = 26 + i * 127;
      const ly = 442;
      drawPixelRulerBox(ctx, lx, ly, 36, 48, zLayer, 18, 44, false, it.label);
      blitPixelScaled(ctx, lx, ly, 36, 48, zLayer, it.draw);
      drawAnchorCrosshair(ctx, lx, ly, 36, zLayer, 18, 44, this.showRuler);
    });

    // 椅子动画 4 帧（chair_anim_0..3，32×36，锚点 16,34）
    const chairAnimLabels = ["chair_0 中位", "chair_1 拉推", "chair_2 左倾", "chair_3 右倾"];
    for (let i = 0; i < 4; i++) {
      const cx = 42 + i * 154;
      const cy = 626;
      drawPixelRulerBox(ctx, cx, cy, CHAIR_FRAME_W, CHAIR_FRAME_H, 3, CHAIR_ANCHOR_X, CHAIR_ANCHOR_Y, this.showRuler, chairAnimLabels[i]);
      blitPixelScaled(ctx, cx, cy, CHAIR_FRAME_W, CHAIR_FRAME_H, 3, (c) => {
        officeAtlas.drawContactShadow(c, CHAIR_ANCHOR_X, CHAIR_ANCHOR_Y, { radiusX: 10, radiusY: 3.5, offsetX: 1.5, offsetY: 1.5 });
        officeAtlas.drawChairLayer(c, `chair_anim_${i}`, CHAIR_ANCHOR_X, CHAIR_ANCHOR_Y);
      });
      drawAnchorCrosshair(ctx, cx, cy, CHAIR_FRAME_W, 3, CHAIR_ANCHOR_X, CHAIR_ANCHOR_Y, this.showRuler);
    }

    // 4. 右下：21 员工换色复用同屏矩阵（共享单套素体）
    this.drawPanelFrame(ctx, 686, 394, 662, 374, "④ 21 员工离屏色板替换 + 小配饰叠层（全部复用同一套 walk-sit 真帧，零重画）");
    const fId = walkSitFrameId("down", this.walkFrameIndex, moving);
    for (let i = 0; i < 21; i++) {
      const col = i % 7;
      const row = Math.floor(i / 7);
      const gx = 706 + col * 90;
      const gy = 432 + row * 110;
      const variant = ALL_21_VARIANTS[i];
      blitPixelScaled(ctx, gx + 10, gy, WALK_FRAME_W, WALK_FRAME_H, 2, (c) => {
        officeAtlas.drawContactShadow(c, WALK_ANCHOR_X, WALK_ANCHOR_Y, { radiusX: 8.5, radiusY: 3, offsetX: 1, offsetY: 1, alpha: 0.24 });
        officeAtlas.drawWalkSitCharacter(c, variant, fId, "down", "stand", WALK_ANCHOR_X, WALK_ANCHOR_Y);
      });
      ctx.fillStyle = "#4a2e17";
      ctx.font = '700 10px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillText(`muse${i + 1}`, gx + 42, gy + 95);
    }
  }

  private renderWalkDeepDive(ctx: CanvasRenderingContext2D): void {
    this.drawPanelFrame(ctx, 12, 12, 1336, 440, `Q 版四向 4 帧标准精灵网格检查器（32×48 px，锚点 (16, 46)，2px 阴影留白，${WALK_FRAME_INTERVAL_MS}ms / 8px 步幅，交汇帧 bobY=-1px / 阴影 0.90×）`);
    const v = ALL_21_VARIANTS[this.walkVariantIdx];
    const dirs: WalkFacing[] = ["down", "up", "left", "right"];
    const z = 2.0;

    // 左侧 4×4 + idle 网格（20 帧）
    dirs.forEach((d, r) => {
      for (let cIdx = 0; cIdx < 5; cIdx++) {
        const fid = cIdx < 4 ? `walk_${d}_${cIdx}` : `idle_${d}`;
        const ox = 46 + cIdx * 88;
        const oy = 56 + r * 98;
        drawPixelRulerBox(ctx, ox, oy, WALK_FRAME_W, WALK_FRAME_H, z, WALK_ANCHOR_X, WALK_ANCHOR_Y, false, cIdx < 4 ? `${d[0].toUpperCase()}${cIdx}` : `${d[0].toUpperCase()}:idle`);
        blitPixelScaled(ctx, ox, oy, WALK_FRAME_W, WALK_FRAME_H, z, (c) => {
          officeAtlas.drawWalkSitCharacter(c, v, fid, d, "stand", WALK_ANCHOR_X, WALK_ANCHOR_Y);
        });
        drawAnchorCrosshair(ctx, ox, oy, WALK_FRAME_W, z, WALK_ANCHOR_X, WALK_ANCHOR_Y, this.showRuler);
      }
    });

    // 右侧：6× 高倍像素标尺放大检查 + 64px 防滑步轨道
    const bigX = 540;
    const bigY = 66;
    const bigZ = 6;
    const moving = this.walkSpeed > 0;
    const motion = moving
      ? computeWalkBodyMotion(this.walkStridePhase)
      : { bobY: 0, swayX: 0, scaleX: 1, scaleY: 1, shadowScale: 1, shadowAlpha: 0.28 };
    drawPixelRulerBox(ctx, bigX, bigY, WALK_FRAME_W, WALK_FRAME_H, bigZ, WALK_ANCHOR_X, WALK_ANCHOR_Y, this.showRuler, `6× 标尺 · ${this.walkFacing} f=${this.walkFrameIndex}`);
    blitPixelScaled(ctx, bigX, bigY, WALK_FRAME_W, WALK_FRAME_H, bigZ, (c) => {
      officeAtlas.drawContactShadow(c, WALK_ANCHOR_X, WALK_ANCHOR_Y, {
        radiusX: 9.5,
        radiusY: 3.5,
        offsetX: 1.5,
        offsetY: 1,
        scale: motion.shadowScale,
        alpha: motion.shadowAlpha,
      });
      officeAtlas.drawWalkSitCharacter(
        c,
        v,
        walkSitFrameId(this.walkFacing, this.walkFrameIndex, moving),
        this.walkFacing,
        "stand",
        WALK_ANCHOR_X + motion.swayX,
        WALK_ANCHOR_Y + motion.bobY,
        { scaleX: motion.scaleX, scaleY: motion.scaleY },
      );
    });
    drawAnchorCrosshair(ctx, bigX, bigY, WALK_FRAME_W, bigZ, WALK_ANCHOR_X, WALK_ANCHOR_Y, this.showRuler);

    // 64px 标尺跑道可视化（每 8px 标一条地面木板缝）
    const trackX = 770;
    const trackY = 82;
    const trackW = 550;
    const trackH = 260;
    ctx.fillStyle = "#e8cfa8";
    ctx.strokeStyle = "#7a4e2d";
    ctx.lineWidth = 2;
    ctx.fillRect(trackX, trackY, trackW, trackH);
    ctx.strokeRect(trackX, trackY, trackW, trackH);

    // 地面线 + 0..64px 刻度（每 8px = 1 切帧）
    const floorY = trackY + 210;
    const pxScale = 7.5; // 64px -> 480px
    const startPxX = trackX + 35;
    ctx.strokeStyle = "#7a4e2d";
    ctx.beginPath();
    ctx.moveTo(startPxX, floorY);
    ctx.lineTo(startPxX + 64 * pxScale, floorY);
    ctx.stroke();

    ctx.font = '700 10px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = "center";
    for (let d = 0; d <= 64; d += 8) {
      const gx = startPxX + d * pxScale;
      ctx.strokeStyle = d % 32 === 0 ? "#c86d51" : "rgba(122,78,45,0.45)";
      ctx.beginPath();
      ctx.moveTo(gx, trackY + 24);
      ctx.lineTo(gx, floorY + 8);
      ctx.stroke();
      ctx.fillStyle = "#3c2314";
      ctx.fillText(`${d}px`, gx, floorY + 14);
      ctx.fillStyle = "#6e4f37";
      ctx.fillText(`f${(d / 8) % 4}`, gx, floorY + 28);
    }

    // 在跑道上实时移动角色
    const curD = this.walkDist % 64;
    const spriteX = Math.round(startPxX + curD * pxScale - WALK_ANCHOR_X * 3);
    const spriteY = Math.round(floorY - WALK_ANCHOR_Y * 3);
    blitPixelScaled(ctx, spriteX, spriteY, WALK_FRAME_W, WALK_FRAME_H, 3, (c) => {
      officeAtlas.drawContactShadow(c, WALK_ANCHOR_X, WALK_ANCHOR_Y, {
        radiusX: 9.5,
        radiusY: 3.5,
        offsetX: 1.5,
        offsetY: 1,
        scale: motion.shadowScale,
        alpha: motion.shadowAlpha,
      });
      officeAtlas.drawWalkSitCharacter(
        c,
        v,
        walkSitFrameId(this.walkFacing, this.walkFrameIndex, moving),
        this.walkFacing,
        "stand",
        WALK_ANCHOR_X + motion.swayX,
        WALK_ANCHOR_Y + motion.bobY,
        { scaleX: motion.scaleX, scaleY: motion.scaleY },
      );
    });

    // 下半部：确定性 64px 9 帧录帧定格条（0, 8, 16, 24, 32, 40, 48, 56, 64px + STOP）
    this.drawPanelFrame(ctx, 12, 464, 1336, 304, "确定性防滑步录帧验证条：连续移动 64px（8次切帧 = 2个完整4帧循环）+ 静止急停锁帧 0");
    this.drawWalkContactStripOn(ctx, 26, 514, this.walkFacing, v);
  }

  private drawWalkContactStripOn(
    ctx: CanvasRenderingContext2D,
    ox: number,
    oy: number,
    facing: WalkFacing,
    variant: EmployeeVariant,
  ): void {
    const steps = [0, 8, 16, 24, 32, 40, 48, 56, 64, -1];
    const z = 3;
    steps.forEach((d, idx) => {
      const sx = ox + idx * 130;
      const isStop = d < 0;
      const frameIdx = isStop ? 0 : Math.floor((d / STRIDE_HALF_PX) % 4);
      const label = isStop ? "STOP f=0" : `${d}px · f${frameIdx}`;
      drawPixelRulerBox(ctx, sx, oy, WALK_FRAME_W, WALK_FRAME_H, z, WALK_ANCHOR_X, WALK_ANCHOR_Y, false, label);
      blitPixelScaled(ctx, sx, oy, WALK_FRAME_W, WALK_FRAME_H, z, (c) => {
        officeAtlas.drawContactShadow(c, WALK_ANCHOR_X, WALK_ANCHOR_Y, { radiusX: 9, radiusY: 3.3, offsetX: 1, offsetY: 1 });
        officeAtlas.drawWalkSitCharacter(
          c,
          variant,
          walkSitFrameId(facing, frameIdx, !isStop),
          facing,
          "stand",
          WALK_ANCHOR_X,
          WALK_ANCHOR_Y,
        );
      });
      drawAnchorCrosshair(ctx, sx, oy, WALK_FRAME_W, z, WALK_ANCHOR_X, WALK_ANCHOR_Y, this.showRuler);
    });
  }

  private renderSitDeepDive(ctx: CanvasRenderingContext2D): void {
    this.drawPanelFrame(ctx, 12, 12, 1336, 360, "坐下 3 阶段锚点标尺检验：stand(16,46) → squat(16,44) → seated(16,40) + 实时正/背坐对照");
    const v = ALL_21_VARIANTS[this.sitVariantIdx];

    // 左侧：3 个独立坐姿帧（4× + 标尺 + 各自精确锚点）
    const sitRaw: Array<{ id: string; ay: number; label: string }> = [
      { id: "sit_down_stand", ay: SIT_ANCHORS.stand.ay, label: "stand (16,46)" },
      { id: "sit_down_squat", ay: SIT_ANCHORS.squat.ay, label: "squat (16,44)" },
      { id: "sit_down_seated", ay: SIT_ANCHORS.seated.ay, label: "seated (16,40)" },
      { id: "sit_up_seated", ay: SIT_ANCHORS.seated.ay, label: "up_seated (16,40)" },
    ];
    sitRaw.forEach((s, i) => {
      const sx = 46 + i * 164;
      const sy = 64;
      const z = 4;
      drawPixelRulerBox(ctx, sx, sy, WALK_FRAME_W, WALK_FRAME_H, z, 16, s.ay, this.showRuler, s.label);
      blitPixelScaled(ctx, sx, sy, WALK_FRAME_W, WALK_FRAME_H, z, (c) => {
        officeAtlas.drawWalkSitCharacter(
          c,
          v,
          s.id,
          s.id.includes("_up_") ? "up" : "down",
          s.id.includes("squat") ? "squat" : s.id.includes("seated") ? "seated" : "stand",
          16,
          s.ay,
        );
      });
      drawAnchorCrosshair(ctx, sx, sy, WALK_FRAME_W, z, 16, s.ay, this.showRuler);
    });

    // 右侧：实时动态坐下（正面 + 背面，5× 放大！）
    const pDown = this.getCurrentSitPose("down");
    const pUp = this.getCurrentSitPose("up");
    const livePairs: Array<{ x: number; facing: "down" | "up"; pose: SitPoseState; lbl: string }> = [
      { x: 752, facing: "down", pose: pDown, lbl: `LIVE FRONT · ${pDown.phase}` },
      { x: 1036, facing: "up", pose: pUp, lbl: `LIVE BACK · ${pUp.phase}` },
    ];
    for (const lp of livePairs) {
      drawPixelRulerBox(ctx, lp.x, 58, 44, 58, 5, 22, 48, this.showRuler, lp.lbl);
      blitPixelScaled(ctx, lp.x, 58, 44, 58, 5, (c) => {
        officeAtlas.drawLayeredSeatedEmployee(c, v, lp.facing, 22, 48, lp.pose, { showShadow: true });
      });
      drawAnchorCrosshair(ctx, lp.x, 58, 44, 5, 22, 48, this.showRuler);
    }

    // 下半部：确定性 8 关键帧录帧验证条（正面 + 背面双行！）
    this.drawPanelFrame(ctx, 12, 384, 1336, 384, "确定性坐下/微晃/起身录帧验证条：0ms → 100ms(拉椅+6) → 275ms(半蹲+2°) → 400ms(回弹-1) → 450ms(坐稳) → 微晃±1px → 起身110ms");
    this.drawSitContactStripOn(ctx, 26, 424, v);
  }

  private drawSitContactStripOn(ctx: CanvasRenderingContext2D, ox: number, oy: number, variant: EmployeeVariant): void {
    const keyframes: Array<{ label: string; getPose: (f: "down" | "up") => SitPoseState }> = [
      { label: "0ms start", getPose: (f) => computeSitDownPose(0, f, 1) },
      { label: "100ms pull+6", getPose: (f) => computeSitDownPose(120, f, 1) },
      { label: "275ms squat+2°", getPose: (f) => computeSitDownPose(275, f, 1) },
      { label: "370ms bounce", getPose: (f) => computeSitDownPose(370, f, 1) },
      { label: "415ms dy=-1", getPose: (f) => computeSitDownPose(415, f, 1) },
      { label: "450ms settled", getPose: (f) => computeSitDownPose(450, f, 1) },
      { label: "sway +1px", getPose: (f) => computeIdleChairSway(220, f) },
      { label: "stand_up 110ms", getPose: (f) => computeStandUpPose(110, f, 1) },
    ];
    const z = 2.6;
    (["down", "up"] as const).forEach((facing, rowIdx) => {
      keyframes.forEach((kf, i) => {
        const kx = ox + i * 164;
        const ky = oy + rowIdx * 170;
        const pose = kf.getPose(facing);
        drawPixelRulerBox(ctx, kx, ky, 44, 56, z, 22, 46, false, `${facing === "down" ? "正" : "背"} ${kf.label}`);
        blitPixelScaled(ctx, kx, ky, 44, 56, z, (c) => {
          officeAtlas.drawLayeredSeatedEmployee(c, variant, facing, 22, 46, pose, { showShadow: true });
        });
        drawAnchorCrosshair(ctx, kx, ky, 44, z, 22, 46, this.showRuler);
      });
    });
  }

  private renderPaletteGallery(ctx: CanvasRenderingContext2D): void {
    this.drawPanelFrame(ctx, 12, 12, 1336, 756, "21 位员工外观差异化换色复用画廊（6 衣色 × 4 发色 × 6 裤色 + 7 种像素配饰，全员共享 1 套真帧精灵）");
    const moving = this.walkSpeed > 0;
    const fId = walkSitFrameId(this.walkFacing, this.walkFrameIndex, moving);
    for (let i = 0; i < 21; i++) {
      const col = i % 7;
      const row = Math.floor(i / 7);
      const cx = 36 + col * 186;
      const cy = 58 + row * 234;
      const v = ALL_21_VARIANTS[i];

      ctx.fillStyle = "#f4ebda";
      ctx.strokeStyle = "#c9b08e";
      ctx.lineWidth = 1;
      ctx.fillRect(cx, cy, 174, 218);
      ctx.strokeRect(cx, cy, 174, 218);

      // 左侧行走 + 右侧坐姿并排展示同一员工换色一致性！
      blitPixelScaled(ctx, cx + 8, cy + 16, WALK_FRAME_W, WALK_FRAME_H, 2.5, (c) => {
        officeAtlas.drawContactShadow(c, WALK_ANCHOR_X, WALK_ANCHOR_Y, { radiusX: 9, radiusY: 3.2, offsetX: 1, offsetY: 1 });
        officeAtlas.drawWalkSitCharacter(c, v, fId, this.walkFacing, "stand", WALK_ANCHOR_X, WALK_ANCHOR_Y);
      });
      blitPixelScaled(ctx, cx + 82, cy + 16, 36, 50, 2.5, (c) => {
        const f: "down" | "up" = i % 2 === 0 ? "down" : "up";
        officeAtlas.drawLayeredSeatedEmployee(c, v, f, 18, 46, computeSitDownPose(450, f, 1));
      });

      ctx.fillStyle = "#3c2314";
      ctx.font = '700 11px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = "left";
      ctx.fillText(`#${i + 1} muse${i + 1}`, cx + 8, cy + 150);
      ctx.fillStyle = "#6e4f37";
      ctx.font = '500 10px system-ui, sans-serif';
      ctx.fillText(`衣: ${v.shirt.label} · 发: ${v.hair.label}`, cx + 8, cy + 168);
      ctx.fillText(`裤: ${v.pants.label} · 饰: ${v.accessory}`, cx + 8, cy + 186);
    }
  }

  captureContactSheet(kind: "walk" | "sit"): string {
    const c = document.createElement("canvas");
    c.width = 1360;
    c.height = kind === "walk" ? 260 : 400;
    const g = c.getContext("2d")!;
    g.imageSmoothingEnabled = false;
    g.fillStyle = "#f8f2e6";
    g.fillRect(0, 0, c.width, c.height);
    if (kind === "walk") {
      this.drawWalkContactStripOn(g, 24, 34, this.walkFacing, ALL_21_VARIANTS[this.walkVariantIdx]);
    } else {
      this.drawSitContactStripOn(g, 24, 24, ALL_21_VARIANTS[this.sitVariantIdx]);
    }
    return c.toDataURL("image/png");
  }

  private updateTelemetry(): void {
    const p = this.getCurrentSitPose("down");
    const chips = [
      `<b>Walk</b>: ${WALK_FRAME_W}×${WALK_FRAME_H} anchor(${WALK_ANCHOR_X},${WALK_ANCHOR_Y}) ${WALK_FRAME_INTERVAL_MS}ms`,
      `<b>Formula</b>: speed=${this.walkSpeed}px/s / stride=${STRIDE_HALF_PX}px (cycle=${STRIDE_CYCLE_PX}px) -> 64px=8切帧`,
      `<b>LiveWalk</b>: dist=${this.walkDist.toFixed(1)}px phase=${this.walkStridePhase.toFixed(2)} frame=${this.walkFrameIndex} (stepsIn64=${this.walkTransitionsIn64})`,
      `<b>Sit</b>: mode=${this.sitMode} t=${Math.round(this.sitElapsedMs)}ms phase=${p.phase} chairDy=${p.chairDy.toFixed(1)}px tilt=${p.chairTiltDeg.toFixed(1)}° scaleY=${p.charScaleY.toFixed(2)}`,
      `<b>Atlas</b>: walkChibi=${officeAtlas.hasWalkChibi ? "READY" : "LOADING"} walkSit=${officeAtlas.hasWalkSit ? "READY" : "LOADING"} variants=21`,
    ];
    this.telemetryEl.innerHTML = chips.map((c) => `<span class="oa-chip">${c}</span>`).join("");
  }

  private exposeApi(): void {
    window.__officePreview = {
      isAtlasReady: () => officeAtlas.isReady && officeAtlas.hasWalkSit && officeAtlas.hasWalkChibi,
      setTab: (tab) => this.setTab(tab),
      setRuler: (on) => {
        this.showRuler = on;
        this.syncToolbarUi();
        this.renderCurrentTab();
      },
      setPaused: (paused) => {
        this.paused = paused;
        this.syncToolbarUi();
      },
      setWalkState: ({ dist, speed, facing }) => {
        if (facing) this.walkFacing = facing;
        this.setWalkDistance(dist ?? this.walkDist, speed ?? this.walkSpeed);
        this.syncToolbarUi();
        this.renderCurrentTab();
      },
      setSitState: ({ mode, elapsedMs }) => {
        if (mode) this.sitMode = mode;
        if (elapsedMs !== undefined) {
          this.sitElapsedMs = elapsedMs;
          this.sitAutoLoop = false;
        }
        this.syncToolbarUi();
        this.renderCurrentTab();
      },
      renderNow: () => this.renderCurrentTab(),
      getTelemetry: () => {
        const poseDown = this.getCurrentSitPose("down");
        const poseUp = this.getCurrentSitPose("up");
        return {
          tab: this.tab,
          atlasReady: officeAtlas.isReady && officeAtlas.hasWalkSit && officeAtlas.hasWalkChibi,
          walk: {
            facing: this.walkFacing,
            speed: this.walkSpeed,
            dist: this.walkDist,
            stridePhase: this.walkStridePhase,
            frameIndex: this.walkFrameIndex,
            strideHalfPx: STRIDE_HALF_PX,
            cyclePx: STRIDE_CYCLE_PX,
          },
          sit: { mode: this.sitMode, elapsedMs: this.sitElapsedMs, down: poseDown, up: poseUp },
          variantsCount: ALL_21_VARIANTS.length,
          uniqueShirtHairCombos: new Set(ALL_21_VARIANTS.map((v) => `${v.shirtIdx}:${v.hairIdx}`)).size,
        };
      },
      captureContactSheet: (kind) => this.captureContactSheet(kind),
    };
  }
}

const rootEl = document.getElementById("office-actions-harness");
if (rootEl) {
  new OfficeActionsHarness(rootEl);
}
