import { escapeHtml, t, tHtml } from "./i18n";

export type MatrixPresenceState = "online" | "low" | "limited" | "offline" | "unknown";
export type MatrixQuotaTone = "normal" | "extra" | "low" | "limited";
export type MatrixStatusFilter = "all" | "available" | "issue" | "unread";
export type MatrixSortMode = "smart" | "quota" | "name" | "platform";
export type MatrixViewMode = "grid" | "graph";
export type MatrixDensity = "comfortable" | "compact";

export interface MatrixProviderItem {
  id: string;
  name: string;
  shortName: string;
  /** Pre-rendered provider logo HTML produced by main.ts renderProviderLogo */
  logoHtml: string;
  isCustom?: boolean;
  unsupported?: boolean;
}

export interface MatrixQuotaInfo {
  tone: MatrixQuotaTone;
  /** Legacy used-% from host; matrix bar prefers {@link MatrixAccountItem.remainingPercent} */
  barPct: number | null;
  wideText: string;
  narrowText: string;
  resetText: string;
  title: string;
}

export interface MatrixAlertBadge {
  kind: "cookie" | "proxy" | "error";
  tone: "warn" | "critical";
  text: string;
  tooltip: string;
}

export interface MatrixAccountItem {
  providerId: string;
  uuid: string;
  alias: string;
  providerName: string;
  providerShortName: string;
  providerLogoHtml: string;
  avatarUrl?: string;
  avatarText: string;
  presenceState: MatrixPresenceState;
  presenceLabel: string;
  resetText: string;
  quota: MatrixQuotaInfo | null;
  /** Remaining quota estimate 0..100 for display/sorting, -1 when offline, null when unknown */
  remainingPercent: number | null;
  /** Availability rank from main.ts scoreAccountAvailability */
  availabilityTier: number;
  availabilityScore: number;
  unread: number;
  active: boolean;
  warm: boolean;
  lightweight: boolean;
  /** Short proxy/pool label shown subtly when configured */
  proxyLabel: string;
  /** Extended proxy search string (pool name / route / proxyUrl) */
  proxySearchText: string;
  alerts: MatrixAlertBadge[];
}

export interface MatrixExternalItem {
  id: string;
  kind: "openai_api" | "local_cli";
  name: string;
  subtitle: string;
  badgeText: string;
  locationText: string;
  remoteOffline?: boolean;
  unread: number;
  active: boolean;
}

export interface MatrixSnapshotInput {
  providers: MatrixProviderItem[];
  accounts: MatrixAccountItem[];
  externals: MatrixExternalItem[];
  refreshingQuota: boolean;
}

export interface MatrixBindCallbacks {
  onOpenAccount: (providerId: string, uuid: string) => void | Promise<void>;
  onOpenExternal: (extId: string) => void | Promise<void>;
  onRefreshQuota: () => void | Promise<void>;
}

const EXTERNAL_GROUP_ID = "__external__";
const GRAPH_DRAG_THRESHOLD_PX = 6;
const GRAPH_MIN_SCALE = 0.35;
const GRAPH_MAX_SCALE = 2.2;

// Module-level UI state persisted across main.ts full-page render() rebuilds
let searchQuery = "";
let platformFilter = "all";
let statusFilter: MatrixStatusFilter = "all";
let sortMode: MatrixSortMode = "smart";
let viewMode: MatrixViewMode = "grid";
let density: MatrixDensity = "comfortable";

let savedScrollTop = 0;
let localRefreshingQuota = false;
let lastInput: MatrixSnapshotInput | null = null;
let lastCallbacks: MatrixBindCallbacks | null = null;
let animGeneration = 1;
let renderedAnimGeneration = 0;
let isSearchComposing = false;

interface GraphTransformState {
  x: number;
  y: number;
  scale: number;
  layoutSig: string;
  userMoved: boolean;
}

let graphTransform: GraphTransformState = {
  x: 0,
  y: 0,
  scale: 1,
  layoutSig: "",
  userMoved: false,
};

let suppressGraphClickUntil = 0;
let bindAbortController: AbortController | null = null;
let graphResizeObserver: ResizeObserver | null = null;

// Static SVG icons
const SVG_MATRIX_MARK = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><circle cx="17.5" cy="17.5" r="3.5"/></svg>`;
const SVG_REFRESH = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>`;
const SVG_SEARCH = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`;
const SVG_GRID = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.8"/><rect x="14" y="3" width="7" height="7" rx="1.8"/><rect x="3" y="14" width="7" height="7" rx="1.8"/><rect x="14" y="14" width="7" height="7" rx="1.8"/></svg>`;
const SVG_GRAPH = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><circle cx="5" cy="6" r="2"/><circle cx="19" cy="6" r="2"/><circle cx="5" cy="18" r="2"/><circle cx="19" cy="18" r="2"/><line x1="9.6" y1="10.2" x2="6.6" y2="7.4"/><line x1="14.4" y1="10.2" x2="17.4" y2="7.4"/><line x1="9.6" y1="13.8" x2="6.6" y2="16.6"/><line x1="14.4" y1="13.8" x2="17.4" y2="16.6"/></svg>`;
const SVG_WARM = `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 10-12h-7l0-8Z"/></svg>`;
const SVG_ALERT = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
const SVG_PROXY = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="3.6" y1="9" x2="20.4" y2="9"/><line x1="3.6" y1="15" x2="20.4" y2="15"/><path d="M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18"/></svg>`;
const SVG_EXT_HUB = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>`;
const SVG_ZOOM_IN = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`;
const SVG_ZOOM_OUT = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>`;
const SVG_FIT = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/** Bar fill width = remaining quota % (0 when limited / depleted). */
function resolveQuotaBarFillPct(acc: MatrixAccountItem): number | null {
  if (acc.remainingPercent !== null && acc.remainingPercent >= 0) {
    return clamp(acc.remainingPercent, 0, 100);
  }
  if (!acc.quota || acc.quota.barPct === null) return null;
  const used = clamp(acc.quota.barPct, 0, 100);
  const copy = `${acc.quota.wideText} ${acc.quota.narrowText}`;
  if (/剩余|left|remaining/i.test(copy) && !/已用|used\s/i.test(copy)) {
    return used;
  }
  return clamp(100 - used, 0, 100);
}

function wrapMatrixScrollShell(inner: string): string {
  return `<div class="matrix-scroll-shell"><div class="matrix-scroll-body">${inner}</div></div>`;
}

function syncMatrixScrollFade(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>(".matrix-scroll-shell").forEach((shell) => {
    const body = shell.querySelector<HTMLElement>(".matrix-scroll-body");
    if (!body) return;
    const scrollable = body.scrollHeight > body.clientHeight + 2;
    shell.classList.toggle("is-scrollable", scrollable);
    const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 2;
    shell.classList.toggle("has-more-below", scrollable && !atBottom);
  });
}

function accountHasCriticalAlert(acc: MatrixAccountItem): boolean {
  return acc.alerts.some((a) => a.tone === "critical");
}

function accountHasIssue(acc: MatrixAccountItem): boolean {
  return (
    acc.presenceState === "offline" ||
    acc.presenceState === "limited" ||
    acc.presenceState === "low" ||
    acc.alerts.length > 0
  );
}

function externalHasIssue(ext: MatrixExternalItem): boolean {
  return Boolean(ext.remoteOffline);
}

function smartPriorityOfAccount(acc: MatrixAccountItem): number {
  if (acc.unread > 0) return 0;
  if (acc.presenceState === "offline" || accountHasCriticalAlert(acc)) return 1;
  if (acc.presenceState === "limited") return 2;
  if (acc.presenceState === "low" || acc.alerts.length > 0) return 3;
  if (acc.presenceState === "online") return 4;
  return 5;
}

function smartPriorityOfExternal(ext: MatrixExternalItem): number {
  if (ext.unread > 0) return 0;
  if (ext.remoteOffline) return 1;
  return 4;
}

function compareAccounts(a: MatrixAccountItem, b: MatrixAccountItem, mode: MatrixSortMode): number {
  if (mode === "smart") {
    const pa = smartPriorityOfAccount(a);
    const pb = smartPriorityOfAccount(b);
    if (pa !== pb) return pa - pb;
    if (pa === 0 && a.unread !== b.unread) return b.unread - a.unread;
    if (pa === 4) {
      if (b.availabilityTier !== a.availabilityTier) return b.availabilityTier - a.availabilityTier;
      if (b.availabilityScore !== a.availabilityScore) return b.availabilityScore - a.availabilityScore;
      if (a.active !== b.active) return a.active ? -1 : 1;
      if (a.warm !== b.warm) return a.warm ? -1 : 1;
    }
    return a.alias.localeCompare(b.alias, "zh-CN");
  }
  if (mode === "quota") {
    if (b.availabilityTier !== a.availabilityTier) return b.availabilityTier - a.availabilityTier;
    if (b.availabilityScore !== a.availabilityScore) return b.availabilityScore - a.availabilityScore;
    const ra = a.remainingPercent ?? -0.5;
    const rb = b.remainingPercent ?? -0.5;
    if (rb !== ra) return rb - ra;
    return a.alias.localeCompare(b.alias, "zh-CN");
  }
  if (mode === "name") {
    const cmp = a.alias.localeCompare(b.alias, "zh-CN");
    if (cmp !== 0) return cmp;
    return a.providerName.localeCompare(b.providerName, "zh-CN");
  }
  // platform
  const pCmp = a.providerName.localeCompare(b.providerName, "zh-CN");
  if (pCmp !== 0) return pCmp;
  return a.alias.localeCompare(b.alias, "zh-CN");
}

