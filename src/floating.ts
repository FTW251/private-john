import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { escapeHtml, setLanguage, t, tBackend, tHtml } from "./i18n";
import type { AccountRecord, ManagerSnapshot, NoteRecord, ProviderId, ProviderInfo, ThemeMode } from "./types";

/* ============================================================
   Public Types & Extensible Panel Registry API
   ============================================================ */

export type FloatingSnapZone =
  | "left"
  | "right"
  | "top"
  | "bottom"
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right";

export interface FloatingRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FloatingWindowState extends FloatingRect {
  id: string;
  panelId: string;
  zIndex: number;
  minimized: boolean;
  maximized: boolean;
  restoreRect: FloatingRect | null;
}

export interface FloatingPanelContext {
  snapshot: ManagerSnapshot;
  instanceId: string;
  standalone: boolean;
  switchAccount: (providerId: ProviderId, uuid: string) => Promise<void>;
  showNotice: (message: string) => void;
  refreshPanel: () => void;
}

export interface FloatingPanelDefinition {
  id: string;
  title: string;
  subtitle?: string;
  icon?: string;
  defaultWidth?: number;
  defaultHeight?: number;
  minWidth?: number;
  minHeight?: number;
  /**
   * True only for panels whitelisted by the Rust backend `open_floating_panel`
   * command ("status" and "notes"). Custom panels added later stay in-app
   * unless also whitelisted on the backend.
   */
  detachable?: boolean;
  render: (ctx: FloatingPanelContext) => string;
  bindEvents?: (bodyEl: HTMLElement, ctx: FloatingPanelContext) => void;
}

export interface FloatingWorkbenchHost {
  getSnapshot: () => ManagerSnapshot | null;
  switchAccount: (providerId: ProviderId, uuid: string) => Promise<void>;
  syncDesktopOverlay: () => void;
  showNotice: (message: string) => void;
  onInteractionEnd?: () => void;
}

/* ============================================================
   Constants & Icons
   ============================================================ */

const STORAGE_KEY = "maam_floating_workbench_v1";
const THEME_STORAGE_KEY = "maam_theme_mode";
const LANGUAGE_STORAGE_KEY = "maam_language";
const DETACH_WHITELIST = new Set<string>(["status", "notes"]);

const DEFAULT_WIN_W = 420;
const DEFAULT_WIN_H = 540;
const DEFAULT_MIN_W = 300;
const DEFAULT_MIN_H = 240;
const WORK_PADDING = 10;
const SNAP_EDGE_THRESHOLD = 28;
const SNAP_CORNER_THRESHOLD = 76;

const ICON_FLOATING = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="12" height="10" rx="2.5"/><path d="M9 14v3.5A2.5 2.5 0 0 0 11.5 20H18.5A2.5 2.5 0 0 0 21 17.5v-7A2.5 2.5 0 0 0 18.5 8H15"/></svg>`;
const ICON_STATUS = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="8" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="15" width="7" height="6" rx="2"/></svg>`;
const ICON_NOTES = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4.5A2.5 2.5 0 0 1 7.5 2H19v20H7.5A2.5 2.5 0 0 1 5 19.5v-15Z"/><path d="M5 17.5A2.5 2.5 0 0 1 7.5 15H19"/><line x1="9" y1="7" x2="15" y2="7"/><line x1="9" y1="11" x2="14" y2="11"/></svg>`;
const ICON_DETACH = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>`;
const ICON_MINIMIZE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="6" y1="15" x2="18" y2="15"/></svg>`;
const ICON_MAXIMIZE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>`;
const ICON_RESTORE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="7" width="12" height="12" rx="2"/><path d="M5 15V7a2 2 0 0 1 2-2h8"/></svg>`;
const ICON_CLOSE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>`;
const ICON_TILE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/></svg>`;
const ICON_CASCADE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="11" height="10" rx="2"/><path d="M8 13v4a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-5"/></svg>`;

const PROVIDER_LOGOS: Readonly<Record<string, { src: string; fullBleed: boolean; monoDark?: boolean }>> = {
  muse: { src: "/logos/muse.png", fullBleed: true },
  hark: { src: "/logos/hark.svg", fullBleed: false, monoDark: true },
  cue: { src: "/logos/cue.png", fullBleed: true },
  xiaodou: { src: "/logos/xiaodou.png", fullBleed: true },
  dot: { src: "/logos/dot.png", fullBleed: false },
  gemini: { src: "/logos/gemini.svg", fullBleed: true },
};

/* ============================================================
   Module-Level Persistent State (Survives main.ts full render())
   ============================================================ */

const panelRegistry = new Map<string, FloatingPanelDefinition>();
let windowsState: FloatingWindowState[] = loadPersistedWindows();
let topZIndex = windowsState.reduce((max, w) => Math.max(max, w.zIndex), 10);
let focusedWindowId: string | null = computeHighestVisibleWindowId();
let menuOpen = false;
let menuAnchorRect: { left: number; right: number; bottom: number } | null = null;
let workbenchHost: FloatingWorkbenchHost | null = null;
let globalListenersBound = false;
let activeInteraction = false;
let resizeSaveTimer: number | null = null;
let pulsingWindowId: string | null = null;
let pulseClearTimer: number | null = null;
const detachingWindowIds = new Set<string>();
const animatingWindowIds = new Set<string>();
const panelBodyScrollTops = new Map<string, number>();

type StatusFilter = "all" | "online" | "alert";
const statusFilterByInstance = new Map<string, StatusFilter>();
const notesQueryByInstance = new Map<string, string>();
const expandedNotesByInstance = new Map<string, Set<string>>();

/* ============================================================
   Panel Registry API
   ============================================================ */

export function registerFloatingPanel(def: FloatingPanelDefinition): void {
  const id = def.id.trim();
  if (!id) return;
  panelRegistry.set(id, {
    ...def,
    id,
    detachable: Boolean(def.detachable && DETACH_WHITELIST.has(id)),
  });
}

export function unregisterFloatingPanel(panelId: string): boolean {
  return panelRegistry.delete(panelId);
}

export function getFloatingPanel(panelId: string): FloatingPanelDefinition | undefined {
  return panelRegistry.get(panelId);
}

export function listFloatingPanels(): FloatingPanelDefinition[] {
  return Array.from(panelRegistry.values());
}

export function configureFloatingHost(host: FloatingWorkbenchHost): void {
  workbenchHost = host;
}

/* ============================================================
   Persistence & Work-Area Geometry Helpers
   ============================================================ */

interface PersistedFloatingPayload {
  version: 1;
  windows: FloatingWindowState[];
}

function loadPersistedWindows(): FloatingWindowState[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<PersistedFloatingPayload> | null;
    if (!parsed || !Array.isArray(parsed.windows)) return [];
    const seenPanels = new Set<string>();
    const out: FloatingWindowState[] = [];
    for (const item of parsed.windows) {
      if (!item || typeof item !== "object") continue;
      const panelId = typeof item.panelId === "string" ? item.panelId.trim() : "";
      const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : `fl-${panelId}`;
      if (!panelId || seenPanels.has(panelId)) continue;
      seenPanels.add(panelId);
      const x = Number.isFinite(Number(item.x)) ? Math.round(Number(item.x)) : 80;
      const y = Number.isFinite(Number(item.y)) ? Math.round(Number(item.y)) : 84;
      const width = Number.isFinite(Number(item.width)) ? Math.round(Number(item.width)) : DEFAULT_WIN_W;
      const height = Number.isFinite(Number(item.height)) ? Math.round(Number(item.height)) : DEFAULT_WIN_H;
      const zIndex = Number.isFinite(Number(item.zIndex)) ? Math.max(1, Math.round(Number(item.zIndex))) : 10 + out.length;
      const restore =
        item.restoreRect &&
        typeof item.restoreRect === "object" &&
        Number.isFinite(Number(item.restoreRect.x)) &&
        Number.isFinite(Number(item.restoreRect.y)) &&
        Number.isFinite(Number(item.restoreRect.width)) &&
        Number.isFinite(Number(item.restoreRect.height))
          ? {
              x: Math.round(Number(item.restoreRect.x)),
              y: Math.round(Number(item.restoreRect.y)),
              width: Math.round(Number(item.restoreRect.width)),
              height: Math.round(Number(item.restoreRect.height)),
            }
          : null;
      out.push({
        id,
        panelId,
        x,
        y,
        width: Math.max(DEFAULT_MIN_W, width),
        height: Math.max(DEFAULT_MIN_H, height),
        zIndex,
        minimized: Boolean(item.minimized),
        maximized: Boolean(item.maximized),
        restoreRect: restore,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function savePersistedWindows(): void {
  try {
    const payload: PersistedFloatingPayload = {
      version: 1,
      windows: windowsState,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors
  }
}

function scheduleSavePersistedWindows(): void {
  if (resizeSaveTimer !== null) {
    window.clearTimeout(resizeSaveTimer);
  }
  resizeSaveTimer = window.setTimeout(() => {
    resizeSaveTimer = null;
    savePersistedWindows();
  }, 240);
}

interface WorkArea {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

function getWorkArea(): WorkArea {
  const vw = Math.max(360, window.innerWidth || 1200);
  const vh = Math.max(320, window.innerHeight || 800);
  const topbar = document.querySelector<HTMLElement>(".glass-topbar");
  const topbarBottom = topbar ? Math.ceil(topbar.getBoundingClientRect().bottom) : 64;
  const top = Math.max(58, Math.min(topbarBottom + 8, vh - 220));
  const left = WORK_PADDING;
  const right = Math.max(left + 300, vw - WORK_PADDING);
  const bottom = Math.max(top + 220, vh - WORK_PADDING);
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  };
}

function getPanelMinSize(panelId: string): { minW: number; minH: number } {
  const def = panelRegistry.get(panelId);
  return {
    minW: def?.minWidth ?? DEFAULT_MIN_W,
    minH: def?.minHeight ?? DEFAULT_MIN_H,
  };
}

function clampRectToWorkArea(rect: FloatingRect, work: WorkArea, minW: number, minH: number): FloatingRect {
  const effMinW = Math.min(minW, work.width);
  const effMinH = Math.min(minH, work.height);
  const width = Math.max(effMinW, Math.min(Math.round(rect.width), work.width));
  const height = Math.max(effMinH, Math.min(Math.round(rect.height), work.height));
  const maxX = Math.max(work.left, work.right - width);
  const maxY = Math.max(work.top, work.bottom - height);
  const x = Math.max(work.left, Math.min(Math.round(rect.x), maxX));
  const y = Math.max(work.top, Math.min(Math.round(rect.y), maxY));
  return { x, y, width, height };
}

function clampAllWindowsToViewport(updateDom = true): void {
  const work = getWorkArea();
  let changed = false;
  for (const win of windowsState) {
    const { minW, minH } = getPanelMinSize(win.panelId);
    const next = win.maximized
      ? { x: work.left, y: work.top, width: work.width, height: work.height }
      : clampRectToWorkArea(win, work, minW, minH);
    if (
      next.x !== win.x ||
      next.y !== win.y ||
      next.width !== win.width ||
      next.height !== win.height
    ) {
      win.x = next.x;
      win.y = next.y;
      win.width = next.width;
      win.height = next.height;
      changed = true;
      if (updateDom && !win.minimized) {
        applyWindowRectToDom(win);
      }
    }
  }
  if (changed) {
    scheduleSavePersistedWindows();
  }
}

function applyWindowRectToDom(win: FloatingWindowState): void {
  const el = document.querySelector<HTMLElement>(
    `#floating-workbench-layer .fl-window[data-fl-win-id="${CSS.escape(win.id)}"]`
  );
  if (!el) return;
  el.style.transform = `translate3d(${win.x}px, ${win.y}px, 0)`;
  el.style.width = `${win.width}px`;
  el.style.height = `${win.height}px`;
}