function compareExternals(a: MatrixExternalItem, b: MatrixExternalItem, mode: MatrixSortMode): number {
  if (mode === "smart") {
    const pa = smartPriorityOfExternal(a);
    const pb = smartPriorityOfExternal(b);
    if (pa !== pb) return pa - pb;
    if (a.unread !== b.unread) return b.unread - a.unread;
    if (a.active !== b.active) return a.active ? -1 : 1;
  } else if (mode === "quota") {
    if (Boolean(a.remoteOffline) !== Boolean(b.remoteOffline)) {
      return a.remoteOffline ? 1 : -1;
    }
  }
  return a.name.localeCompare(b.name, "zh-CN");
}

interface MatrixStats {
  total: number;
  available: number;
  low: number;
  limited: number;
  offline: number;
  unreadTotal: number;
  issueCount: number;
  unreadNodeCount: number;
}

function computeMatrixStats(input: MatrixSnapshotInput): MatrixStats {
  let available = 0;
  let low = 0;
  let limited = 0;
  let offline = 0;
  let unreadTotal = 0;
  let issueCount = 0;
  let unreadNodeCount = 0;

  for (const acc of input.accounts) {
    if (acc.presenceState === "online") available += 1;
    else if (acc.presenceState === "low") low += 1;
    else if (acc.presenceState === "limited") limited += 1;
    else if (acc.presenceState === "offline") offline += 1;
    if (accountHasIssue(acc)) issueCount += 1;
    if (acc.unread > 0) {
      unreadTotal += acc.unread;
      unreadNodeCount += 1;
    }
  }

  for (const ext of input.externals) {
    if (ext.remoteOffline) {
      offline += 1;
      issueCount += 1;
    } else {
      available += 1;
    }
    if (ext.unread > 0) {
      unreadTotal += ext.unread;
      unreadNodeCount += 1;
    }
  }

  return {
    total: input.accounts.length + input.externals.length,
    available,
    low,
    limited,
    offline,
    unreadTotal,
    issueCount,
    unreadNodeCount,
  };
}

function resolveEffectivePlatformFilter(input: MatrixSnapshotInput): string {
  if (platformFilter === "all") return "all";
  if (platformFilter === EXTERNAL_GROUP_ID) {
    return input.externals.length > 0 ? EXTERNAL_GROUP_ID : "all";
  }
  return input.providers.some((p) => p.id === platformFilter) ? platformFilter : "all";
}

function matchesSearchAccount(acc: MatrixAccountItem, q: string): boolean {
  if (!q) return true;
  return (
    acc.alias.toLowerCase().includes(q) ||
    acc.providerName.toLowerCase().includes(q) ||
    acc.providerShortName.toLowerCase().includes(q) ||
    acc.providerId.toLowerCase().includes(q) ||
    acc.proxyLabel.toLowerCase().includes(q) ||
    acc.proxySearchText.toLowerCase().includes(q) ||
    acc.presenceLabel.toLowerCase().includes(q)
  );
}

function matchesSearchExternal(ext: MatrixExternalItem, q: string): boolean {
  if (!q) return true;
  const kindKeyword = ext.kind === "openai_api" ? "openai api" : "local cli";
  return (
    ext.name.toLowerCase().includes(q) ||
    ext.subtitle.toLowerCase().includes(q) ||
    ext.badgeText.toLowerCase().includes(q) ||
    ext.locationText.toLowerCase().includes(q) ||
    kindKeyword.includes(q)
  );
}

function matchesStatusAccount(acc: MatrixAccountItem, filter: MatrixStatusFilter): boolean {
  if (filter === "all") return true;
  if (filter === "available") return acc.presenceState === "online";
  if (filter === "issue") return accountHasIssue(acc);
  return acc.unread > 0;
}

function matchesStatusExternal(ext: MatrixExternalItem, filter: MatrixStatusFilter): boolean {
  if (filter === "all") return true;
  if (filter === "available") return !ext.remoteOffline;
  if (filter === "issue") return externalHasIssue(ext);
  return ext.unread > 0;
}

interface ProviderGroupModel {
  kind: "provider";
  id: string;
  name: string;
  shortName: string;
  logoHtml: string;
  orderIndex: number;
  totalInProvider: number;
  availableCount: number;
  issueCount: number;
  unreadSum: number;
  accounts: MatrixAccountItem[];
}

interface ExternalGroupModel {
  kind: "external";
  id: typeof EXTERNAL_GROUP_ID;
  name: string;
  shortName: string;
  orderIndex: number;
  totalInGroup: number;
  availableCount: number;
  issueCount: number;
  unreadSum: number;
  externals: MatrixExternalItem[];
}

type MatrixGroupModel = ProviderGroupModel | ExternalGroupModel;

function buildFilteredGroups(input: MatrixSnapshotInput): {
  groups: MatrixGroupModel[];
  visibleCount: number;
  effectivePlatform: string;
} {
  const effectivePlatform = resolveEffectivePlatformFilter(input);
  const q = searchQuery.trim().toLowerCase();

  const allByProvider = new Map<string, MatrixAccountItem[]>();
  for (const acc of input.accounts) {
    const arr = allByProvider.get(acc.providerId);
    if (arr) arr.push(acc);
    else allByProvider.set(acc.providerId, [acc]);
  }

  const providerGroups: ProviderGroupModel[] = [];
  input.providers.forEach((prov, idx) => {
    if (effectivePlatform !== "all" && effectivePlatform !== prov.id) return;
    const rawAccs = allByProvider.get(prov.id) ?? [];
    const matched = rawAccs.filter(
      (acc) => matchesSearchAccount(acc, q) && matchesStatusAccount(acc, statusFilter)
    );
    if (matched.length === 0) return;
    matched.sort((a, b) => compareAccounts(a, b, sortMode));

    let availableCount = 0;
    let issueCount = 0;
    let unreadSum = 0;
    for (const acc of matched) {
      if (acc.presenceState === "online") availableCount += 1;
      if (accountHasIssue(acc)) issueCount += 1;
      unreadSum += acc.unread;
    }

    providerGroups.push({
      kind: "provider",
      id: prov.id,
      name: prov.name,
      shortName: prov.shortName,
      logoHtml: prov.logoHtml,
      orderIndex: idx,
      totalInProvider: rawAccs.length,
      availableCount,
      issueCount,
      unreadSum,
      accounts: matched,
    });
  });

  // Sort provider groups deterministically based on active sortMode
  providerGroups.sort((ga, gb) => {
    if (sortMode === "platform") {
      return ga.name.localeCompare(gb.name, "zh-CN");
    }
    if (sortMode === "name") {
      const fa = ga.accounts[0]?.alias ?? ga.name;
      const fb = gb.accounts[0]?.alias ?? gb.name;
      const cmp = fa.localeCompare(fb, "zh-CN");
      return cmp !== 0 ? cmp : ga.orderIndex - gb.orderIndex;
    }
    if (sortMode === "quota") {
      const ta = ga.accounts[0];
      const tb = gb.accounts[0];
      if (ta && tb) {
        const cmp = compareAccounts(ta, tb, "quota");
        if (cmp !== 0) return cmp;
      }
      return ga.orderIndex - gb.orderIndex;
    }
    // smart: groups with unread or urgent issues float ahead, otherwise keep user's provider order
    const ra = ga.accounts[0] ? smartPriorityOfAccount(ga.accounts[0]) : 9;
    const rb = gb.accounts[0] ? smartPriorityOfAccount(gb.accounts[0]) : 9;
    const gaUrgent = ra <= 2 ? ra : 9;
    const gbUrgent = rb <= 2 ? rb : 9;
    if (gaUrgent !== gbUrgent) return gaUrgent - gbUrgent;
    if (ga.unreadSum !== gb.unreadSum) return gb.unreadSum - ga.unreadSum;
    return ga.orderIndex - gb.orderIndex;
  });

  const groups: MatrixGroupModel[] = [...providerGroups];

  if (effectivePlatform === "all" || effectivePlatform === EXTERNAL_GROUP_ID) {
    const matchedExts = input.externals.filter(
      (ext) => matchesSearchExternal(ext, q) && matchesStatusExternal(ext, statusFilter)
    );
    if (matchedExts.length > 0) {
      matchedExts.sort((a, b) => compareExternals(a, b, sortMode));
      let availableCount = 0;
      let issueCount = 0;
      let unreadSum = 0;
      for (const ext of matchedExts) {
        if (ext.remoteOffline) issueCount += 1;
        else availableCount += 1;
        unreadSum += ext.unread;
      }
      groups.push({
        kind: "external",
        id: EXTERNAL_GROUP_ID,
        name: t("外部智能体 · API / CLI"),
        shortName: "API / CLI",
        orderIndex: input.providers.length + 1,
        totalInGroup: input.externals.length,
        availableCount,
        issueCount,
        unreadSum,
        externals: matchedExts,
      });
    }
  }

  let visibleCount = 0;
  for (const g of groups) {
    visibleCount += g.kind === "provider" ? g.accounts.length : g.externals.length;
  }

  return { groups, visibleCount, effectivePlatform };
}

function hasActiveFilters(effectivePlatform: string): boolean {
  return (
    searchQuery.trim().length > 0 ||
    effectivePlatform !== "all" ||
    statusFilter !== "all"
  );
}

function renderUnreadBadge(unread: number, cls = "matrix-unread-badge"): string {
  if (unread <= 0) return "";
  return `<span class="${cls}" aria-label="${escapeHtml(t("未读"))} ${unread}">${unread > 99 ? "99+" : unread}</span>`;
}

function renderHeaderHtml(input: MatrixSnapshotInput, stats: MatrixStats): string {
  const isRefreshing = input.refreshingQuota;
  const activeProvidersCount =
    input.providers.filter((p) => input.accounts.some((a) => a.providerId === p.id)).length +
    (input.externals.length > 0 ? 1 : 0);

  return `
    <header class="matrix-header">
      <div class="matrix-header-top">
        <div class="matrix-title-group">
          <div class="matrix-title-icon">${SVG_MATRIX_MARK}</div>
          <div class="matrix-title-text">
            <h1 class="matrix-title">${tHtml("账号矩阵")}</h1>
            <p class="matrix-subtitle">${tHtml("共 {0} 个节点 · {1} 个平台", stats.total, activeProvidersCount)}</p>
          </div>
        </div>
        <div class="matrix-header-actions">
          <button
            id="matrix-refresh-quota-btn"
            class="matrix-refresh-btn ${isRefreshing ? "is-refreshing" : ""}"
            type="button"
            title="${tHtml("刷新全平台可用额度")}"
            ${isRefreshing ? "disabled aria-busy=\"true\"" : ""}
          >
            <span class="matrix-refresh-icon">${SVG_REFRESH}</span>
            <span>${isRefreshing ? tHtml("刷新中...") : tHtml("刷额度")}</span>
          </button>
        </div>
      </div>
      <div class="matrix-stats-bar" role="region" aria-label="${tHtml("账号矩阵")}">
        <button class="matrix-stat-pill tone-total ${statusFilter === "all" ? "is-selected" : ""}" data-matrix-stat-filter="all" type="button">
          <span class="matrix-stat-label">${tHtml("总数")}</span>
          <strong class="matrix-stat-val">${stats.total}</strong>
        </button>
        <button class="matrix-stat-pill tone-online ${statusFilter === "available" ? "is-selected" : ""}" data-matrix-stat-filter="available" type="button">
          <span class="matrix-stat-dot online" aria-hidden="true"></span>
          <span class="matrix-stat-label">${tHtml("可用")}</span>
          <strong class="matrix-stat-val">${stats.available}</strong>
        </button>
        <button class="matrix-stat-pill tone-low ${stats.low > 0 ? "has-count" : ""}" data-matrix-stat-filter="issue" type="button">
          <span class="matrix-stat-dot low" aria-hidden="true"></span>
          <span class="matrix-stat-label">${tHtml("偏低")}</span>
          <strong class="matrix-stat-val">${stats.low}</strong>
        </button>
        <button class="matrix-stat-pill tone-limited ${stats.limited > 0 ? "has-count" : ""}" data-matrix-stat-filter="issue" type="button">
          <span class="matrix-stat-dot limited" aria-hidden="true"></span>
          <span class="matrix-stat-label">${tHtml("已限额")}</span>
          <strong class="matrix-stat-val">${stats.limited}</strong>
        </button>
        <button class="matrix-stat-pill tone-offline ${stats.offline > 0 ? "has-count" : ""}" data-matrix-stat-filter="issue" type="button">
          <span class="matrix-stat-dot offline" aria-hidden="true"></span>
          <span class="matrix-stat-label">${tHtml("需重登")}</span>
          <strong class="matrix-stat-val">${stats.offline}</strong>
        </button>
        <button class="matrix-stat-pill tone-unread ${stats.unreadTotal > 0 ? "has-count" : ""} ${statusFilter === "unread" ? "is-selected" : ""}" data-matrix-stat-filter="unread" type="button">
          <span class="matrix-stat-dot unread" aria-hidden="true"></span>
          <span class="matrix-stat-label">${tHtml("未读合计")}</span>
          <strong class="matrix-stat-val">${stats.unreadTotal > 999 ? "999+" : stats.unreadTotal}</strong>
        </button>
      </div>
    </header>
  `;
}

function renderToolbarHtml(
  input: MatrixSnapshotInput,
  stats: MatrixStats,
  effectivePlatform: string,
  visibleCount: number
): string {
  const countByProvider = new Map<string, number>();
  for (const acc of input.accounts) {
    countByProvider.set(acc.providerId, (countByProvider.get(acc.providerId) ?? 0) + 1);
  }

  const platformPillsHtml = [
    `<button class="matrix-plat-pill ${effectivePlatform === "all" ? "active" : ""}" data-matrix-platform="all" type="button" aria-pressed="${effectivePlatform === "all"}">
      <span class="matrix-plat-pill-label">${tHtml("全部")}</span>
      <span class="matrix-plat-pill-count">${stats.total}</span>
    </button>`,
    ...input.providers
      .filter((p) => !p.isCustom || (countByProvider.get(p.id) ?? 0) > 0)
      .map((p) => {
        const cnt = countByProvider.get(p.id) ?? 0;
        const active = effectivePlatform === p.id;
        return `
          <button class="matrix-plat-pill ${active ? "active" : ""} ${cnt === 0 ? "is-zero" : ""}" data-matrix-platform="${escapeHtml(p.id)}" type="button" aria-pressed="${active}">
            <span class="matrix-plat-pill-logo">${p.logoHtml}</span>
            <span class="matrix-plat-pill-label">${escapeHtml(p.shortName)}</span>
            <span class="matrix-plat-pill-count">${cnt}</span>
          </button>
        `;
      }),
    ...(input.externals.length > 0
      ? [
          `<button class="matrix-plat-pill ${effectivePlatform === EXTERNAL_GROUP_ID ? "active" : ""}" data-matrix-platform="${EXTERNAL_GROUP_ID}" type="button" aria-pressed="${effectivePlatform === EXTERNAL_GROUP_ID}">
            <span class="matrix-plat-pill-ext-icon" aria-hidden="true">${SVG_EXT_HUB}</span>
            <span class="matrix-plat-pill-label">API / CLI</span>
            <span class="matrix-plat-pill-count">${input.externals.length}</span>
          </button>`,
        ]
      : []),
  ].join("");

  const filtered = hasActiveFilters(effectivePlatform);

  return `
    <div class="matrix-toolbar">
      <div class="matrix-toolbar-row">
        <div class="matrix-search-box">
          <span class="matrix-search-icon">${SVG_SEARCH}</span>
          <input
            id="matrix-search-input"
            class="matrix-search-input"
            type="text"
            value="${escapeHtml(searchQuery)}"
            placeholder="${tHtml("搜索别名、平台或代理…")}"
            autocomplete="off"
            spellcheck="false"
          />
          <button
            id="matrix-search-clear-btn"
            class="matrix-search-clear ${searchQuery ? "" : "is-hidden"}"
            type="button"
            title="${tHtml("清除搜索")}"
            aria-label="${tHtml("清除搜索")}"
          >×</button>
        </div>

        <div class="matrix-seg-group" role="group" aria-label="${tHtml("筛选状态")}">
          <button class="matrix-seg-btn ${statusFilter === "all" ? "active" : ""}" data-matrix-status="all" type="button" aria-pressed="${statusFilter === "all"}">${tHtml("全部")}</button>
          <button class="matrix-seg-btn ${statusFilter === "available" ? "active" : ""}" data-matrix-status="available" type="button" aria-pressed="${statusFilter === "available"}">${tHtml("可用")}</button>
          <button class="matrix-seg-btn ${statusFilter === "issue" ? "active" : ""}" data-matrix-status="issue" type="button" aria-pressed="${statusFilter === "issue"}">${tHtml("异常")}${stats.issueCount > 0 ? `<span class="matrix-seg-count warn">${stats.issueCount}</span>` : ""}</button>
          <button class="matrix-seg-btn ${statusFilter === "unread" ? "active" : ""}" data-matrix-status="unread" type="button" aria-pressed="${statusFilter === "unread"}">${tHtml("未读")}${stats.unreadNodeCount > 0 ? `<span class="matrix-seg-count unread">${stats.unreadNodeCount}</span>` : ""}</button>
        </div>

        <div class="matrix-toolbar-spacer"></div>

        <div class="matrix-control-cluster">
          <label class="matrix-sort-wrap" title="${tHtml("排序方式")}">
            <span class="matrix-sort-caption">${tHtml("排序方式")}</span>
            <select id="matrix-sort-select" class="matrix-sort-select" aria-label="${tHtml("排序方式")}">
              <option value="smart" ${sortMode === "smart" ? "selected" : ""}>${tHtml("智能排序")}</option>
              <option value="quota" ${sortMode === "quota" ? "selected" : ""}>${tHtml("额度剩余")}</option>
              <option value="name" ${sortMode === "name" ? "selected" : ""}>${tHtml("名称")}</option>
              <option value="platform" ${sortMode === "platform" ? "selected" : ""}>${tHtml("平台")}</option>
            </select>
          </label>

          <div class="matrix-seg-group" role="group" aria-label="${tHtml("视图切换")}">
            <button class="matrix-seg-btn ${viewMode === "grid" ? "active" : ""}" data-matrix-view="grid" type="button" aria-pressed="${viewMode === "grid"}">
              ${SVG_GRID}<span>${tHtml("网格")}</span>
            </button>
            <button class="matrix-seg-btn ${viewMode === "graph" ? "active" : ""}" data-matrix-view="graph" type="button" aria-pressed="${viewMode === "graph"}">
              ${SVG_GRAPH}<span>${tHtml("关系图")}</span>
            </button>
          </div>

          <div class="matrix-seg-group" role="group" aria-label="${tHtml("卡片密度")}">
            <button class="matrix-seg-btn ${density === "comfortable" ? "active" : ""}" data-matrix-density="comfortable" type="button" aria-pressed="${density === "comfortable"}">${tHtml("舒适")}</button>
            <button class="matrix-seg-btn ${density === "compact" ? "active" : ""}" data-matrix-density="compact" type="button" aria-pressed="${density === "compact"}">${tHtml("紧凑")}</button>
          </div>
        </div>
      </div>

      <div class="matrix-platform-row" role="group" aria-label="${tHtml("平台筛选")}">
        <div class="matrix-platform-pills">
          ${platformPillsHtml}
        </div>
        <div class="matrix-filter-meta" id="matrix-filter-meta">
          ${renderFilterMetaHtml(stats.total, visibleCount, filtered)}
        </div>
      </div>
    </div>
  `;
}