function computeSnapZone(clientX: number, clientY: number, work: WorkArea): FloatingSnapZone | null {
  const nearLeft = clientX <= work.left + SNAP_EDGE_THRESHOLD;
  const nearRight = clientX >= work.right - SNAP_EDGE_THRESHOLD;
  const nearTop = clientY <= work.top + SNAP_EDGE_THRESHOLD;
  const nearBottom = clientY >= work.bottom - SNAP_EDGE_THRESHOLD;
  if (!nearLeft && !nearRight && !nearTop && !nearBottom) {
    return null;
  }
  const inTopCorner = clientY <= work.top + SNAP_CORNER_THRESHOLD;
  const inBottomCorner = clientY >= work.bottom - SNAP_CORNER_THRESHOLD;
  const inLeftCorner = clientX <= work.left + SNAP_CORNER_THRESHOLD;
  const inRightCorner = clientX >= work.right - SNAP_CORNER_THRESHOLD;

  if ((nearLeft && inTopCorner) || (nearTop && inLeftCorner)) return "top-left";
  if ((nearRight && inTopCorner) || (nearTop && inRightCorner)) return "top-right";
  if ((nearLeft && inBottomCorner) || (nearBottom && inLeftCorner)) return "bottom-left";
  if ((nearRight && inBottomCorner) || (nearBottom && inRightCorner)) return "bottom-right";
  if (nearLeft) return "left";
  if (nearRight) return "right";
  if (nearTop) return "top";
  if (nearBottom) return "bottom";
  return null;
}

function computeSnapRect(zone: FloatingSnapZone, work: WorkArea): FloatingRect {
  const gap = 8;
  const halfW = Math.max(240, Math.floor((work.width - gap) / 2));
  const halfH = Math.max(200, Math.floor((work.height - gap) / 2));
  const rightX = work.left + work.width - halfW;
  const bottomY = work.top + work.height - halfH;
  switch (zone) {
    case "left":
      return { x: work.left, y: work.top, width: halfW, height: work.height };
    case "right":
      return { x: rightX, y: work.top, width: halfW, height: work.height };
    case "top":
      return { x: work.left, y: work.top, width: work.width, height: halfH };
    case "bottom":
      return { x: work.left, y: bottomY, width: work.width, height: halfH };
    case "top-left":
      return { x: work.left, y: work.top, width: halfW, height: halfH };
    case "top-right":
      return { x: rightX, y: work.top, width: halfW, height: halfH };
    case "bottom-left":
      return { x: work.left, y: bottomY, width: halfW, height: halfH };
    case "bottom-right":
      return { x: rightX, y: bottomY, width: halfW, height: halfH };
  }
}

function snapZoneLabel(zone: FloatingSnapZone): string {
  switch (zone) {
    case "left":
      return t("吸附到左半屏");
    case "right":
      return t("吸附到右半屏");
    case "top":
      return t("吸附到上半屏");
    case "bottom":
      return t("吸附到下半屏");
    case "top-left":
      return t("吸附到左上四分之一");
    case "top-right":
      return t("吸附到右上四分之一");
    case "bottom-left":
      return t("吸附到左下四分之一");
    case "bottom-right":
      return t("吸附到右下四分之一");
  }
}