function renderFilterMetaHtml(total: number, visibleCount: number, filtered: boolean): string {
  if (!filtered) return "";
  return `
    <span class="matrix-filter-summary">${tHtml("已显示 {0} / {1} 个节点", visibleCount, total)}</span>
    <button class="matrix-reset-link" data-matrix-reset-filters="1" type="button">${tHtml("重置筛选")}</button>
  `;
}

function renderEmptyStateHtml(totalNodes: number): string {
  if (totalNodes === 0) {
    return `
      <div class="matrix-empty-state">
        <div class="matrix-empty-orb" aria-hidden="true">${SVG_MATRIX_MARK}</div>
        <div class="matrix-empty-title">${tHtml("暂无账号入驻矩阵")}</div>
        <div class="matrix-empty-desc">${tHtml("请先在通讯录中添加 AI 平台账号或接入 API / CLI 智能体。")}</div>
      </div>
    `;
  }
  return `
    <div class="matrix-empty-state">
      <div class="matrix-empty-orb" aria-hidden="true">${SVG_SEARCH}</div>
      <div class="matrix-empty-title">${tHtml("没有符合条件的账号")}</div>
      <div class="matrix-empty-desc">${tHtml("试试更换搜索关键词或切换平台与状态筛选条件。")}</div>
      <button class="matrix-empty-reset-btn" data-matrix-reset-filters="1" type="button">${tHtml("清空筛选条件")}</button>
    </div>
  `;
}

function renderAccountCardHtml(acc: MatrixAccountItem, animIdx: number, animateIn: boolean): string {
  const statusTitle = acc.resetText
    ? `${acc.presenceLabel} · ${acc.resetText}`
    : acc.presenceLabel;
  const openLabel = t("点击打开「{0}」会话", acc.alias);

  const avatarContent = acc.avatarUrl
    ? `<img src="${escapeHtml(acc.avatarUrl)}" alt="" class="wx-avatar-img matrix-avatar-img" draggable="false" data-avatar-fallback="${escapeHtml(acc.avatarText)}" />`
    : `<span class="matrix-avatar-fallback">${escapeHtml(acc.avatarText)}</span>`;

  const quotaBarPct = resolveQuotaBarFillPct(acc);
  const quotaHtml = acc.quota
    ? `
      <div class="matrix-card-quota tone-${acc.quota.tone}" title="${escapeHtml(acc.quota.title)}">
        ${
          quotaBarPct !== null
            ? `<div class="matrix-quota-track"><div class="matrix-quota-fill tone-${acc.quota.tone}" style="width:${quotaBarPct}%"></div></div>`
            : ""
        }
        <div class="matrix-quota-meta">
          <span class="matrix-quota-text">${escapeHtml(acc.quota.wideText)}</span>
          ${acc.quota.resetText ? `<span class="matrix-quota-reset">${escapeHtml(acc.quota.resetText)}</span>` : ""}
        </div>
      </div>
    `
    : "";

  const hasProxyAlert = acc.alerts.some((a) => a.kind === "proxy");
  const alertPills = acc.alerts
    .map(
      (al) =>
        `<span class="matrix-alert-chip tone-${al.tone}" title="${escapeHtml(al.tooltip)}">${SVG_ALERT}<span>${escapeHtml(al.text)}</span></span>`
    )
    .join("");
  const proxyChip =
    acc.proxyLabel && !hasProxyAlert
      ? `<span class="matrix-proxy-chip" title="${escapeHtml(acc.proxySearchText || acc.proxyLabel)}">${SVG_PROXY}<span>${escapeHtml(acc.proxyLabel)}</span></span>`
      : "";
  const footHtml =
    alertPills || proxyChip
      ? `<div class="matrix-card-foot">${alertPills}${proxyChip}</div>`
      : "";

  return `
    <button
      class="matrix-card state-${acc.presenceState} ${acc.active ? "is-active" : ""} ${acc.warm ? "is-warm" : ""} ${animateIn ? "is-entering" : ""}"
      style="--card-idx:${Math.min(animIdx, 14)}"
      data-matrix-open-provider="${escapeHtml(acc.providerId)}"
      data-matrix-open-uuid="${escapeHtml(acc.uuid)}"
      type="button"
      aria-label="${escapeHtml(openLabel)}"
    >
      <div class="matrix-card-head">
        <div class="matrix-avatar ${acc.avatarUrl ? "has-photo" : ""} state-${acc.presenceState}">
          ${avatarContent}
          <span class="matrix-status-dot ${acc.presenceState}" title="${escapeHtml(statusTitle)}" aria-hidden="true"></span>
          ${renderUnreadBadge(acc.unread)}
        </div>
        <div class="matrix-card-ident">
          <div class="matrix-card-name-row">
            <span class="matrix-card-name" title="${escapeHtml(acc.alias)}">${escapeHtml(acc.alias)}</span>
            ${acc.active ? `<span class="matrix-active-chip">${tHtml("当前")}</span>` : ""}
          </div>
          <div class="matrix-card-tags">
            <span class="matrix-provider-tag">${escapeHtml(acc.providerShortName)}</span>
            <span class="matrix-presence-tag state-${acc.presenceState}" title="${escapeHtml(statusTitle)}">${escapeHtml(acc.presenceLabel)}</span>
            ${acc.warm ? `<span class="matrix-warm-chip" title="${tHtml("后台预热保活中")}">${SVG_WARM}<span>${tHtml("热态")}</span></span>` : ""}
          </div>
        </div>
      </div>
      ${quotaHtml}
      ${footHtml}
    </button>
  `;
}

function renderExternalCardHtml(ext: MatrixExternalItem, animIdx: number, animateIn: boolean): string {
  const presenceState: MatrixPresenceState = ext.remoteOffline ? "offline" : "online";
  const presenceLabel = ext.remoteOffline ? t("离线") : t("在线可聊");
  const openLabel = t("点击打开「{0}」会话", ext.name);
  const avatarGlyph = ext.kind === "openai_api" ? "API" : "&gt;_";

  return `
    <button
      class="matrix-card is-external state-${presenceState} ${ext.active ? "is-active" : ""} ${animateIn ? "is-entering" : ""}"
      style="--card-idx:${Math.min(animIdx, 14)}"
      data-matrix-open-ext="${escapeHtml(ext.id)}"
      type="button"
      aria-label="${escapeHtml(openLabel)}"
    >
      <div class="matrix-card-head">
        <div class="matrix-avatar is-ext-avatar kind-${ext.kind} state-${presenceState}">
          <span class="matrix-ext-glyph">${avatarGlyph}</span>
          <span class="matrix-status-dot ${presenceState}" title="${escapeHtml(presenceLabel)}" aria-hidden="true"></span>
          ${renderUnreadBadge(ext.unread)}
        </div>
        <div class="matrix-card-ident">
          <div class="matrix-card-name-row">
            <span class="matrix-card-name" title="${escapeHtml(ext.name)}">${escapeHtml(ext.name)}</span>
            ${ext.active ? `<span class="matrix-active-chip">${tHtml("当前")}</span>` : ""}
          </div>
          <div class="matrix-card-tags">
            <span class="matrix-provider-tag is-ext">${escapeHtml(ext.badgeText)}</span>
            <span class="matrix-presence-tag state-${presenceState}">${escapeHtml(presenceLabel)}</span>
          </div>
        </div>
      </div>
      ${
        ext.subtitle || ext.locationText
          ? `<div class="matrix-ext-meta">
               ${ext.subtitle ? `<span class="matrix-ext-sub" title="${escapeHtml(ext.subtitle)}">${escapeHtml(ext.subtitle)}</span>` : ""}
               ${ext.locationText ? `<span class="matrix-proxy-chip">${escapeHtml(ext.locationText)}</span>` : ""}
             </div>`
          : ""
      }
    </button>
  `;
}

function renderGridViewHtml(groups: MatrixGroupModel[], totalNodes: number, animateIn: boolean): string {
  if (groups.length === 0) {
    return wrapMatrixScrollShell(renderEmptyStateHtml(totalNodes));
  }

  let cardIdx = 0;
  const sectionsHtml = groups
    .map((group) => {
      if (group.kind === "provider") {
        const cardsHtml = group.accounts
          .map((acc) => renderAccountCardHtml(acc, cardIdx++, animateIn))
          .join("");
        return `
          <section class="matrix-group" data-matrix-group="${escapeHtml(group.id)}">
            <div class="matrix-group-head">
              <div class="matrix-group-title-wrap">
                <span class="matrix-group-logo">${group.logoHtml}</span>
                <h2 class="matrix-group-name">${escapeHtml(group.name)}</h2>
                <span class="matrix-group-count">${tHtml("{0} 个账号", group.accounts.length)}</span>
              </div>
              <div class="matrix-group-badges">
                <span class="matrix-group-avail ${group.availableCount > 0 ? "has-avail" : ""}">
                  <i class="matrix-group-avail-dot" aria-hidden="true"></i>
                  ${tHtml("{0} 可用", group.availableCount)}
                </span>
              </div>
            </div>
            <div class="matrix-card-grid">
              ${cardsHtml}
            </div>
          </section>
        `;
      }

      const extCardsHtml = group.externals
        .map((ext) => renderExternalCardHtml(ext, cardIdx++, animateIn))
        .join("");
      return `
        <section class="matrix-group is-external-group" data-matrix-group="${EXTERNAL_GROUP_ID}">
          <div class="matrix-group-head">
            <div class="matrix-group-title-wrap">
              <span class="matrix-group-logo is-ext-logo">${SVG_EXT_HUB}</span>
              <h2 class="matrix-group-name">${escapeHtml(group.name)}</h2>
              <span class="matrix-group-count">${tHtml("{0} 个成员", group.externals.length)}</span>
            </div>
            <div class="matrix-group-badges">
              <span class="matrix-group-avail ${group.availableCount > 0 ? "has-avail" : ""}">
                <i class="matrix-group-avail-dot" aria-hidden="true"></i>
                ${tHtml("{0} 可用", group.availableCount)}
              </span>
            </div>
          </div>
          <div class="matrix-card-grid">
            ${extCardsHtml}
          </div>
        </section>
      `;
    })
    .join("");

  return wrapMatrixScrollShell(sectionsHtml);
}

// ---------- Deterministic Hub-and-Spoke Graph Layout ----------

interface GraphMemberLayout {
  edgeId: string;
  x: number;
  y: number;
  kind: "account" | "external";
  account?: MatrixAccountItem;
  external?: MatrixExternalItem;
  presenceState: MatrixPresenceState;
  active: boolean;
}

interface GraphClusterLayout {
  id: string;
  kind: "provider" | "external";
  name: string;
  shortName: string;
  logoHtml: string;
  totalCount: number;
  availableCount: number;
  cx: number;
  cy: number;
  orbitRadii: number[];
  members: GraphMemberLayout[];
}

interface GraphLayoutResult {
  clusters: GraphClusterLayout[];
  width: number;
  height: number;
  layoutSig: string;
}

function computeDeterministicGraphLayout(
  groups: MatrixGroupModel[],
  curDensity: MatrixDensity
): GraphLayoutResult {
  const isCompact = curDensity === "compact";
  const minRadius = isCompact ? 112 : 132;
  const slotArc = isCompact ? 104 : 124;
  const ringStep = isCompact ? 112 : 132;
  const firstRingMax = 10;
  const nodeHalfW = isCompact ? 54 : 64;
  const nodeTopPad = isCompact ? 34 : 40;
  const nodeBottomPad = isCompact ? 56 : 64;
  const hubPad = isCompact ? 58 : 66;
  const clusterGapX = isCompact ? 46 : 64;
  const clusterGapY = isCompact ? 48 : 64;
  const worldPad = 56;

  interface LocalCluster {
    group: MatrixGroupModel;
    orbitRadii: number[];
    localMembers: Array<{
      dx: number;
      dy: number;
      kind: "account" | "external";
      account?: MatrixAccountItem;
      external?: MatrixExternalItem;
      presenceState: MatrixPresenceState;
      active: boolean;
      edgeId: string;
    }>;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    width: number;
    height: number;
  }

  const localClusters: LocalCluster[] = groups.map((group) => {
    const items: Array<{
      kind: "account" | "external";
      account?: MatrixAccountItem;
      external?: MatrixExternalItem;
      presenceState: MatrixPresenceState;
      active: boolean;
      edgeId: string;
    }> =
      group.kind === "provider"
        ? group.accounts.map((acc) => ({
            kind: "account" as const,
            account: acc,
            presenceState: acc.presenceState,
            active: acc.active,
            edgeId: `acc:${acc.providerId}:${acc.uuid}`,
          }))
        : group.externals.map((ext) => ({
            kind: "external" as const,
            external: ext,
            presenceState: ext.remoteOffline ? ("offline" as const) : ("online" as const),
            active: ext.active,
            edgeId: `ext:${ext.id}`,
          }));

    const n = items.length;
    const orbitRadii: number[] = [];
    const localMembers: LocalCluster["localMembers"] = [];

    if (n === 1) {
      const r = isCompact ? 104 : 120;
      orbitRadii.push(r);
      localMembers.push({ ...items[0], dx: r, dy: 0 });
    } else if (n === 2) {
      const r = isCompact ? 108 : 126;
      orbitRadii.push(r);
      localMembers.push({ ...items[0], dx: -r, dy: 0 });
      localMembers.push({ ...items[1], dx: r, dy: 0 });
    } else if (n <= firstRingMax) {
      const r = Math.max(minRadius, (n * slotArc) / (2 * Math.PI));
      orbitRadii.push(r);
      for (let i = 0; i < n; i += 1) {
        const angle = -Math.PI / 2 + (2 * Math.PI * i) / n;
        localMembers.push({
          ...items[i],
          dx: Math.cos(angle) * r,
          dy: Math.sin(angle) * r,
        });
      }
    } else {
      // Multi-ring deterministic concentric layout for dense platforms
      let cursor = 0;
      let ringIdx = 0;
      let currentR = Math.max(minRadius, (8 * slotArc) / (2 * Math.PI));
      while (cursor < n) {
        const remaining = n - cursor;
        const maxOnRing = Math.max(
          ringIdx === 0 ? 8 : 10,
          Math.floor((2 * Math.PI * currentR) / slotArc)
        );
        const countOnRing = ringIdx === 0 ? Math.min(remaining, Math.min(10, maxOnRing)) : Math.min(remaining, maxOnRing);
        const effectiveR = Math.max(currentR, (countOnRing * slotArc) / (2 * Math.PI));
        orbitRadii.push(effectiveR);
        const angleOffset = ringIdx % 2 === 1 ? Math.PI / countOnRing : 0;
        for (let i = 0; i < countOnRing; i += 1) {
          const angle = -Math.PI / 2 + angleOffset + (2 * Math.PI * i) / countOnRing;
          localMembers.push({
            ...items[cursor + i],
            dx: Math.cos(angle) * effectiveR,
            dy: Math.sin(angle) * effectiveR,
          });
        }
        cursor += countOnRing;
        ringIdx += 1;
        currentR = effectiveR + ringStep;
      }
    }

    let minX = -hubPad;
    let maxX = hubPad;
    let minY = -hubPad;
    let maxY = hubPad + 16;
    for (const m of localMembers) {
      minX = Math.min(minX, m.dx - nodeHalfW);
      maxX = Math.max(maxX, m.dx + nodeHalfW);
      minY = Math.min(minY, m.dy - nodeTopPad);
      maxY = Math.max(maxY, m.dy + nodeBottomPad);
    }

    return {
      group,
      orbitRadii,
      localMembers,
      minX,
      maxX,
      minY,
      maxY,
      width: maxX - minX,
      height: maxY - minY,
    };
  });

  const k = localClusters.length;
  const cols =
    k <= 2 ? Math.max(1, k) : k <= 4 ? 2 : k <= 9 ? 3 : Math.ceil(Math.sqrt(k));

  const rows: LocalCluster[][] = [];
  for (let i = 0; i < k; i += cols) {
    rows.push(localClusters.slice(i, i + cols));
  }

  const rowWidths = rows.map(
    (row) =>
      row.reduce((sum, c) => sum + c.width, 0) + Math.max(0, row.length - 1) * clusterGapX
  );
  const rowHeights = rows.map((row) =>
    row.reduce((mx, c) => Math.max(mx, c.height), 0)
  );
  const maxRowWidth = rowWidths.reduce((mx, w) => Math.max(mx, w), 0);
  const totalHeight =
    rowHeights.reduce((sum, h) => sum + h, 0) + Math.max(0, rows.length - 1) * clusterGapY;

  const clusters: GraphClusterLayout[] = [];
  let curY = worldPad;
  rows.forEach((row, rIdx) => {
    const rw = rowWidths[rIdx];
    const rh = rowHeights[rIdx];
    let curX = worldPad + (maxRowWidth - rw) / 2;
    for (const lc of row) {
      const cx = curX - lc.minX;
      const cy = curY + (rh - lc.height) / 2 - lc.minY;
      const group = lc.group;
      clusters.push({
        id: group.id,
        kind: group.kind,
        name: group.name,
        shortName: group.shortName,
        logoHtml: group.kind === "provider" ? group.logoHtml : SVG_EXT_HUB,
        totalCount: group.kind === "provider" ? group.accounts.length : group.externals.length,
        availableCount: group.availableCount,
        cx,
        cy,
        orbitRadii: lc.orbitRadii,
        members: lc.localMembers.map((m) => ({
          edgeId: m.edgeId,
          x: cx + m.dx,
          y: cy + m.dy,
          kind: m.kind,
          account: m.account,
          external: m.external,
          presenceState: m.presenceState,
          active: m.active,
        })),
      });
      curX += lc.width + clusterGapX;
    }
    curY += rh + clusterGapY;
  });

  const width = Math.max(320, Math.round(maxRowWidth + worldPad * 2));
  const height = Math.max(260, Math.round(totalHeight + worldPad * 2));
  const layoutSig = `${curDensity}|${clusters.map((c) => `${c.id}:${c.members.length}`).join(",")}`;

  return { clusters, width, height, layoutSig };
}

function shortGraphQuotaCaption(acc: MatrixAccountItem): { text: string; tone: string } {
  if (acc.presenceState === "offline") {
    return { text: acc.presenceLabel, tone: "offline" };
  }
  if (acc.quota) {
    return { text: acc.quota.narrowText || acc.quota.wideText, tone: acc.quota.tone };
  }
  return { text: acc.presenceLabel, tone: acc.presenceState };
}