function isReducedMotionPreferred(): boolean {
  if (document.documentElement.dataset.reduceMotion === "true") return true;
  if (document.documentElement.dataset.perfMode === "true") return true;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function markWindowsAnimating(ids: string[]): void {
  if (isReducedMotionPreferred()) return;
  for (const id of ids) {
    animatingWindowIds.add(id);
  }
  window.setTimeout(() => {
    for (const id of ids) {
      animatingWindowIds.delete(id);
      const el = document.querySelector<HTMLElement>(
        `#floating-workbench-layer .fl-window[data-fl-win-id="${CSS.escape(id)}"]`
      );
      el?.classList.remove("is-animating");
    }
  }, 260);
}

function triggerFocusPulse(winId: string): void {
  if (isReducedMotionPreferred()) return;
  pulsingWindowId = winId;
  if (pulseClearTimer !== null) {
    window.clearTimeout(pulseClearTimer);
  }
  pulseClearTimer = window.setTimeout(() => {
    pulseClearTimer = null;
    pulsingWindowId = null;
    const el = document.querySelector<HTMLElement>(
      `#floating-workbench-layer .fl-window[data-fl-win-id="${CSS.escape(winId)}"]`
    );
    el?.classList.remove("is-pulse");
  }, 400);
}

/* ============================================================
   State Queries & Window Operations
   ============================================================ */

function registeredWindows(): FloatingWindowState[] {
  return windowsState.filter((w) => panelRegistry.has(w.panelId));
}

function computeHighestVisibleWindowId(): string | null {
  let best: FloatingWindowState | null = null;
  for (const w of windowsState) {
    if (w.minimized || !panelRegistry.has(w.panelId)) continue;
    if (!best || w.zIndex >= best.zIndex) {
      best = w;
    }
  }
  return best?.id ?? null;
}

function normalizeZOrderIfNeeded(): void {
  if (topZIndex < 5000) return;
  const sorted = [...windowsState].sort((a, b) => a.zIndex - b.zIndex);
  sorted.forEach((w, idx) => {
    w.zIndex = 10 + idx;
  });
  topZIndex = 10 + sorted.length;
}

export function hasVisibleFloatingWindows(): boolean {
  return windowsState.some((w) => !w.minimized && panelRegistry.has(w.panelId));
}

export function isFloatingMenuOpen(): boolean {
  return menuOpen;
}

export function isFloatingOverlayActive(): boolean {
  return menuOpen || hasVisibleFloatingWindows();
}

export function isFloatingInteracting(): boolean {
  return activeInteraction;
}

export function closeFloatingMenu(): boolean {
  if (!menuOpen) return false;
  menuOpen = false;
  refreshFloatingWorkbenchInPlace();
  workbenchHost?.syncDesktopOverlay();
  return true;
}

function bringWindowToFront(winId: string, updateDomOnly = false): void {
  const win = windowsState.find((w) => w.id === winId);
  if (!win) return;
  normalizeZOrderIfNeeded();
  topZIndex += 1;
  win.zIndex = topZIndex;
  focusedWindowId = win.id;
  if (updateDomOnly) {
    document
      .querySelectorAll<HTMLElement>("#floating-workbench-layer .fl-window")
      .forEach((el) => {
        const isTarget = el.dataset.flWinId === win.id;
        el.classList.toggle("is-focused", isTarget);
        if (isTarget) {
          el.style.zIndex = String(win.zIndex);
        }
      });
    scheduleSavePersistedWindows();
  } else {
    savePersistedWindows();
  }
}

export function openFloatingPanel(panelId: string): void {
  const def = panelRegistry.get(panelId);
  if (!def) return;
  menuOpen = false;

  // Single-instance policy per panelId: focus or restore if already open.
  const existing = windowsState.find((w) => w.panelId === panelId);
  if (existing) {
    const wasMinimized = existing.minimized;
    existing.minimized = false;
    const work = getWorkArea();
    const { minW, minH } = getPanelMinSize(panelId);
    const clamped = existing.maximized
      ? { x: work.left, y: work.top, width: work.width, height: work.height }
      : clampRectToWorkArea(existing, work, minW, minH);
    existing.x = clamped.x;
    existing.y = clamped.y;
    existing.width = clamped.width;
    existing.height = clamped.height;
    bringWindowToFront(existing.id, false);
    if (!wasMinimized) {
      triggerFocusPulse(existing.id);
    } else {
      markWindowsAnimating([existing.id]);
    }
    refreshFloatingWorkbenchInPlace();
    workbenchHost?.syncDesktopOverlay();
    return;
  }

  const work = getWorkArea();
  const cascadeIndex = registeredWindows().filter((w) => !w.minimized).length;
  const cascadeStep = 48;
  const defaultW = Math.min(def.defaultWidth ?? DEFAULT_WIN_W, work.width);
  const defaultH = Math.min(def.defaultHeight ?? DEFAULT_WIN_H, work.height);
  const baseX = work.left + Math.max(16, Math.round((work.width - defaultW) / 2) - 40);
  const baseY = work.top + 18;
  const startX = baseX + cascadeIndex * cascadeStep;
  const startY = baseY + cascadeIndex * cascadeStep;
  const { minW, minH } = getPanelMinSize(panelId);
  const clamped = clampRectToWorkArea(
    { x: startX, y: startY, width: defaultW, height: defaultH },
    work,
    minW,
    minH
  );

  normalizeZOrderIfNeeded();
  topZIndex += 1;
  const next: FloatingWindowState = {
    id: `fl-${panelId}`,
    panelId,
    x: clamped.x,
    y: clamped.y,
    width: clamped.width,
    height: clamped.height,
    zIndex: topZIndex,
    minimized: false,
    maximized: false,
    restoreRect: null,
  };
  windowsState.push(next);
  focusedWindowId = next.id;
  savePersistedWindows();
  refreshFloatingWorkbenchInPlace();
  workbenchHost?.syncDesktopOverlay();
}

export function closeFloatingPanel(windowIdOrPanelId: string): void {
  const before = windowsState.length;
  windowsState = windowsState.filter(
    (w) => w.id !== windowIdOrPanelId && w.panelId !== windowIdOrPanelId
  );
  if (windowsState.length === before) return;
  focusedWindowId = computeHighestVisibleWindowId();
  savePersistedWindows();
  refreshFloatingWorkbenchInPlace();
  workbenchHost?.syncDesktopOverlay();
}

function toggleMinimizeWindow(winId: string, forceMinimized?: boolean): void {
  const win = windowsState.find((w) => w.id === winId);
  if (!win) return;
  const nextMin = forceMinimized ?? !win.minimized;
  win.minimized = nextMin;
  if (!nextMin) {
    const work = getWorkArea();
    const { minW, minH } = getPanelMinSize(win.panelId);
    const clamped = win.maximized
      ? { x: work.left, y: work.top, width: work.width, height: work.height }
      : clampRectToWorkArea(win, work, minW, minH);
    win.x = clamped.x;
    win.y = clamped.y;
    win.width = clamped.width;
    win.height = clamped.height;
    bringWindowToFront(win.id, false);
    markWindowsAnimating([win.id]);
  } else {
    focusedWindowId = computeHighestVisibleWindowId();
    savePersistedWindows();
  }
  refreshFloatingWorkbenchInPlace();
  workbenchHost?.syncDesktopOverlay();
}

function toggleMaximizeWindow(winId: string): void {
  const win = windowsState.find((w) => w.id === winId);
  if (!win) return;
  const work = getWorkArea();
  const { minW, minH } = getPanelMinSize(win.panelId);
  if (win.maximized) {
    const target = win.restoreRect
      ? clampRectToWorkArea(win.restoreRect, work, minW, minH)
      : clampRectToWorkArea(
          {
            x: work.left + 48,
            y: work.top + 28,
            width: panelRegistry.get(win.panelId)?.defaultWidth ?? DEFAULT_WIN_W,
            height: panelRegistry.get(win.panelId)?.defaultHeight ?? DEFAULT_WIN_H,
          },
          work,
          minW,
          minH
        );
    win.x = target.x;
    win.y = target.y;
    win.width = target.width;
    win.height = target.height;
    win.maximized = false;
    win.restoreRect = null;
  } else {
    win.restoreRect = { x: win.x, y: win.y, width: win.width, height: win.height };
    win.x = work.left;
    win.y = work.top;
    win.width = work.width;
    win.height = work.height;
    win.maximized = true;
  }
  bringWindowToFront(win.id, false);
  markWindowsAnimating([win.id]);
  refreshFloatingWorkbenchInPlace();
}

export function tileFloatingWindows(): void {
  menuOpen = false;
  let targets = registeredWindows().filter((w) => !w.minimized);
  if (targets.length === 0) {
    // If all existing windows are minimized, restore them first; if none exist, open registered panels.
    const allExisting = registeredWindows();
    if (allExisting.length > 0) {
      for (const w of allExisting) w.minimized = false;
      targets = allExisting;
    } else {
      for (const panel of listFloatingPanels().slice(0, 4)) {
        openFloatingPanel(panel.id);
      }
      targets = registeredWindows().filter((w) => !w.minimized);
    }
  }
  if (targets.length === 0) return;

  const work = getWorkArea();
  const gap = 10;
  const count = targets.length;
  const maxCols = Math.max(1, Math.floor((work.width + gap) / 310));
  const cols = Math.min(maxCols, Math.ceil(Math.sqrt(count)));
  const rows = Math.ceil(count / cols);
  const cellH = Math.max(DEFAULT_MIN_H, Math.floor((work.height - gap * (rows - 1)) / rows));

  const sorted = [...targets].sort((a, b) => a.zIndex - b.zIndex);
  const ids: string[] = [];

  sorted.forEach((win, idx) => {
    const row = Math.floor(idx / cols);
    const col = idx % cols;
    const isLastRow = row === rows - 1;
    const rowItems = isLastRow ? count - row * cols : cols;
    const cellW = Math.max(DEFAULT_MIN_W, Math.floor((work.width - gap * (rowItems - 1)) / rowItems));
    const x = work.left + col * (cellW + gap);
    const y = work.top + row * (cellH + gap);
    const width = col === rowItems - 1 ? work.right - x : cellW;
    const height = row === rows - 1 ? work.bottom - y : cellH;

    win.maximized = false;
    win.restoreRect = null;
    win.x = x;
    win.y = y;
    win.width = Math.max(DEFAULT_MIN_W, width);
    win.height = Math.max(DEFAULT_MIN_H, height);
    ids.push(win.id);
  });

  focusedWindowId = sorted[sorted.length - 1]?.id ?? null;
  markWindowsAnimating(ids);
  savePersistedWindows();
  refreshFloatingWorkbenchInPlace();
  workbenchHost?.syncDesktopOverlay();
}

export function cascadeFloatingWindows(): void {
  menuOpen = false;
  let targets = registeredWindows().filter((w) => !w.minimized);
  if (targets.length === 0) {
    const allExisting = registeredWindows();
    if (allExisting.length > 0) {
      for (const w of allExisting) w.minimized = false;
      targets = allExisting;
    } else {
      for (const panel of listFloatingPanels().slice(0, 4)) {
        openFloatingPanel(panel.id);
      }
      targets = registeredWindows().filter((w) => !w.minimized);
    }
  }
  if (targets.length === 0) return;

  const work = getWorkArea();
  const baseW = Math.max(DEFAULT_MIN_W, Math.min(460, Math.round(work.width * 0.48)));
  const baseH = Math.max(DEFAULT_MIN_H, Math.min(540, Math.round(work.height * 0.72)));
  const stepX = 36;
  const stepY = 34;

  const sorted = [...targets].sort((a, b) => a.zIndex - b.zIndex);
  const ids: string[] = [];
  normalizeZOrderIfNeeded();

  sorted.forEach((win, idx) => {
    const offsetIndex = idx % 7;
    const rawX = work.left + 20 + offsetIndex * stepX;
    const rawY = work.top + 16 + offsetIndex * stepY;
    const { minW, minH } = getPanelMinSize(win.panelId);
    const rect = clampRectToWorkArea({ x: rawX, y: rawY, width: baseW, height: baseH }, work, minW, minH);
    topZIndex += 1;
    win.maximized = false;
    win.restoreRect = null;
    win.x = rect.x;
    win.y = rect.y;
    win.width = rect.width;
    win.height = rect.height;
    win.zIndex = topZIndex;
    ids.push(win.id);
  });

  focusedWindowId = sorted[sorted.length - 1]?.id ?? null;
  markWindowsAnimating(ids);
  savePersistedWindows();
  refreshFloatingWorkbenchInPlace();
  workbenchHost?.syncDesktopOverlay();
}

function minimizeAllFloatingWindows(): void {
  menuOpen = false;
  for (const win of registeredWindows()) {
    win.minimized = true;
  }
  focusedWindowId = null;
  savePersistedWindows();
  refreshFloatingWorkbenchInPlace();
  workbenchHost?.syncDesktopOverlay();
}

function closeAllFloatingWindows(): void {
  menuOpen = false;
  windowsState = [];
  focusedWindowId = null;
  savePersistedWindows();
  refreshFloatingWorkbenchInPlace();
  workbenchHost?.syncDesktopOverlay();
}

async function detachWindowToNative(winId: string): Promise<void> {
  const win = windowsState.find((w) => w.id === winId);
  if (!win || detachingWindowIds.has(win.id)) return;
  const def = panelRegistry.get(win.panelId);
  if (!def?.detachable || !DETACH_WHITELIST.has(win.panelId)) {
    workbenchHost?.showNotice(t("该面板暂不支持分离到独立窗口"));
    return;
  }
  detachingWindowIds.add(win.id);
  refreshFloatingWorkbenchInPlace();
  try {
    await invoke<string>("open_floating_panel", { panel: win.panelId });
    windowsState = windowsState.filter((w) => w.id !== win.id);
    focusedWindowId = computeHighestVisibleWindowId();
    savePersistedWindows();
    refreshFloatingWorkbenchInPlace();
    workbenchHost?.syncDesktopOverlay();
    workbenchHost?.showNotice(t("已分离到独立窗口，可拖到第二块屏幕"));
  } catch (err) {
    workbenchHost?.showNotice(tBackend(String(err)));
  } finally {
    detachingWindowIds.delete(win.id);
    refreshFloatingWorkbenchInPlace();
  }
}

/* ============================================================
   Built-in Panels: "status" (状态总览) & "notes" (笔记本)
   ============================================================ */

function localizeProviderShort(prov?: ProviderInfo | null, fallback = ""): string {
  const raw = prov?.shortName || prov?.name || fallback;
  return raw ? t(raw) : "";
}

function localizeAlias(alias: string | null | undefined): string {
  const clean = (alias ?? "").trim();
  if (!clean) return t("未命名账号");
  return clean === "已登录账号" ? t("已登录账号") : clean;
}

function resolveAccountStatus(
  state: ManagerSnapshot,
  acc: AccountRecord
): {
  tone: "online" | "low" | "danger" | "unknown";
  label: string;
  quotaLine: string;
  barPct: number | null;
} {
  const pageError = (state.accountErrors ?? []).find(
    (e) => e.providerId === acc.providerId && e.uuid === acc.uuid
  );
  if (pageError) {
    let isProxyErr = pageError.kind === "proxy_error";
    let cleanMsg = pageError.message.trim();
    while (cleanMsg.startsWith("proxy:")) {
      isProxyErr = true;
      cleanMsg = cleanMsg.slice("proxy:".length).trim();
    }
    if (cleanMsg) {
      return {
        tone: "danger",
        label: isProxyErr ? t("代理异常") : t("异常"),
        quotaLine: tBackend(cleanMsg),
        barPct: null,
      };
    }
  }
  if (acc.authState === "logged_out") {
    return {
      tone: "danger",
      label: t("需重登"),
      quotaLine: t("登录态已失效，点击切换并重新登录"),
      barPct: null,
    };
  }

  const d = acc.quotaDetail;
  const planVal = d?.planValue ? tBackend(d.planValue) : "";
  const planSub = d?.planSubtext ? tBackend(d.planSubtext) : "";
  const rawQuota = acc.quotaText ? tBackend(acc.quotaText) : "";
  const usedPct =
    typeof d?.planUsedPercent === "number"
      ? Math.max(0, Math.min(100, Math.round(d.planUsedPercent)))
      : typeof acc.quotaPercent === "number"
        ? Math.max(0, Math.min(100, Math.round(100 - acc.quotaPercent)))
        : null;

  const remPct = usedPct !== null ? Math.max(0, Math.min(100, 100 - usedPct)) : null;

  const combinedText = `${d?.planValue ?? ""} ${acc.quotaText ?? ""}`;
  const isDepleted =
    (usedPct !== null && usedPct >= 100) ||
    (remPct !== null && remPct <= 0) ||
    /用尽|耗尽|已满|已限额|depleted|limit reached/i.test(combinedText);
  const isLow =
    !isDepleted &&
    ((usedPct !== null && usedPct >= 82) ||
      (remPct !== null && remPct <= 18) ||
      /偏低|low/i.test(combinedText));

  const quotaParts = [planVal || rawQuota, planSub].filter(Boolean);
  const quotaLine =
    quotaParts.join(" · ") ||
    (usedPct !== null ? t("已用 {0}%", usedPct) : acc.authState === "authenticated" ? t("会话就绪") : t("点击查看状态"));

  if (isDepleted) {
    return { tone: "danger", label: t("已限额"), quotaLine, barPct: 0 };
  }
  if (isLow) {
    return { tone: "low", label: t("偏低"), quotaLine, barPct: remPct };
  }
  if (acc.authState === "authenticated" || acc.providerId.startsWith("custom-")) {
    return { tone: "online", label: t("在线"), quotaLine, barPct: remPct };
  }
  return { tone: "unknown", label: t("待检测"), quotaLine, barPct: remPct };
}

function renderAccountAvatar(acc: AccountRecord, prov?: ProviderInfo): string {
  const safeAlias = localizeAlias(acc.alias);
  const fallbackChar = (Array.from(safeAlias.trim())[0] || "A").toUpperCase();
  const rawAvatar = (acc.avatarUrl || "").trim();
  const canUseAvatarUrl = rawAvatar.startsWith("data:image/") || rawAvatar.startsWith("/");
  if (canUseAvatarUrl) {
    return `<span class="fl-avatar"><img class="fl-avatar-img" src="${escapeHtml(rawAvatar)}" alt="" data-fl-avatar-fallback="${escapeHtml(fallbackChar)}" /></span>`;
  }
  const logo = PROVIDER_LOGOS[acc.providerId];
  if (logo) {
    const cls = `fl-avatar-img${logo.fullBleed ? "" : " is-contain"}${logo.monoDark ? " is-mono-dark" : ""}`;
    return `<span class="fl-avatar has-logo"><img class="${cls}" src="${escapeHtml(logo.src)}" alt="" data-fl-avatar-fallback="${escapeHtml(fallbackChar)}" /></span>`;
  }
  const badgeChar = (Array.from((prov?.shortName || safeAlias).trim())[0] || fallbackChar).toUpperCase();
  return `<span class="fl-avatar">${escapeHtml(badgeChar)}</span>`;
}

function renderStatusPanelHtml(ctx: FloatingPanelContext): string {
  const { snapshot, instanceId } = ctx;
  const provMap = new Map(snapshot.providers.map((p) => [p.id, p]));
  const filter = statusFilterByInstance.get(instanceId) ?? "all";

  const enriched = snapshot.accounts.map((acc) => ({
    acc,
    prov: provMap.get(acc.providerId),
    status: resolveAccountStatus(snapshot, acc),
  }));

  const totalCount = enriched.length;
  const onlineCount = enriched.filter((x) => x.status.tone === "online").length;
  const alertCount = enriched.filter((x) => x.status.tone === "danger" || x.status.tone === "low").length;

  const filtered = enriched.filter((item) => {
    if (filter === "online") return item.status.tone === "online";
    if (filter === "alert") return item.status.tone === "danger" || item.status.tone === "low";
    return true;
  });

  const listHtml =
    filtered.length > 0
      ? `<div class="fl-account-list">
          ${filtered
            .map(({ acc, prov, status }) => {
              const isActive =
                snapshot.activeAccount?.providerId === acc.providerId &&
                snapshot.activeAccount?.uuid === acc.uuid;
              const isSwitching =
                snapshot.switchingAccount?.providerId === acc.providerId &&
                snapshot.switchingAccount?.uuid === acc.uuid;
              const alias = localizeAlias(acc.alias);
              const platformLabel = localizeProviderShort(prov, acc.providerId);
              const barCls =
                status.tone === "danger"
                  ? "is-danger"
                  : status.tone === "low"
                    ? "is-low"
                    : "";
              return `
                <button
                  class="fl-account-card ${isActive ? "is-active" : ""}"
                  type="button"
                  data-fl-switch-provider="${escapeHtml(acc.providerId)}"
                  data-fl-switch-uuid="${escapeHtml(acc.uuid)}"
                  title="${tHtml("点击切换到该账号")}"
                >
                  ${renderAccountAvatar(acc, prov)}
                  <div class="fl-account-main">
                    <div class="fl-account-head">
                      <span class="fl-account-alias">${escapeHtml(alias)}</span>
                      <span class="fl-platform-pill">${escapeHtml(platformLabel)}</span>
                      ${isSwitching ? `<span class="fl-current-pill">${tHtml("切换中…")}</span>` : isActive ? `<span class="fl-current-pill">${tHtml("当前")}</span>` : ""}
                    </div>
                    <div class="fl-account-sub">
                      <span class="fl-status-pill is-${status.tone}">
                        <span class="fl-status-dot" aria-hidden="true"></span>
                        ${escapeHtml(status.label)}
                      </span>
                      <span class="fl-quota-text" title="${escapeHtml(status.quotaLine)}">${escapeHtml(status.quotaLine)}</span>
                    </div>
                    ${
                      status.barPct !== null
                        ? `<div class="fl-quota-bar" aria-hidden="true"><div class="fl-quota-bar-fill ${barCls}" style="width:${status.barPct}%"></div></div>`
                        : ""
                    }
                  </div>
                </button>
              `;
            })
            .join("")}
        </div>`
      : `<div class="fl-empty-state">
          <div class="fl-empty-icon">${ICON_STATUS}</div>
          <div class="fl-empty-title">${totalCount === 0 ? tHtml("暂无账号") : tHtml("当前筛选下暂无账号")}</div>
          <div class="fl-empty-desc">${
            totalCount === 0
              ? tHtml("在主窗口添加 AI 账号后，可在此快速查看额度并一键切号。")
              : tHtml("切换上方筛选标签即可查看全部账号状态。")
          }</div>
        </div>`;

  return `
    <div class="fl-stat-strip">
      <div class="fl-stat-card">
        <span class="fl-stat-label">${tHtml("全部账号")}</span>
        <span class="fl-stat-val">${totalCount}</span>
      </div>
      <div class="fl-stat-card is-online">
        <span class="fl-stat-label">${tHtml("在线可用")}</span>
        <span class="fl-stat-val">${onlineCount}</span>
      </div>
      <div class="fl-stat-card is-alert">
        <span class="fl-stat-label">${tHtml("异常 / 预警")}</span>
        <span class="fl-stat-val">${alertCount}</span>
      </div>
    </div>
    <div class="fl-panel-toolbar">
      <div class="fl-pill-group" role="tablist" aria-label="${tHtml("账号状态筛选")}">
        <button class="fl-filter-pill ${filter === "all" ? "is-active" : ""}" data-fl-status-filter="all" type="button" role="tab" aria-selected="${filter === "all"}">${tHtml("全部")}<span class="fl-filter-count">${totalCount}</span></button>
        <button class="fl-filter-pill ${filter === "online" ? "is-active" : ""}" data-fl-status-filter="online" type="button" role="tab" aria-selected="${filter === "online"}">${tHtml("在线")}<span class="fl-filter-count">${onlineCount}</span></button>
        <button class="fl-filter-pill ${filter === "alert" ? "is-active" : ""}" data-fl-status-filter="alert" type="button" role="tab" aria-selected="${filter === "alert"}">${tHtml("预警")}<span class="fl-filter-count">${alertCount}</span></button>
      </div>
    </div>
    ${listHtml}
  `;
}

function bindStatusPanelEvents(bodyEl: HTMLElement, ctx: FloatingPanelContext): void {
  bodyEl.querySelectorAll<HTMLButtonElement>("[data-fl-status-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.flStatusFilter as StatusFilter | undefined;
      if (!next || statusFilterByInstance.get(ctx.instanceId) === next) return;
      statusFilterByInstance.set(ctx.instanceId, next);
      ctx.refreshPanel();
    });
  });

  bodyEl.querySelectorAll<HTMLButtonElement>("[data-fl-switch-provider][data-fl-switch-uuid]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pid = btn.dataset.flSwitchProvider;
      const uuid = btn.dataset.flSwitchUuid;
      if (!pid || !uuid) return;
      void ctx.switchAccount(pid, uuid);
    });
  });
}

function formatNoteUpdatedAt(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const diff = Math.max(0, Date.now() - ms);
  if (diff < 60_000) return t("刚刚");
  if (diff < 3_600_000) return t("{0} 分钟前", Math.floor(diff / 60_000));
  if (diff < 86_400_000) return t("{0} 小时前", Math.floor(diff / 3_600_000));
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}/${dd} ${hh}:${mi}`;
}

function buildNoteSummary(content: string): string {
  const clean = content
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*`_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return t("（空白笔记）");
  return clean.length > 140 ? `${clean.slice(0, 140)}…` : clean;
}

function sortNotesForPreview(notes: NoteRecord[], query: string): NoteRecord[] {
  const q = query.trim().toLowerCase();
  const filtered = q
    ? notes.filter((n) => {
        const hay = `${n.title}\n${n.content}\n${(n.tags ?? []).join(" ")}`.toLowerCase();
        return hay.includes(q);
      })
    : [...notes];
  filtered.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return (b.updatedAtMs || 0) - (a.updatedAtMs || 0);
  });
  return filtered;
}

function renderNotesCardsHtml(notes: NoteRecord[], expandedSet: Set<string>, totalCount: number): string {
  if (notes.length === 0) {
    return `<div class="fl-empty-state">
      <div class="fl-empty-icon">${ICON_NOTES}</div>
      <div class="fl-empty-title">${totalCount === 0 ? tHtml("暂无笔记") : tHtml("未找到匹配的笔记")}</div>
      <div class="fl-empty-desc">${
        totalCount === 0
          ? tHtml("在主窗口的笔记本中保存内容后，可在此随时速览。")
          : tHtml("换个关键词试试，或清空搜索框查看全部笔记。")
      }</div>
    </div>`;
  }
  return `<div class="fl-notes-list">
    ${notes
      .map((note) => {
        const expanded = expandedSet.has(note.id);
        const title = note.title.trim() || t("未命名笔记");
        const bodyText = expanded ? (note.content.trim() || t("（空白笔记）")) : buildNoteSummary(note.content);
        const tags = (note.tags ?? []).filter((tag) => tag.trim().length > 0).slice(0, 4);
        const timeStr = formatNoteUpdatedAt(note.updatedAtMs);
        return `
          <button
            class="fl-note-card ${expanded ? "is-expanded" : ""}"
            type="button"
            data-fl-note-toggle="${escapeHtml(note.id)}"
            aria-expanded="${expanded}"
          >
            <div class="fl-note-head">
              <div class="fl-note-title-wrap">
                ${note.pinned ? `<span class="fl-note-pin">${tHtml("置顶")}</span>` : ""}
                <span class="fl-note-title">${escapeHtml(title)}</span>
              </div>
              ${timeStr ? `<span class="fl-note-time">${escapeHtml(timeStr)}</span>` : ""}
            </div>
            <div class="fl-note-summary">${escapeHtml(bodyText)}</div>
            ${
              tags.length > 0
                ? `<div class="fl-note-tags">${tags.map((tag) => `<span class="fl-note-tag">${escapeHtml(tag)}</span>`).join("")}</div>`
                : ""
            }
          </button>
        `;
      })
      .join("")}
  </div>`;
}