function renderGraphViewHtml(groups: MatrixGroupModel[], totalNodes: number): string {
  if (groups.length === 0) {
    return `<div class="matrix-scroll-body">${renderEmptyStateHtml(totalNodes)}</div>`;
  }

  const layout = computeDeterministicGraphLayout(groups, density);

  const svgOrbits: string[] = [];
  const svgEdges: string[] = [];
  const hubHtmlList: string[] = [];
  const memberHtmlList: string[] = [];

  for (const cluster of layout.clusters) {
    for (const r of cluster.orbitRadii) {
      svgOrbits.push(
        `<circle class="matrix-graph-orbit" cx="${cluster.cx.toFixed(1)}" cy="${cluster.cy.toFixed(1)}" r="${r.toFixed(1)}" />`
      );
    }

    hubHtmlList.push(`
      <div
        class="matrix-ghub ${cluster.kind === "external" ? "is-external" : ""}"
        style="left:${cluster.cx.toFixed(1)}px;top:${cluster.cy.toFixed(1)}px"
        title="${escapeHtml(`${cluster.name} · ${t("{0} 可用", cluster.availableCount)} / ${cluster.totalCount}`)}"
      >
        <div class="matrix-ghub-disc">
          ${cluster.logoHtml}
        </div>
        <div class="matrix-ghub-label">
          <span class="matrix-ghub-name">${escapeHtml(cluster.shortName)}</span>
          <span class="matrix-ghub-count">${cluster.availableCount}/${cluster.totalCount}</span>
        </div>
      </div>
    `);

    for (const m of cluster.members) {
      const edgeCls = `matrix-graph-edge state-${m.presenceState}${m.active ? " is-active" : ""}`;
      svgEdges.push(
        `<line class="${edgeCls}" data-edge-id="${escapeHtml(m.edgeId)}" x1="${cluster.cx.toFixed(1)}" y1="${cluster.cy.toFixed(1)}" x2="${m.x.toFixed(1)}" y2="${m.y.toFixed(1)}" />`
      );

      if (m.kind === "account" && m.account) {
        const acc = m.account;
        const caption = shortGraphQuotaCaption(acc);
        const avatarInner = acc.avatarUrl
          ? `<img src="${escapeHtml(acc.avatarUrl)}" alt="" class="wx-avatar-img matrix-gnode-img" draggable="false" data-avatar-fallback="${escapeHtml(acc.avatarText)}" />`
          : `<span class="matrix-gnode-fallback">${escapeHtml(acc.avatarText)}</span>`;
        const openLabel = t("点击打开「{0}」会话", acc.alias);
        const tipParts = [
          `${acc.alias} (${acc.providerShortName})`,
          acc.presenceLabel,
          acc.quota?.title ?? "",
          ...acc.alerts.map((a) => a.text),
        ].filter(Boolean);

        memberHtmlList.push(`
          <button
            class="matrix-gnode state-${acc.presenceState} ${acc.active ? "is-active" : ""} ${acc.warm ? "is-warm" : ""}"
            style="left:${m.x.toFixed(1)}px;top:${m.y.toFixed(1)}px"
            data-matrix-open-provider="${escapeHtml(acc.providerId)}"
            data-matrix-open-uuid="${escapeHtml(acc.uuid)}"
            data-edge-id="${escapeHtml(m.edgeId)}"
            type="button"
            title="${escapeHtml(tipParts.join(" · "))}"
            aria-label="${escapeHtml(openLabel)}"
          >
            <span class="matrix-gnode-circle ${acc.avatarUrl ? "has-photo" : ""} state-${acc.presenceState}">
              ${avatarInner}
              <span class="matrix-status-dot ${acc.presenceState}" aria-hidden="true"></span>
              ${renderUnreadBadge(acc.unread, "matrix-unread-badge is-graph")}
              ${acc.warm ? `<span class="matrix-gnode-warm-dot" title="${tHtml("后台预热保活中")}" aria-hidden="true"></span>` : ""}
            </span>
            <span class="matrix-gnode-name">${escapeHtml(acc.alias)}</span>
            <span class="matrix-gnode-quota tone-${escapeHtml(caption.tone)}">${escapeHtml(caption.text)}</span>
          </button>
        `);
      } else if (m.kind === "external" && m.external) {
        const ext = m.external;
        const pState: MatrixPresenceState = ext.remoteOffline ? "offline" : "online";
        const glyph = ext.kind === "openai_api" ? "API" : "&gt;_";
        const openLabel = t("点击打开「{0}」会话", ext.name);
        const capText = ext.remoteOffline ? t("离线") : ext.badgeText;

        memberHtmlList.push(`
          <button
            class="matrix-gnode is-external state-${pState} ${ext.active ? "is-active" : ""}"
            style="left:${m.x.toFixed(1)}px;top:${m.y.toFixed(1)}px"
            data-matrix-open-ext="${escapeHtml(ext.id)}"
            data-edge-id="${escapeHtml(m.edgeId)}"
            type="button"
            title="${escapeHtml([ext.name, ext.badgeText, ext.subtitle].filter(Boolean).join(" · "))}"
            aria-label="${escapeHtml(openLabel)}"
          >
            <span class="matrix-gnode-circle is-ext kind-${ext.kind} state-${pState}">
              <span class="matrix-ext-glyph is-graph">${glyph}</span>
              <span class="matrix-status-dot ${pState}" aria-hidden="true"></span>
              ${renderUnreadBadge(ext.unread, "matrix-unread-badge is-graph")}
            </span>
            <span class="matrix-gnode-name">${escapeHtml(ext.name)}</span>
            <span class="matrix-gnode-quota tone-${pState}">${escapeHtml(capText)}</span>
          </button>
        `);
      }
    }
  }

  const initialTransformStyle =
    graphTransform.layoutSig === layout.layoutSig && graphTransform.userMoved
      ? `transform:translate3d(${graphTransform.x.toFixed(1)}px,${graphTransform.y.toFixed(1)}px,0) scale(${graphTransform.scale.toFixed(4)})`
      : "";

  const zoomPct = Math.round(graphTransform.scale * 100);

  return `
    <div
      class="matrix-graph-stage"
      data-graph-width="${layout.width}"
      data-graph-height="${layout.height}"
      data-graph-sig="${escapeHtml(layout.layoutSig)}"
    >
      <div class="matrix-graph-viewport" id="matrix-graph-viewport">
        <div
          class="matrix-graph-world"
          id="matrix-graph-world"
          style="width:${layout.width}px;height:${layout.height}px;${initialTransformStyle}"
        >
          <svg
            class="matrix-graph-svg"
            width="${layout.width}"
            height="${layout.height}"
            viewBox="0 0 ${layout.width} ${layout.height}"
            aria-hidden="true"
          >
            <g class="matrix-graph-orbits">${svgOrbits.join("")}</g>
            <g class="matrix-graph-edges">${svgEdges.join("")}</g>
          </svg>
          <div class="matrix-graph-nodes">
            ${hubHtmlList.join("")}
            ${memberHtmlList.join("")}
          </div>
        </div>
      </div>

      <div class="matrix-graph-hint" aria-hidden="true">
        ${tHtml("拖动画布平移 · 滚轮缩放 · 双击复位 · 点击节点进入会话")}
      </div>

      <div class="matrix-graph-controls" role="group" aria-label="${tHtml("视图切换")}">
        <button class="matrix-graph-ctrl-btn" data-matrix-zoom="out" type="button" title="${tHtml("缩小")}" aria-label="${tHtml("缩小")}">${SVG_ZOOM_OUT}</button>
        <button class="matrix-graph-ctrl-pct" id="matrix-graph-zoom-pct" data-matrix-zoom="reset" type="button" title="${tHtml("复位视图")}">${zoomPct}%</button>
        <button class="matrix-graph-ctrl-btn" data-matrix-zoom="in" type="button" title="${tHtml("放大")}" aria-label="${tHtml("放大")}">${SVG_ZOOM_IN}</button>
        <span class="matrix-graph-ctrl-sep" aria-hidden="true"></span>
        <button class="matrix-graph-ctrl-btn" data-matrix-zoom="reset" type="button" title="${tHtml("适应画布")}" aria-label="${tHtml("适应画布")}">${SVG_FIT}</button>
      </div>
    </div>
  `;
}

function renderBodyHtml(input: MatrixSnapshotInput, animateIn: boolean): {
  html: string;
  visibleCount: number;
  effectivePlatform: string;
  totalNodes: number;
} {
  const { groups, visibleCount, effectivePlatform } = buildFilteredGroups(input);
  const totalNodes = input.accounts.length + input.externals.length;
  const html =
    viewMode === "graph"
      ? renderGraphViewHtml(groups, totalNodes)
      : renderGridViewHtml(groups, totalNodes, animateIn);
  return { html, visibleCount, effectivePlatform, totalNodes };
}

export function renderMatrixHtml(input: MatrixSnapshotInput): string {
  lastInput = input;
  const stats = computeMatrixStats(input);
  const animateIn = renderedAnimGeneration !== animGeneration;
  renderedAnimGeneration = animGeneration;
  const { html: bodyHtml, visibleCount, effectivePlatform } = renderBodyHtml(input, animateIn);

  return `
    <section class="matrix-wrap is-${density} view-${viewMode}" id="matrix-root" aria-label="${tHtml("账号矩阵")}">
      ${renderHeaderHtml(input, stats)}
      ${renderToolbarHtml(input, stats, effectivePlatform, visibleCount)}
      <div class="matrix-body-slot" id="matrix-body-slot">
        ${bodyHtml}
      </div>
    </section>
  `;
}