function renderNotesPanelHtml(ctx: FloatingPanelContext): string {
  const allNotes = ctx.snapshot.notes ?? [];
  const query = notesQueryByInstance.get(ctx.instanceId) ?? "";
  const expandedSet = expandedNotesByInstance.get(ctx.instanceId) ?? new Set<string>();
  const filtered = sortNotesForPreview(allNotes, query);

  return `
    <div class="fl-notes-search-wrap">
      <input
        id="fl-notes-search-${escapeHtml(ctx.instanceId)}"
        class="fl-notes-search"
        type="search"
        data-fl-notes-search="1"
        placeholder="${tHtml("搜索笔记标题、内容或标签...")}"
        value="${escapeHtml(query)}"
        autocomplete="off"
      />
      <span class="fl-notes-count" data-fl-notes-count="1">${tHtml("{0} 篇", filtered.length)}</span>
    </div>
    <div data-fl-notes-slot="1">
      ${renderNotesCardsHtml(filtered, expandedSet, allNotes.length)}
    </div>
  `;
}

function bindNotesPanelEvents(bodyEl: HTMLElement, ctx: FloatingPanelContext): void {
  const allNotes = ctx.snapshot.notes ?? [];
  const bindToggleCards = (root: ParentNode) => {
    root.querySelectorAll<HTMLButtonElement>("[data-fl-note-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nid = btn.dataset.flNoteToggle;
        if (!nid) return;
        let set = expandedNotesByInstance.get(ctx.instanceId);
        if (!set) {
          set = new Set<string>();
          expandedNotesByInstance.set(ctx.instanceId, set);
        }
        if (set.has(nid)) set.delete(nid);
        else set.add(nid);
        const slot = bodyEl.querySelector<HTMLElement>("[data-fl-notes-slot]");
        if (slot) {
          const query = notesQueryByInstance.get(ctx.instanceId) ?? "";
          const filtered = sortNotesForPreview(allNotes, query);
          slot.innerHTML = renderNotesCardsHtml(filtered, set, allNotes.length);
          bindToggleCards(slot);
        }
      });
    });
  };

  bindToggleCards(bodyEl);

  const searchInput = bodyEl.querySelector<HTMLInputElement>("[data-fl-notes-search]");
  searchInput?.addEventListener("input", () => {
    const q = searchInput.value;
    notesQueryByInstance.set(ctx.instanceId, q);
    const expandedSet = expandedNotesByInstance.get(ctx.instanceId) ?? new Set<string>();
    const filtered = sortNotesForPreview(allNotes, q);
    const slot = bodyEl.querySelector<HTMLElement>("[data-fl-notes-slot]");
    if (slot) {
      slot.innerHTML = renderNotesCardsHtml(filtered, expandedSet, allNotes.length);
      bindToggleCards(slot);
    }
    const countEl = bodyEl.querySelector<HTMLElement>("[data-fl-notes-count]");
    if (countEl) {
      countEl.textContent = t("{0} 篇", filtered.length);
    }
  });
}

// Register built-in panels on module load.
registerFloatingPanel({
  id: "status",
  title: "状态总览",
  subtitle: "查看账号在线状态与额度，点击快速切号",
  icon: ICON_STATUS,
  defaultWidth: 420,
  defaultHeight: 560,
  minWidth: 320,
  minHeight: 280,
  detachable: true,
  render: renderStatusPanelHtml,
  bindEvents: bindStatusPanelEvents,
});

registerFloatingPanel({
  id: "notes",
  title: "笔记本",
  subtitle: "只读速览全局笔记标题、摘要与更新时间",
  icon: ICON_NOTES,
  defaultWidth: 440,
  defaultHeight: 540,
  minWidth: 320,
  minHeight: 260,
  detachable: true,
  render: renderNotesPanelHtml,
  bindEvents: bindNotesPanelEvents,
});

focusedWindowId = computeHighestVisibleWindowId();

/* ============================================================
   In-App Workbench Rendering (Idempotent)
   ============================================================ */

export function renderFloatingTopbarButtonHtml(): string {
  const allOpen = registeredWindows();
  const visibleCount = allOpen.filter((w) => !w.minimized).length;
  const totalCount = allOpen.length;
  const active = menuOpen || visibleCount > 0;
  const badgeHtml =
    totalCount > 0
      ? `<span class="fl-topbar-badge ${visibleCount === 0 ? "is-minimized" : ""}">${totalCount}</span>`
      : "";
  return `
    <button
      id="topbar-floating-btn"
      class="lg-topbar-chip fl-topbar-chip ${active ? "active" : ""}"
      type="button"
      aria-haspopup="menu"
      aria-expanded="${menuOpen ? "true" : "false"}"
      title="${tHtml("打开浮动窗口工作台（支持拖拽吸附、平铺与拖到副屏）")}"
    >
      ${ICON_FLOATING}
      <span>${tHtml("浮窗")}</span>
      ${badgeHtml}
    </button>
  `;
}

function syncTopbarButtonDom(): void {
  const btn = document.querySelector<HTMLButtonElement>("#topbar-floating-btn");
  if (!btn) return;
  const allOpen = registeredWindows();
  const visibleCount = allOpen.filter((w) => !w.minimized).length;
  const totalCount = allOpen.length;
  btn.classList.toggle("active", menuOpen || visibleCount > 0);
  btn.setAttribute("aria-expanded", menuOpen ? "true" : "false");
  const existingBadge = btn.querySelector<HTMLElement>(".fl-topbar-badge");
  if (totalCount > 0) {
    if (existingBadge) {
      existingBadge.textContent = String(totalCount);
      existingBadge.classList.toggle("is-minimized", visibleCount === 0);
    } else {
      const span = document.createElement("span");
      span.className = `fl-topbar-badge${visibleCount === 0 ? " is-minimized" : ""}`;
      span.textContent = String(totalCount);
      btn.appendChild(span);
    }
  } else if (existingBadge) {
    existingBadge.remove();
  }
}

function buildPanelContext(snapshot: ManagerSnapshot, instanceId: string, standalone: boolean): FloatingPanelContext {
  return {
    snapshot,
    instanceId,
    standalone,
    switchAccount: async (providerId: ProviderId, uuid: string) => {
      if (workbenchHost) {
        await workbenchHost.switchAccount(providerId, uuid);
      }
    },
    showNotice: (message: string) => {
      workbenchHost?.showNotice(message);
    },
    refreshPanel: () => {
      refreshSingleWindowBodyInPlace(instanceId);
    },
  };
}

function renderFloatingMenuHtml(): string {
  if (!menuOpen) return "";
  const panels = listFloatingPanels();
  const allOpen = registeredWindows();
  const hasAny = allOpen.length > 0;
  const hasVisible = allOpen.some((w) => !w.minimized);

  const vw = Math.max(360, window.innerWidth || 1200);
  const menuW = 276;
  const rawLeft = menuAnchorRect ? menuAnchorRect.left : Math.max(12, vw - menuW - 180);
  const left = Math.max(12, Math.min(Math.round(rawLeft), vw - menuW - 12));
  const top = menuAnchorRect ? Math.max(54, Math.round(menuAnchorRect.bottom + 8)) : 64;

  const panelItemsHtml = panels
    .map((panel) => {
      const win = windowsState.find((w) => w.panelId === panel.id);
      const isOpen = Boolean(win);
      const isVisible = Boolean(win && !win.minimized);
      const stateBadge = isVisible
        ? `<span class="fl-menu-item-state is-visible">${tHtml("已打开")}</span>`
        : isOpen
          ? `<span class="fl-menu-item-state">${tHtml("已最小化")}</span>`
          : "";
      return `
        <button class="fl-menu-item ${isOpen ? "is-open" : ""}" data-fl-open-panel="${escapeHtml(panel.id)}" type="button" role="menuitem">
          <span class="fl-menu-item-icon">${panel.icon || ICON_FLOATING}</span>
          <span class="fl-menu-item-meta">
            <span class="fl-menu-item-title">${escapeHtml(t(panel.title))}</span>
            ${panel.subtitle ? `<span class="fl-menu-item-sub">${escapeHtml(t(panel.subtitle))}</span>` : ""}
          </span>
          ${stateBadge}
        </button>
      `;
    })
    .join("");

  return `
    <div id="fl-menu-backdrop" class="fl-menu-backdrop"></div>
    <div class="fl-menu-popover" role="menu" style="left:${left}px;top:${top}px;">
      <div class="fl-menu-section-title">
        <span>${tHtml("浮动工作台面板")}</span>
      </div>
      <div class="fl-menu-panel-list">${panelItemsHtml}</div>
      <div class="fl-menu-divider"></div>
      <div class="fl-menu-actions">
        <button class="fl-menu-action-btn" data-fl-layout-action="tile" type="button">
          ${ICON_TILE}
          <span>${tHtml("一键平铺")}</span>
        </button>
        <button class="fl-menu-action-btn" data-fl-layout-action="cascade" type="button">
          ${ICON_CASCADE}
          <span>${tHtml("一键层叠")}</span>
        </button>
        <button class="fl-menu-action-btn" data-fl-layout-action="minimize-all" type="button" ${hasVisible ? "" : "disabled"}>
          ${ICON_MINIMIZE}
          <span>${tHtml("全部最小化")}</span>
        </button>
        <button class="fl-menu-action-btn is-danger" data-fl-layout-action="close-all" type="button" ${hasAny ? "" : "disabled"}>
          ${ICON_CLOSE}
          <span>${tHtml("全部关闭")}</span>
        </button>
      </div>
      <div class="fl-menu-foot-hint">${tHtml("拖拽标题栏到边缘可半屏/四分之一吸附，点标题栏「分离」可拖去第二块屏幕。")}</div>
    </div>
  `;
}

function renderFloatingDockHtml(): string {
  const allOpen = registeredWindows();
  if (allOpen.length === 0) return "";
  const minimized = allOpen.filter((w) => w.minimized);
  const visible = allOpen.filter((w) => !w.minimized);

  const minPills = minimized
    .map((win) => {
      const def = panelRegistry.get(win.panelId);
      if (!def) return "";
      return `
        <button
          class="fl-dock-pill is-minimized"
          type="button"
          data-fl-dock-restore="${escapeHtml(win.id)}"
          title="${tHtml("恢复浮窗：{0}", escapeHtml(t(def.title)))}"
        >
          <span class="fl-dock-dot" aria-hidden="true"></span>
          <span>${escapeHtml(t(def.title))}</span>
        </button>
      `;
    })
    .join("");

  const layoutButtons =
    visible.length > 0
      ? `
        ${minimized.length > 0 ? `<span class="fl-dock-sep" aria-hidden="true"></span>` : ""}
        <button class="fl-dock-pill" type="button" data-fl-layout-action="tile" title="${tHtml("网格平铺所有打开的浮窗")}">
          ${ICON_TILE}
          <span>${tHtml("平铺")}</span>
        </button>
        <button class="fl-dock-pill" type="button" data-fl-layout-action="cascade" title="${tHtml("层叠排列所有打开的浮窗")}">
          ${ICON_CASCADE}
          <span>${tHtml("层叠")}</span>
        </button>
      `
      : "";

  return `
    <div class="fl-dock" role="toolbar" aria-label="${tHtml("浮窗停靠栏")}">
      ${minPills}
      ${layoutButtons}
    </div>
  `;
}

function renderFloatingWindowHtml(win: FloatingWindowState, snapshot: ManagerSnapshot): string {
  const def = panelRegistry.get(win.panelId);
  if (!def || win.minimized) return "";

  const isFocused = focusedWindowId === win.id;
  const isAnimating = animatingWindowIds.has(win.id);
  const isPulsing = pulsingWindowId === win.id;
  const isDetaching = detachingWindowIds.has(win.id);
  const ctx = buildPanelContext(snapshot, win.id, false);
  const bodyHtml = def.render(ctx);

  const detachBtnHtml = def.detachable
    ? `<button
         class="fl-win-btn is-detach"
         type="button"
         data-fl-action="detach"
         data-fl-win-id="${escapeHtml(win.id)}"
         title="${tHtml("分离到独立窗口（可拖到第二块屏幕）")}"
         aria-label="${tHtml("分离到独立窗口")}"
         ${isDetaching ? "disabled" : ""}
       >${ICON_DETACH}</button>`
    : "";

  const cls = [
    "fl-window",
    isFocused ? "is-focused" : "",
    win.maximized ? "is-maximized" : "",
    isAnimating ? "is-animating" : "",
    isPulsing ? "is-pulse" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return `
    <section
      class="${cls}"
      data-fl-win-id="${escapeHtml(win.id)}"
      data-fl-panel-id="${escapeHtml(win.panelId)}"
      role="dialog"
      aria-label="${escapeHtml(t(def.title))}"
      style="transform:translate3d(${win.x}px, ${win.y}px, 0);width:${win.width}px;height:${win.height}px;z-index:${win.zIndex};"
    >
      <div class="fl-win-header" data-fl-drag-handle="${escapeHtml(win.id)}">
        <div class="fl-win-title-group">
          <span class="fl-win-icon">${def.icon || ICON_FLOATING}</span>
          <span class="fl-win-title">${escapeHtml(t(def.title))}</span>
        </div>
        <div class="fl-win-actions">
          ${detachBtnHtml}
          <button
            class="fl-win-btn"
            type="button"
            data-fl-action="minimize"
            data-fl-win-id="${escapeHtml(win.id)}"
            title="${tHtml("最小化到右下角停靠栏")}"
            aria-label="${tHtml("最小化")}"
          >${ICON_MINIMIZE}</button>
          <button
            class="fl-win-btn"
            type="button"
            data-fl-action="maximize"
            data-fl-win-id="${escapeHtml(win.id)}"
            title="${win.maximized ? tHtml("还原窗口大小") : tHtml("最大化")}"
            aria-label="${win.maximized ? tHtml("还原") : tHtml("最大化")}"
          >${win.maximized ? ICON_RESTORE : ICON_MAXIMIZE}</button>
          <button
            class="fl-win-btn is-close"
            type="button"
            data-fl-action="close"
            data-fl-win-id="${escapeHtml(win.id)}"
            title="${tHtml("关闭浮窗")}"
            aria-label="${tHtml("关闭")}"
          >${ICON_CLOSE}</button>
        </div>
      </div>
      <div class="fl-win-body" data-fl-body-id="${escapeHtml(win.id)}">
        ${bodyHtml}
      </div>
      <div class="fl-resize-handle fl-resize-n" data-fl-resize="n" data-fl-win-id="${escapeHtml(win.id)}"></div>
      <div class="fl-resize-handle fl-resize-s" data-fl-resize="s" data-fl-win-id="${escapeHtml(win.id)}"></div>
      <div class="fl-resize-handle fl-resize-e" data-fl-resize="e" data-fl-win-id="${escapeHtml(win.id)}"></div>
      <div class="fl-resize-handle fl-resize-w" data-fl-resize="w" data-fl-win-id="${escapeHtml(win.id)}"></div>
      <div class="fl-resize-handle fl-resize-nw" data-fl-resize="nw" data-fl-win-id="${escapeHtml(win.id)}"></div>
      <div class="fl-resize-handle fl-resize-ne" data-fl-resize="ne" data-fl-win-id="${escapeHtml(win.id)}"></div>
      <div class="fl-resize-handle fl-resize-sw" data-fl-resize="sw" data-fl-win-id="${escapeHtml(win.id)}"></div>
      <div class="fl-resize-handle fl-resize-se" data-fl-resize="se" data-fl-win-id="${escapeHtml(win.id)}"></div>
    </section>
  `;
}

function renderFloatingLayerInnerHtml(snapshot: ManagerSnapshot): string {
  clampAllWindowsToViewport(false);
  if (!focusedWindowId || !windowsState.some((w) => w.id === focusedWindowId && !w.minimized && panelRegistry.has(w.panelId))) {
    focusedWindowId = computeHighestVisibleWindowId();
  }
  const windowsHtml = registeredWindows()
    .map((win) => renderFloatingWindowHtml(win, snapshot))
    .join("");
  return `
    <div id="fl-snap-preview" class="fl-snap-preview" aria-hidden="true">
      <span id="fl-snap-preview-label" class="fl-snap-preview-pill"></span>
    </div>
    ${windowsHtml}
    ${renderFloatingDockHtml()}
    ${renderFloatingMenuHtml()}
  `;
}

export function renderFloatingLayerHtml(snapshot: ManagerSnapshot): string {
  return `
    <div id="floating-workbench-layer" class="fl-layer">
      ${renderFloatingLayerInnerHtml(snapshot)}
    </div>
  `;
}

function refreshSingleWindowBodyInPlace(winId: string): void {
  const snapshot = workbenchHost?.getSnapshot();
  if (!snapshot) return;
  const win = windowsState.find((w) => w.id === winId);
  const def = win ? panelRegistry.get(win.panelId) : undefined;
  const bodyEl = document.querySelector<HTMLElement>(
    `#floating-workbench-layer .fl-win-body[data-fl-body-id="${CSS.escape(winId)}"]`
  );
  if (!win || !def || !bodyEl) return;
  const savedScroll = bodyEl.scrollTop;
  const ctx = buildPanelContext(snapshot, win.id, false);
  bodyEl.innerHTML = def.render(ctx);
  bodyEl.scrollTop = savedScroll;
  def.bindEvents?.(bodyEl, ctx);
}

function refreshFloatingWorkbenchInPlace(): void {
  syncTopbarButtonDom();
  const snapshot = workbenchHost?.getSnapshot();
  const layer = document.querySelector<HTMLElement>("#floating-workbench-layer");
  if (!snapshot || !layer) return;
  layer.innerHTML = renderFloatingLayerInnerHtml(snapshot);
  bindFloatingLayerInternal(layer, snapshot);
}

/* ============================================================
   Pointer Drag / Snap / 8-Direction Resize Mechanics
   ============================================================ */

function updateSnapPreviewDom(zone: FloatingSnapZone | null, work: WorkArea): void {
  const preview = document.querySelector<HTMLElement>("#fl-snap-preview");
  const label = document.querySelector<HTMLElement>("#fl-snap-preview-label");
  if (!preview) return;
  if (!zone) {
    preview.classList.remove("is-active");
    return;
  }
  const rect = computeSnapRect(zone, work);
  preview.style.transform = `translate3d(${rect.x}px, ${rect.y}px, 0)`;
  preview.style.width = `${rect.width}px`;
  preview.style.height = `${rect.height}px`;
  if (label) {
    label.textContent = snapZoneLabel(zone);
  }
  preview.classList.add("is-active");
}

function attachWindowDragHandler(headerEl: HTMLElement, winEl: HTMLElement, win: FloatingWindowState): void {
  headerEl.addEventListener("dblclick", (ev) => {
    if ((ev.target as HTMLElement | null)?.closest(".fl-win-actions")) return;
    ev.preventDefault();
    toggleMaximizeWindow(win.id);
  });

  headerEl.addEventListener("pointerdown", (startEv) => {
    if (startEv.button !== 0) return;
    if ((startEv.target as HTMLElement | null)?.closest(".fl-win-actions")) return;
    startEv.preventDefault();
    startEv.stopPropagation();

    bringWindowToFront(win.id, true);
    if (menuOpen) {
      menuOpen = false;
      document.querySelector("#fl-menu-backdrop")?.remove();
      document.querySelector(".fl-menu-popover")?.remove();
      syncTopbarButtonDom();
    }

    const pointerId = startEv.pointerId;
    try {
      headerEl.setPointerCapture(pointerId);
    } catch {
      // ignore if capture unavailable
    }

    activeInteraction = true;
    winEl.classList.add("is-dragging");
    winEl.classList.remove("is-animating");

    const work = getWorkArea();
    const startClientX = startEv.clientX;
    const startClientY = startEv.clientY;
    let origX = win.x;
    let origY = win.y;
    let curX = win.x;
    let curY = win.y;
    let draggedOutOfMax = false;
    let dragRatio = 0.5;
    let activeSnapZone: FloatingSnapZone | null = null;
    let moved = false;
    let finished = false;

    const onMove = (moveEv: PointerEvent) => {
      if (moveEv.pointerId !== pointerId) return;
      const dx = moveEv.clientX - startClientX;
      const dy = moveEv.clientY - startClientY;
      if (!moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) {
        return;
      }
      moved = true;

      // Dragging a maximized window restores its normal size centered under pointer.
      if (win.maximized && !draggedOutOfMax && Math.hypot(dx, dy) >= 6) {
        draggedOutOfMax = true;
        dragRatio = Math.max(0.15, Math.min(0.85, (startClientX - win.x) / Math.max(1, win.width)));
        const { minW, minH } = getPanelMinSize(win.panelId);
        const restoredW = Math.max(
          minW,
          Math.min(win.restoreRect?.width ?? panelRegistry.get(win.panelId)?.defaultWidth ?? DEFAULT_WIN_W, work.width)
        );
        const restoredH = Math.max(
          minH,
          Math.min(win.restoreRect?.height ?? panelRegistry.get(win.panelId)?.defaultHeight ?? DEFAULT_WIN_H, work.height)
        );
        win.maximized = false;
        win.restoreRect = null;
        win.width = restoredW;
        win.height = restoredH;
        origX = Math.round(moveEv.clientX - restoredW * dragRatio);
        origY = Math.max(work.top, Math.round(moveEv.clientY - 22));
        winEl.classList.remove("is-maximized");
        winEl.style.width = `${win.width}px`;
        winEl.style.height = `${win.height}px`;
      }

      const nextX = draggedOutOfMax
        ? Math.round(moveEv.clientX - win.width * dragRatio)
        : Math.round(origX + dx);
      const nextY = draggedOutOfMax
        ? Math.max(work.top, Math.round(moveEv.clientY - 22))
        : Math.max(work.top, Math.round(origY + dy));

      // Keep at least 64px of header reachable horizontally and within bottom bound.
      const minX = work.left - win.width + 80;
      const maxX = work.right - 80;
      const maxY = work.bottom - 48;
      curX = Math.max(minX, Math.min(nextX, maxX));
      curY = Math.max(work.top, Math.min(nextY, maxY));
      winEl.style.transform = `translate3d(${curX}px, ${curY}px, 0)`;

      const nextSnap = computeSnapZone(moveEv.clientX, moveEv.clientY, work);
      if (nextSnap !== activeSnapZone) {
        activeSnapZone = nextSnap;
        updateSnapPreviewDom(activeSnapZone, work);
      }
    };

    const cleanup = (commit: boolean) => {
      if (finished) return;
      finished = true;
      activeInteraction = false;
      headerEl.removeEventListener("pointermove", onMove);
      headerEl.removeEventListener("pointerup", onUp);
      headerEl.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onCancel);
      try {
        if (headerEl.hasPointerCapture(pointerId)) {
          headerEl.releasePointerCapture(pointerId);
        }
      } catch {
        // ignore
      }
      winEl.classList.remove("is-dragging");
      updateSnapPreviewDom(null, work);

      if (commit && moved) {
        if (activeSnapZone) {
          const snapRect = computeSnapRect(activeSnapZone, work);
          win.restoreRect = { x: origX, y: origY, width: win.width, height: win.height };
          win.maximized = false;
          win.x = snapRect.x;
          win.y = snapRect.y;
          win.width = snapRect.width;
          win.height = snapRect.height;
          if (!isReducedMotionPreferred()) {
            winEl.classList.add("is-animating");
            markWindowsAnimating([win.id]);
          }
          applyWindowRectToDom(win);
        } else {
          const { minW, minH } = getPanelMinSize(win.panelId);
          const clamped = clampRectToWorkArea(
            { x: curX, y: curY, width: win.width, height: win.height },
            work,
            minW,
            minH
          );
          win.x = clamped.x;
          win.y = clamped.y;
          win.width = clamped.width;
          win.height = clamped.height;
          applyWindowRectToDom(win);
        }
        savePersistedWindows();
      } else {
        applyWindowRectToDom(win);
      }

      workbenchHost?.onInteractionEnd?.();
    };

    const onUp = (upEv: PointerEvent) => {
      if (upEv.pointerId !== pointerId) return;
      cleanup(true);
    };
    const onCancel = () => cleanup(false);

    headerEl.addEventListener("pointermove", onMove);
    headerEl.addEventListener("pointerup", onUp);
    headerEl.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onCancel);
  });
}