function applyGraphTransformDom(
  worldEl: HTMLElement | null,
  pctEl: HTMLElement | null,
  smooth = false
): void {
  if (!worldEl) return;
  if (smooth) {
    worldEl.classList.add("is-smooth-reset");
    window.setTimeout(() => {
      worldEl.classList.remove("is-smooth-reset");
    }, 240);
  }
  worldEl.style.transform = `translate3d(${graphTransform.x.toFixed(1)}px,${graphTransform.y.toFixed(1)}px,0) scale(${graphTransform.scale.toFixed(4)})`;
  if (pctEl) {
    pctEl.textContent = `${Math.round(graphTransform.scale * 100)}%`;
  }
}

function fitGraphToViewport(
  viewportEl: HTMLElement,
  worldEl: HTMLElement,
  pctEl: HTMLElement | null,
  worldW: number,
  worldH: number,
  layoutSig: string,
  smooth = false
): void {
  const vw = viewportEl.clientWidth;
  const vh = viewportEl.clientHeight;
  if (vw <= 40 || vh <= 40) return;
  const padX = 40;
  const padY = 48;
  const availW = Math.max(120, vw - padX * 2);
  const availH = Math.max(120, vh - padY * 2);
  const fitScale = clamp(
    Math.min(availW / Math.max(1, worldW), availH / Math.max(1, worldH)),
    0.4,
    1.06
  );
  graphTransform = {
    x: (vw - worldW * fitScale) / 2,
    y: (vh - worldH * fitScale) / 2,
    scale: fitScale,
    layoutSig,
    userMoved: false,
  };
  applyGraphTransformDom(worldEl, pctEl, smooth);
}

function patchBodyOnly(animateIn: boolean): void {
  if (!lastInput || !lastCallbacks) return;
  const rootEl = document.getElementById("matrix-root");
  const bodySlot = document.getElementById("matrix-body-slot");
  if (!rootEl || !bodySlot) return;

  if (animateIn) {
    animGeneration += 1;
    renderedAnimGeneration = animGeneration;
  }

  const prevScroll = bodySlot.querySelector<HTMLElement>(".matrix-scroll-body");
  if (prevScroll) {
    savedScrollTop = prevScroll.scrollTop;
  }

  const { html, visibleCount, effectivePlatform, totalNodes } = renderBodyHtml(lastInput, animateIn);
  bodySlot.innerHTML = html;
  syncMatrixScrollFade(bodySlot);

  const filterMeta = document.getElementById("matrix-filter-meta");
  if (filterMeta) {
    filterMeta.innerHTML = renderFilterMetaHtml(
      totalNodes,
      visibleCount,
      hasActiveFilters(effectivePlatform)
    );
  }
  const clearBtn = document.getElementById("matrix-search-clear-btn");
  clearBtn?.classList.toggle("is-hidden", !searchQuery);

  bindMatrixEvents(lastCallbacks);
}

function rerenderMatrixInPlace(animateIn = true): void {
  if (!lastInput || !lastCallbacks) return;
  const rootEl = document.getElementById("matrix-root");
  if (!rootEl) return;

  const prevScroll = rootEl.querySelector<HTMLElement>(".matrix-scroll-body");
  if (prevScroll) {
    savedScrollTop = prevScroll.scrollTop;
  }

  if (animateIn) {
    animGeneration += 1;
  }

  const focused = document.activeElement;
  const shouldRestoreSearch =
    focused instanceof HTMLInputElement && focused.id === "matrix-search-input";
  const selStart = shouldRestoreSearch ? focused.selectionStart : null;
  const selEnd = shouldRestoreSearch ? focused.selectionEnd : null;

  const tpl = document.createElement("template");
  tpl.innerHTML = renderMatrixHtml(lastInput).trim();
  const nextEl = tpl.content.firstElementChild;
  if (!nextEl) return;
  rootEl.replaceWith(nextEl);

  if (shouldRestoreSearch) {
    const nextInput = document.getElementById("matrix-search-input") as HTMLInputElement | null;
    if (nextInput) {
      nextInput.focus({ preventScroll: true });
      try {
        nextInput.setSelectionRange(selStart, selEnd);
      } catch {
      }
    }
  }

  bindMatrixEvents(lastCallbacks);
}

function resetAllFilters(): void {
  searchQuery = "";
  platformFilter = "all";
  statusFilter = "all";
  savedScrollTop = 0;
  graphTransform.userMoved = false;
  rerenderMatrixInPlace(true);
}

export function disposeMatrixEvents(): void {
  const wasActive = bindAbortController !== null;
  if (bindAbortController) {
    bindAbortController.abort();
    bindAbortController = null;
  }
  if (graphResizeObserver) {
    graphResizeObserver.disconnect();
    graphResizeObserver = null;
  }
  if (wasActive) {
    // Re-trigger subtle entrance stagger next time user enters the matrix tab
    animGeneration += 1;
  }
}