function attachWindowResizeHandlers(winEl: HTMLElement, win: FloatingWindowState): void {
  winEl.querySelectorAll<HTMLElement>("[data-fl-resize]").forEach((handle) => {
    const dir = handle.dataset.flResize || "";
    if (!dir) return;
    handle.addEventListener("pointerdown", (startEv) => {
      if (startEv.button !== 0) return;
      startEv.preventDefault();
      startEv.stopPropagation();

      bringWindowToFront(win.id, true);
      const pointerId = startEv.pointerId;
      try {
        handle.setPointerCapture(pointerId);
      } catch {
        // ignore
      }

      activeInteraction = true;
      winEl.classList.add("is-resizing");
      winEl.classList.remove("is-animating");

      const work = getWorkArea();
      const { minW, minH } = getPanelMinSize(win.panelId);
      const startClientX = startEv.clientX;
      const startClientY = startEv.clientY;
      const startRect: FloatingRect = {
        x: win.x,
        y: win.y,
        width: win.width,
        height: win.height,
      };
      let nextRect: FloatingRect = { ...startRect };
      let finished = false;

      const resizeN = dir.includes("n");
      const resizeS = dir.includes("s");
      const resizeE = dir.includes("e");
      const resizeW = dir.includes("w");

      const onMove = (moveEv: PointerEvent) => {
        if (moveEv.pointerId !== pointerId) return;
        const dx = moveEv.clientX - startClientX;
        const dy = moveEv.clientY - startClientY;

        let left = startRect.x;
        let top = startRect.y;
        let right = startRect.x + startRect.width;
        let bottom = startRect.y + startRect.height;

        if (resizeE) {
          right = Math.min(work.right, Math.max(left + minW, startRect.x + startRect.width + dx));
        }
        if (resizeW) {
          left = Math.max(work.left, Math.min(right - minW, startRect.x + dx));
        }
        if (resizeS) {
          bottom = Math.min(work.bottom, Math.max(top + minH, startRect.y + startRect.height + dy));
        }
        if (resizeN) {
          top = Math.max(work.top, Math.min(bottom - minH, startRect.y + dy));
        }

        nextRect = {
          x: Math.round(left),
          y: Math.round(top),
          width: Math.round(right - left),
          height: Math.round(bottom - top),
        };
        winEl.style.transform = `translate3d(${nextRect.x}px, ${nextRect.y}px, 0)`;
        winEl.style.width = `${nextRect.width}px`;
        winEl.style.height = `${nextRect.height}px`;
      };

      const cleanup = (commit: boolean) => {
        if (finished) return;
        finished = true;
        activeInteraction = false;
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("blur", onCancel);
        try {
          if (handle.hasPointerCapture(pointerId)) {
            handle.releasePointerCapture(pointerId);
          }
        } catch {
          // ignore
        }
        winEl.classList.remove("is-resizing");

        if (commit) {
          win.maximized = false;
          win.restoreRect = null;
          win.x = nextRect.x;
          win.y = nextRect.y;
          win.width = nextRect.width;
          win.height = nextRect.height;
          winEl.classList.remove("is-maximized");
          savePersistedWindows();
        } else {
          applyWindowRectToDom(win);
        }

        workbenchHost?.onInteractionEnd?.();
      };

      const onUp = (upEv: PointerEvent) => {
        if (upEv.pointerId !== pointerId) return;
        cleanup(true);
      };
      const onCancel = () => cleanup(false);

      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onCancel);
      window.addEventListener("blur", onCancel);
    });
  });
}

/* ============================================================
   Event Binding (Idempotent + Global Listeners Bound Once)
   ============================================================ */

function attachAvatarFallbackHandler(container: HTMLElement): void {
  if (container.dataset.flAvatarBound === "1") return;
  container.dataset.flAvatarBound = "1";
  container.addEventListener(
    "error",
    (ev) => {
      const target = ev.target;
      if (!(target instanceof HTMLImageElement)) return;
      if (!target.classList.contains("fl-avatar-img")) return;
      const fallback = target.dataset.flAvatarFallback || "A";
      const parent = target.parentElement;
      if (parent) {
        parent.classList.remove("has-logo");
        parent.textContent = fallback;
      }
    },
    true
  );
}

function bindFloatingLayerInternal(layer: HTMLElement, snapshot: ManagerSnapshot): void {
  attachAvatarFallbackHandler(layer);

  layer.querySelector("#fl-menu-backdrop")?.addEventListener("click", () => {
    closeFloatingMenu();
  });

  layer.querySelectorAll<HTMLButtonElement>("[data-fl-open-panel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pid = btn.dataset.flOpenPanel;
      if (pid) openFloatingPanel(pid);
    });
  });

  layer.querySelectorAll<HTMLButtonElement>("[data-fl-layout-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.flLayoutAction;
      if (action === "tile") tileFloatingWindows();
      else if (action === "cascade") cascadeFloatingWindows();
      else if (action === "minimize-all") minimizeAllFloatingWindows();
      else if (action === "close-all") closeAllFloatingWindows();
    });
  });

  layer.querySelectorAll<HTMLButtonElement>("[data-fl-dock-restore]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const winId = btn.dataset.flDockRestore;
      if (winId) toggleMinimizeWindow(winId, false);
    });
  });

  layer.querySelectorAll<HTMLElement>(".fl-window[data-fl-win-id]").forEach((winEl) => {
    const winId = winEl.dataset.flWinId || "";
    const win = windowsState.find((w) => w.id === winId);
    if (!win) return;

    winEl.addEventListener("pointerdown", () => {
      if (focusedWindowId !== win.id) {
        bringWindowToFront(win.id, true);
      }
    });

    const headerEl = winEl.querySelector<HTMLElement>(`[data-fl-drag-handle="${CSS.escape(win.id)}"]`);
    if (headerEl) {
      attachWindowDragHandler(headerEl, winEl, win);
    }

    attachWindowResizeHandlers(winEl, win);

    winEl.querySelectorAll<HTMLButtonElement>("[data-fl-action]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const action = btn.dataset.flAction;
        if (action === "close") closeFloatingPanel(win.id);
        else if (action === "minimize") toggleMinimizeWindow(win.id, true);
        else if (action === "maximize") toggleMaximizeWindow(win.id);
        else if (action === "detach") void detachWindowToNative(win.id);
      });
    });

    const bodyEl = winEl.querySelector<HTMLElement>(`[data-fl-body-id="${CSS.escape(win.id)}"]`);
    const def = panelRegistry.get(win.panelId);
    if (bodyEl && def) {
      const savedScroll = panelBodyScrollTops.get(win.id);
      if (typeof savedScroll === "number" && savedScroll > 0) {
        bodyEl.scrollTop = savedScroll;
      }
      bodyEl.addEventListener(
        "scroll",
        () => {
          panelBodyScrollTops.set(win.id, bodyEl.scrollTop);
        },
        { passive: true }
      );
      def.bindEvents?.(bodyEl, buildPanelContext(snapshot, win.id, false));
    }
  });
}

function ensureGlobalListenersOnce(): void {
  if (globalListenersBound) return;
  globalListenersBound = true;

  window.addEventListener("resize", () => {
    if (menuOpen) {
      const btn = document.querySelector<HTMLElement>("#topbar-floating-btn");
      if (btn) {
        const rect = btn.getBoundingClientRect();
        menuAnchorRect = { left: rect.left, right: rect.right, bottom: rect.bottom };
        const popover = document.querySelector<HTMLElement>(".fl-menu-popover");
        if (popover) {
          const vw = Math.max(360, window.innerWidth || 1200);
          const left = Math.max(12, Math.min(Math.round(rect.left), vw - 276 - 12));
          popover.style.left = `${left}px`;
          popover.style.top = `${Math.max(54, Math.round(rect.bottom + 8))}px`;
        }
      }
    }
    if (!activeInteraction && windowsState.length > 0) {
      clampAllWindowsToViewport(true);
    }
  });
}

export function bindFloatingEvents(snapshot: ManagerSnapshot): void {
  ensureGlobalListenersOnce();

  const topbarBtn = document.querySelector<HTMLButtonElement>("#topbar-floating-btn");
  topbarBtn?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const rect = topbarBtn.getBoundingClientRect();
    menuAnchorRect = { left: rect.left, right: rect.right, bottom: rect.bottom };
    menuOpen = !menuOpen;
    refreshFloatingWorkbenchInPlace();
    workbenchHost?.syncDesktopOverlay();
  });

  const layer = document.querySelector<HTMLElement>("#floating-workbench-layer");
  if (layer) {
    bindFloatingLayerInternal(layer, snapshot);
  }
}

/* ============================================================
   Standalone Detached Floating Window Mode (?floating=status|notes)
   ============================================================ */

function applyStandaloneThemeFromStorage(): void {
  let mode: ThemeMode = "system";
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") {
      mode = raw;
    }
    const appRaw = localStorage.getItem("maam_appearance_v1");
    if (appRaw) {
      const parsed = JSON.parse(appRaw) as { reduceMotion?: boolean; performanceMode?: boolean };
      document.documentElement.dataset.reduceMotion = parsed?.reduceMotion ? "true" : "false";
      document.documentElement.dataset.perfMode = parsed?.performanceMode ? "true" : "false";
    }
  } catch {
    // ignore storage errors
  }
  const prefersDark =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  const effective = mode === "system" ? (prefersDark ? "dark" : "light") : mode;
  document.documentElement.dataset.theme = effective;
}

export async function mountStandaloneFloatingPanel(rawPanelId: string): Promise<void> {
  const panelId = rawPanelId.trim();
  const root = document.getElementById("app");
  applyStandaloneThemeFromStorage();

  const markMounted = () => {
    (window as unknown as { __maamAppMounted?: boolean }).__maamAppMounted = true;
  };

  if (!root) {
    markMounted();
    return;
  }

  const def = DETACH_WHITELIST.has(panelId) ? panelRegistry.get(panelId) : undefined;
  if (!def) {
    document.title = t("Rainbow · 浮窗");
    root.innerHTML = `
      <div class="fl-standalone-shell">
        <div class="fl-empty-state">
          <div class="fl-empty-icon">${ICON_FLOATING}</div>
          <div class="fl-empty-title">${tHtml("不支持的独立浮窗面板")}</div>
          <div class="fl-empty-desc">${tHtml("仅支持状态总览（status）与笔记本（notes）面板。")}</div>
        </div>
      </div>
    `;
    markMounted();
    return;
  }

  document.title = `${t("Rainbow")} · ${t(def.title)}`;

  let currentSnapshot: ManagerSnapshot | null = null;
  let toastText = "";
  let toastIsError = false;
  let toastTimer: number | null = null;
  let unlistenState: UnlistenFn | null = null;
  const instanceId = `standalone-${panelId}`;

  const showStandaloneToast = (msg: string, isError = false) => {
    toastText = msg;
    toastIsError = isError;
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
    }
    const existing = root.querySelector<HTMLElement>("#fl-standalone-toast");
    if (existing) {
      existing.textContent = msg;
      existing.classList.toggle("is-error", isError);
      existing.style.display = "block";
    } else {
      const div = document.createElement("div");
      div.id = "fl-standalone-toast";
      div.className = `fl-standalone-toast${isError ? " is-error" : ""}`;
      div.textContent = msg;
      root.appendChild(div);
    }
    toastTimer = window.setTimeout(() => {
      toastTimer = null;
      toastText = "";
      const el = root.querySelector<HTMLElement>("#fl-standalone-toast");
      if (el) el.remove();
    }, 2400);
  };

  const renderStandalone = () => {
    if (!currentSnapshot) return;
    const prevBody = root.querySelector<HTMLElement>("#fl-standalone-body");
    const savedScroll = prevBody ? prevBody.scrollTop : 0;
    const activeEl = document.activeElement;
    const hadSearchFocus =
      activeEl instanceof HTMLInputElement && activeEl.dataset.flNotesSearch === "1";
    const selStart = hadSearchFocus ? activeEl.selectionStart : null;
    const selEnd = hadSearchFocus ? activeEl.selectionEnd : null;

    const ctx: FloatingPanelContext = {
      snapshot: currentSnapshot,
      instanceId,
      standalone: true,
      switchAccount: async (providerId: ProviderId, uuid: string) => {
        try {
          const nextSnap = await invoke<ManagerSnapshot>("switch_account", {
            providerId,
            uuid,
          });
          if (
            nextSnap &&
            (!currentSnapshot ||
              typeof nextSnap.stateVersion !== "number" ||
              typeof currentSnapshot.stateVersion !== "number" ||
              nextSnap.stateVersion >= currentSnapshot.stateVersion)
          ) {
            currentSnapshot = nextSnap;
          }
          renderStandalone();
          showStandaloneToast(t("已同步切换主窗口账号"));
        } catch (err) {
          showStandaloneToast(tBackend(String(err)), true);
        }
      },
      showNotice: (msg: string) => showStandaloneToast(msg, false),
      refreshPanel: () => renderStandalone(),
    };

    root.innerHTML = `
      <div class="fl-standalone-shell">
        <header class="fl-standalone-header">
          <div class="fl-standalone-title-wrap">
            <span class="fl-win-icon">${def.icon || ICON_FLOATING}</span>
            <span class="fl-standalone-title">${escapeHtml(t(def.title))}</span>
          </div>
          <span class="fl-standalone-live" title="${tHtml("与主窗口实时同步")}">
            <span class="fl-standalone-live-dot" aria-hidden="true"></span>
            <span>${tHtml("实时同步")}</span>
          </span>
        </header>
        <main id="fl-standalone-body" class="fl-standalone-body">
          ${def.render(ctx)}
        </main>
        ${
          toastText
            ? `<div id="fl-standalone-toast" class="fl-standalone-toast ${toastIsError ? "is-error" : ""}">${escapeHtml(toastText)}</div>`
            : ""
        }
      </div>
    `;

    const bodyEl = root.querySelector<HTMLElement>("#fl-standalone-body");
    if (bodyEl) {
      attachAvatarFallbackHandler(bodyEl);
      bodyEl.scrollTop = savedScroll;
      def.bindEvents?.(bodyEl, ctx);
      if (hadSearchFocus) {
        const searchInput = bodyEl.querySelector<HTMLInputElement>("[data-fl-notes-search]");
        if (searchInput) {
          searchInput.focus({ preventScroll: true });
          if (selStart !== null && selEnd !== null) {
            try {
              searchInput.setSelectionRange(selStart, selEnd);
            } catch {
              // ignore selection errors
            }
          }
        }
      }
    }
  };

  // Sync theme & language dynamically when changed in main window or OS.
  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  const onThemeChange = () => applyStandaloneThemeFromStorage();
  darkQuery.addEventListener("change", onThemeChange);
  window.addEventListener("storage", (ev) => {
    if (ev.key === THEME_STORAGE_KEY || ev.key === "maam_appearance_v1") {
      applyStandaloneThemeFromStorage();
    } else if (ev.key === LANGUAGE_STORAGE_KEY && (ev.newValue === "zh-CN" || ev.newValue === "en")) {
      setLanguage(ev.newValue);
      document.title = `${t("Rainbow")} · ${t(def.title)}`;
      renderStandalone();
    }
  });

  try {
    currentSnapshot = await invoke<ManagerSnapshot>("get_manager_state");
    document.documentElement.dataset.platform = currentSnapshot.platform;
    renderStandalone();
    markMounted();
  } catch (err) {
    root.innerHTML = `
      <div class="fl-standalone-shell">
        <div class="fl-empty-state">
          <div class="fl-empty-icon">${ICON_FLOATING}</div>
          <div class="fl-empty-title">${tHtml("无法连接主窗口状态")}</div>
          <div class="fl-empty-desc">${escapeHtml(tBackend(String(err)))}</div>
        </div>
      </div>
    `;
    markMounted();
    return;
  }

  try {
    unlistenState = await listen<ManagerSnapshot>("manager-state-changed", (event) => {
      const nextSnap = event.payload;
      if (!nextSnap) return;
      if (
        currentSnapshot &&
        typeof nextSnap.stateVersion === "number" &&
        typeof currentSnapshot.stateVersion === "number" &&
        nextSnap.stateVersion < currentSnapshot.stateVersion
      ) {
        return;
      }
      currentSnapshot = nextSnap;
      renderStandalone();
    });
  } catch {
    // non-fatal; initial state already loaded
  }

  window.addEventListener("beforeunload", () => {
    darkQuery.removeEventListener("change", onThemeChange);
    if (unlistenState) {
      unlistenState();
      unlistenState = null;
    }
  });
}