export function bindMatrixEvents(callbacks: MatrixBindCallbacks): void {
  lastCallbacks = callbacks;

  // Idempotent teardown of previous listeners & observers without bumping entrance anim
  if (bindAbortController) {
    bindAbortController.abort();
    bindAbortController = null;
  }
  if (graphResizeObserver) {
    graphResizeObserver.disconnect();
    graphResizeObserver = null;
  }

  const rootEl = document.getElementById("matrix-root");
  if (!rootEl) return;

  const ac = new AbortController();
  bindAbortController = ac;
  const { signal } = ac;

  // Restore grid scroll position across main.ts full renders
  const scrollBody = rootEl.querySelector<HTMLElement>(".matrix-scroll-body");
  if (scrollBody) {
    if (savedScrollTop > 0) {
      scrollBody.scrollTop = savedScrollTop;
    }
    scrollBody.addEventListener(
      "scroll",
      () => {
        savedScrollTop = scrollBody.scrollTop;
        syncMatrixScrollFade(rootEl);
      },
      { passive: true, signal }
    );
    const shell = scrollBody.closest<HTMLElement>(".matrix-scroll-shell");
    if (shell && typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => syncMatrixScrollFade(rootEl));
      ro.observe(scrollBody);
      ro.observe(shell);
      signal.addEventListener("abort", () => ro.disconnect(), { once: true });
    }
    requestAnimationFrame(() => syncMatrixScrollFade(rootEl));
  }

  // Refresh quota button
  const refreshBtn = rootEl.querySelector<HTMLButtonElement>("#matrix-refresh-quota-btn");
  refreshBtn?.addEventListener(
    "click",
    async () => {
      if (localRefreshingQuota || lastInput?.refreshingQuota) return;
      localRefreshingQuota = true;
      refreshBtn.disabled = true;
      refreshBtn.classList.add("is-refreshing");
      try {
        await callbacks.onRefreshQuota();
      } finally {
        localRefreshingQuota = false;
        if (refreshBtn.isConnected && !lastInput?.refreshingQuota) {
          refreshBtn.disabled = false;
          refreshBtn.classList.remove("is-refreshing");
        }
      }
    },
    { signal }
  );

  // Stats pills quick status filter
  rootEl.querySelectorAll<HTMLButtonElement>("[data-matrix-stat-filter]").forEach((btn) => {
    btn.addEventListener(
      "click",
      () => {
        const next = btn.dataset.matrixStatFilter as MatrixStatusFilter | undefined;
        if (!next) return;
        statusFilter = statusFilter === next && next !== "all" ? "all" : next;
        savedScrollTop = 0;
        graphTransform.userMoved = false;
        rerenderMatrixInPlace(true);
      },
      { signal }
    );
  });

  // Search input (patch body in-place to preserve Chinese IME composition & focus)
  const searchInput = rootEl.querySelector<HTMLInputElement>("#matrix-search-input");
  if (searchInput) {
    searchInput.addEventListener(
      "compositionstart",
      () => {
        isSearchComposing = true;
      },
      { signal }
    );
    searchInput.addEventListener(
      "compositionend",
      () => {
        isSearchComposing = false;
        searchQuery = searchInput.value;
        savedScrollTop = 0;
        graphTransform.userMoved = false;
        patchBodyOnly(false);
      },
      { signal }
    );
    searchInput.addEventListener(
      "input",
      () => {
        searchQuery = searchInput.value;
        if (isSearchComposing) return;
        savedScrollTop = 0;
        graphTransform.userMoved = false;
        patchBodyOnly(false);
      },
      { signal }
    );
    searchInput.addEventListener(
      "keydown",
      (ev) => {
        if (ev.key === "Escape" && searchQuery) {
          ev.preventDefault();
          ev.stopPropagation();
          searchQuery = "";
          searchInput.value = "";
          savedScrollTop = 0;
          graphTransform.userMoved = false;
          patchBodyOnly(false);
        }
      },
      { signal }
    );
  }

  // Search clear button
  rootEl.querySelector<HTMLButtonElement>("#matrix-search-clear-btn")?.addEventListener(
    "click",
    () => {
      searchQuery = "";
      const inp = document.getElementById("matrix-search-input") as HTMLInputElement | null;
      if (inp) {
        inp.value = "";
        inp.focus();
      }
      savedScrollTop = 0;
      graphTransform.userMoved = false;
      patchBodyOnly(false);
    },
    { signal }
  );

  // Platform filter pills
  rootEl.querySelectorAll<HTMLButtonElement>("[data-matrix-platform]").forEach((btn) => {
    btn.addEventListener(
      "click",
      () => {
        const next = btn.dataset.matrixPlatform ?? "all";
        if (platformFilter === next) return;
        platformFilter = next;
        savedScrollTop = 0;
        graphTransform.userMoved = false;
        rerenderMatrixInPlace(true);
      },
      { signal }
    );
  });

  // Status filter pills
  rootEl.querySelectorAll<HTMLButtonElement>("[data-matrix-status]").forEach((btn) => {
    btn.addEventListener(
      "click",
      () => {
        const next = btn.dataset.matrixStatus as MatrixStatusFilter | undefined;
        if (!next || statusFilter === next) return;
        statusFilter = next;
        savedScrollTop = 0;
        graphTransform.userMoved = false;
        rerenderMatrixInPlace(true);
      },
      { signal }
    );
  });

  // Sort select
  rootEl.querySelector<HTMLSelectElement>("#matrix-sort-select")?.addEventListener(
    "change",
    (ev) => {
      const next = (ev.currentTarget as HTMLSelectElement).value as MatrixSortMode;
      if (next === "smart" || next === "quota" || next === "name" || next === "platform") {
        sortMode = next;
        savedScrollTop = 0;
        rerenderMatrixInPlace(true);
      }
    },
    { signal }
  );

  // View mode switch (grid / graph)
  rootEl.querySelectorAll<HTMLButtonElement>("[data-matrix-view]").forEach((btn) => {
    btn.addEventListener(
      "click",
      () => {
        const next = btn.dataset.matrixView as MatrixViewMode | undefined;
        if (!next || viewMode === next) return;
        viewMode = next;
        if (next === "graph") {
          graphTransform.userMoved = false;
        }
        rerenderMatrixInPlace(true);
      },
      { signal }
    );
  });

  // Density switch (comfortable / compact)
  rootEl.querySelectorAll<HTMLButtonElement>("[data-matrix-density]").forEach((btn) => {
    btn.addEventListener(
      "click",
      () => {
        const next = btn.dataset.matrixDensity as MatrixDensity | undefined;
        if (!next || density === next) return;
        density = next;
        graphTransform.userMoved = false;
        rerenderMatrixInPlace(false);
      },
      { signal }
    );
  });

  // Reset filters triggers (toolbar & empty state)
  rootEl.querySelectorAll<HTMLButtonElement>("[data-matrix-reset-filters]").forEach((btn) => {
    btn.addEventListener("click", resetAllFilters, { signal });
  });

  // Open account cards / graph nodes
  rootEl.querySelectorAll<HTMLElement>("[data-matrix-open-provider][data-matrix-open-uuid]").forEach((el) => {
    el.addEventListener(
      "click",
      () => {
        if (el.classList.contains("matrix-gnode") && performance.now() < suppressGraphClickUntil) {
          return;
        }
        const providerId = el.dataset.matrixOpenProvider;
        const uuid = el.dataset.matrixOpenUuid;
        if (!providerId || !uuid) return;
        void callbacks.onOpenAccount(providerId, uuid);
      },
      { signal }
    );
  });

  // Open external agent cards / graph nodes
  rootEl.querySelectorAll<HTMLElement>("[data-matrix-open-ext]").forEach((el) => {
    el.addEventListener(
      "click",
      () => {
        if (el.classList.contains("matrix-gnode") && performance.now() < suppressGraphClickUntil) {
          return;
        }
        const extId = el.dataset.matrixOpenExt;
        if (!extId) return;
        void callbacks.onOpenExternal(extId);
      },
      { signal }
    );
  });

  // Graph view interactions (pan, zoom, double-click reset, edge hover highlight)
  const graphStage = rootEl.querySelector<HTMLElement>(".matrix-graph-stage");
  const viewportEl = rootEl.querySelector<HTMLElement>("#matrix-graph-viewport");
  const worldEl = rootEl.querySelector<HTMLElement>("#matrix-graph-world");
  const pctEl = rootEl.querySelector<HTMLElement>("#matrix-graph-zoom-pct");

  if (graphStage && viewportEl && worldEl) {
    const worldW = Number(graphStage.dataset.graphWidth || "800");
    const worldH = Number(graphStage.dataset.graphHeight || "500");
    const layoutSig = graphStage.dataset.graphSig || "";

    const ensureInitialFit = () => {
      if (!viewportEl.isConnected || !worldEl.isConnected) return;
      if (!graphTransform.userMoved || graphTransform.layoutSig !== layoutSig) {
        fitGraphToViewport(viewportEl, worldEl, pctEl, worldW, worldH, layoutSig, false);
      } else {
        applyGraphTransformDom(worldEl, pctEl, false);
      }
    };

    ensureInitialFit();
    requestAnimationFrame(ensureInitialFit);

    if (typeof ResizeObserver !== "undefined") {
      graphResizeObserver = new ResizeObserver(() => {
        if (!graphTransform.userMoved) {
          fitGraphToViewport(viewportEl, worldEl, pctEl, worldW, worldH, layoutSig, false);
        }
      });
      graphResizeObserver.observe(viewportEl);
    }

    // Hovering a graph node highlights its honest hub-to-account spoke line
    worldEl.querySelectorAll<HTMLElement>(".matrix-gnode[data-edge-id]").forEach((nodeEl) => {
      const edgeId = nodeEl.dataset.edgeId;
      if (!edgeId) return;
      const setEdgeHighlight = (active: boolean) => {
        const line = worldEl.querySelector<SVGLineElement>(
          `.matrix-graph-edge[data-edge-id="${CSS.escape(edgeId)}"]`
        );
        line?.classList.toggle("is-hovered", active);
      };
      nodeEl.addEventListener("pointerenter", () => setEdgeHighlight(true), { signal });
      nodeEl.addEventListener("pointerleave", () => setEdgeHighlight(false), { signal });
      nodeEl.addEventListener("focus", () => setEdgeHighlight(true), { signal });
      nodeEl.addEventListener("blur", () => setEdgeHighlight(false), { signal });
    });

    // Pointer pan with displacement threshold (separating drag from click)
    let panActive = false;
    let panMoved = false;
    let panPointerId = -1;
    let panStartX = 0;
    let panStartY = 0;
    let panOrigX = 0;
    let panOrigY = 0;

    viewportEl.addEventListener(
      "pointerdown",
      (ev) => {
        if (ev.button !== 0) return;
        panActive = true;
        panMoved = false;
        panPointerId = ev.pointerId;
        panStartX = ev.clientX;
        panStartY = ev.clientY;
        panOrigX = graphTransform.x;
        panOrigY = graphTransform.y;
      },
      { signal }
    );

    window.addEventListener(
      "pointermove",
      (ev) => {
        if (!panActive || ev.pointerId !== panPointerId) return;
        const dx = ev.clientX - panStartX;
        const dy = ev.clientY - panStartY;
        if (!panMoved && Math.hypot(dx, dy) >= GRAPH_DRAG_THRESHOLD_PX) {
          panMoved = true;
          viewportEl.classList.add("is-panning");
        }
        if (!panMoved) return;
        graphTransform.x = panOrigX + dx;
        graphTransform.y = panOrigY + dy;
        graphTransform.userMoved = true;
        applyGraphTransformDom(worldEl, pctEl, false);
      },
      { signal }
    );

    const endPan = (ev: PointerEvent) => {
      if (!panActive || ev.pointerId !== panPointerId) return;
      panActive = false;
      viewportEl.classList.remove("is-panning");
      if (panMoved) {
        suppressGraphClickUntil = performance.now() + 260;
      }
      panMoved = false;
    };

    window.addEventListener("pointerup", endPan, { signal });
    window.addEventListener("pointercancel", endPan, { signal });

    // Wheel zoom centered at cursor
    viewportEl.addEventListener(
      "wheel",
      (ev) => {
        ev.preventDefault();
        const rect = viewportEl.getBoundingClientRect();
        const mx = ev.clientX - rect.left;
        const my = ev.clientY - rect.top;
        const delta = clamp(ev.deltaY, -160, 160);
        const factor = Math.exp(-delta * 0.0016);
        const prevScale = graphTransform.scale;
        const nextScale = clamp(prevScale * factor, GRAPH_MIN_SCALE, GRAPH_MAX_SCALE);
        if (Math.abs(nextScale - prevScale) < 0.0005) return;
        const ratio = nextScale / prevScale;
        graphTransform.x = mx - (mx - graphTransform.x) * ratio;
        graphTransform.y = my - (my - graphTransform.y) * ratio;
        graphTransform.scale = nextScale;
        graphTransform.userMoved = true;
        applyGraphTransformDom(worldEl, pctEl, false);
      },
      { passive: false, signal }
    );

    // Double-click canvas to reset/fit view
    viewportEl.addEventListener(
      "dblclick",
      (ev) => {
        const target = ev.target as HTMLElement | null;
        if (target?.closest(".matrix-gnode")) return;
        fitGraphToViewport(viewportEl, worldEl, pctEl, worldW, worldH, layoutSig, true);
      },
      { signal }
    );

    // Floating zoom buttons
    const zoomByButton = (factor: number) => {
      const vw = viewportEl.clientWidth;
      const vh = viewportEl.clientHeight;
      const cx = vw / 2;
      const cy = vh / 2;
      const prevScale = graphTransform.scale;
      const nextScale = clamp(prevScale * factor, GRAPH_MIN_SCALE, GRAPH_MAX_SCALE);
      const ratio = nextScale / prevScale;
      graphTransform.x = cx - (cx - graphTransform.x) * ratio;
      graphTransform.y = cy - (cy - graphTransform.y) * ratio;
      graphTransform.scale = nextScale;
      graphTransform.userMoved = true;
      applyGraphTransformDom(worldEl, pctEl, true);
    };

    graphStage.querySelectorAll<HTMLButtonElement>("[data-matrix-zoom]").forEach((btn) => {
      btn.addEventListener(
        "click",
        () => {
          const action = btn.dataset.matrixZoom;
          if (action === "in") zoomByButton(1.22);
          else if (action === "out") zoomByButton(1 / 1.22);
          else fitGraphToViewport(viewportEl, worldEl, pctEl, worldW, worldH, layoutSig, true);
        },
        { signal }
      );
    });
  }
}
