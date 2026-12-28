import { escapeHtml, t, tHtml } from "./i18n";

export const DISPATCH_STORAGE_KEY = "maam_dispatch_ledger_v1";
export const DISPATCH_SCHEMA_VERSION = 1 as const;
const DEFAULT_SOFT_DOING_LIMIT = 3;
const MIN_SOFT_DOING_LIMIT = 1;
const MAX_SOFT_DOING_LIMIT = 20;
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const MAX_IMPORT_TASKS = 5000;

export const DISPATCH_PRESERVED_INPUT_IDS = [
  "dispatch-search-input",
  "dispatch-title-input",
  "dispatch-content-input",
  "dispatch-tags-input",
  "dispatch-note-input",
  "dispatch-assignee-filter-input",
] as const;

export type DispatchAssignee =
  | { kind: "account"; providerId: string; uuid: string }
  | { kind: "external"; id: string }
  | null;

export type DispatchTaskStatus =
  | "todo"
  | "sent"
  | "doing"
  | "blocked"
  | "done"
  | "failed";

export type DispatchPriority = "low" | "normal" | "high";

export interface DispatchHistoryEntry {
  at: number;
  action: string;
  detail: string;
}

export interface DispatchTask {
  id: string;
  title: string;
  content: string;
  assignee: DispatchAssignee;
  status: DispatchTaskStatus;
  priority: DispatchPriority;
  tags: string[];
  note: string;
  fingerprint: string;
  createdAt: number;
  updatedAt: number;
  sentAt?: number;
  history: DispatchHistoryEntry[];
}

export interface DispatchLedgerStorage {
  schemaVersion: typeof DISPATCH_SCHEMA_VERSION;
  softDoingLimit: number;
  blockedCollisionsCount: number;
  updatedAt: number;
  tasks: DispatchTask[];
}

export interface DispatchAccountDTO {
  providerId: string;
  uuid: string;
  alias: string;
  providerShortName: string;
  providerLogoHtml: string;
  avatarUrl?: string;
  avatarText: string;
  authState: "unknown" | "authenticated" | "logged_out";
  presenceState: "online" | "low" | "limited" | "offline" | "unknown";
  presenceLabel: string;
  quotaText?: string | null;
  unreadCount: number;
  isProtocolProvider: boolean;
  canRealSend: boolean;
}

export interface DispatchExternalAgentDTO {
  id: string;
  kind: "openai_api" | "local_cli";
  name: string;
  model: string;
  canRealSend: false;
}

export interface DispatchRenderInput {
  accounts: DispatchAccountDTO[];
  externalAgents: DispatchExternalAgentDTO[];
}

export interface DispatchSendResult {
  ok: boolean;
  error?: string;
}

export interface DispatchBindCallbacks {
  onSendTask: (
    providerId: string,
    uuid: string,
    content: string
  ) => Promise<DispatchSendResult>;
  onOpenAccount: (providerId: string, uuid: string) => void | Promise<void>;
  onOpenExternal: (id: string) => void | Promise<void>;
  onNotice?: (message: string) => void;
}

type LaneId = "todo" | "active" | "blocked" | "done";

interface CollisionCheckResult {
  kind: "ok" | "warn" | "blocked";
  sameAccountTask?: DispatchTask;
  otherFingerprintTasks: DispatchTask[];
  doingCount: number;
  overDoingLimit: boolean;
}

interface PendingSingleConfirm {
  mode: "create" | "edit";
  autoSend: boolean;
  reasons: string[];
  relatedTaskId?: string;
  relatedTaskTitle?: string;
}

interface BatchTargetEval {
  key: string;
  assignee: NonNullable<DispatchAssignee>;
  label: string;
  canRealSend: boolean;
  status: "clean" | "warn" | "blocked";
  reasons: string[];
  existingTaskId?: string;
}

interface PendingBatchConfirm {
  autoSend: boolean;
  clean: BatchTargetEval[];
  warned: BatchTargetEval[];
  blocked: BatchTargetEval[];
}

interface BatchResultSummary {
  totalRequested: number;
  createdCount: number;
  sentSuccessCount: number;
  sentFailedCount: number;
  ledgerOnlyCount: number;
  confirmedWarningCount: number;
  blockedItems: Array<{ label: string; existingTaskId?: string }>;
  failedItems: Array<{ label: string; error: string }>;
}

interface AlertBannerState {
  tone: "blocked" | "warn" | "info" | "success";
  message: string;
  taskId?: string;
  shake?: boolean;
}

interface PendingStatusLimitConfirm {
  taskId: string;
  targetStatus: DispatchTaskStatus;
  assigneeLabel: string;
  doingCount: number;
}

interface ImportConflictItem {
  incoming: DispatchTask;
  existing: DispatchTask;
  isActiveConflict: boolean;
}

interface PendingImportState {
  fileName: string;
  ready: DispatchTask[];
  conflicts: ImportConflictItem[];
  skippedById: number;
  invalidCount: number;
}

interface DispatchFormDraft {
  editingTaskId: string | null;
  batchMode: boolean;
  title: string;
  content: string;
  priority: DispatchPriority;
  tagsText: string;
  note: string;
  assigneeKey: string;
  batchTargetKeys: string[];
  assigneeFilter: string;
}

interface DispatchFilterState {
  query: string;
  status: "all" | DispatchTaskStatus;
  assigneeKey: string;
  tag: string;
}

const VALID_STATUSES: ReadonlySet<DispatchTaskStatus> = new Set([
  "todo",
  "sent",
  "doing",
  "blocked",
  "done",
  "failed",
]);

const VALID_PRIORITIES: ReadonlySet<DispatchPriority> = new Set([
  "low",
  "normal",
  "high",
]);

const ACTIVE_COLLISION_STATUSES: ReadonlySet<DispatchTaskStatus> = new Set([
  "todo",
  "sent",
  "doing",
]);

const LANE_DEFS: ReadonlyArray<{
  id: LaneId;
  titleKey: string;
  dropStatus: DispatchTaskStatus;
  statuses: ReadonlyArray<DispatchTaskStatus>;
}> = [
  { id: "todo", titleKey: "待派", dropStatus: "todo", statuses: ["todo"] },
  {
    id: "active",
    titleKey: "已派 · 进行中",
    dropStatus: "doing",
    statuses: ["sent", "doing"],
  },
  {
    id: "blocked",
    titleKey: "阻塞 · 失败",
    dropStatus: "blocked",
    statuses: ["blocked", "failed"],
  },
  { id: "done", titleKey: "已完成", dropStatus: "done", statuses: ["done"] },
];

// ---------- Module-level persistent & UI state ----------
let ledger: DispatchLedgerStorage = loadLedger();
let lastRenderInput: DispatchRenderInput = { accounts: [], externalAgents: [] };
let lastCallbacks: DispatchBindCallbacks | null = null;

const formDraft: DispatchFormDraft = {
  editingTaskId: null,
  batchMode: false,
  title: "",
  content: "",
  priority: "normal",
  tagsText: "",
  note: "",
  assigneeKey: "unassigned",
  batchTargetKeys: [],
  assigneeFilter: "",
};

const filterState: DispatchFilterState = {
  query: "",
  status: "all",
  assigneeKey: "all",
  tag: "",
};

let rulesHelpOpen = false;
const expandedHistoryIds = new Set<string>();
const sendingTaskIds = new Set<string>();
let editingNoteTaskId: string | null = null;
const cardNoteDrafts = new Map<string, string>();
let confirmDeleteTaskId: string | null = null;
let openCardMenuTaskId: string | null = null;
let dispatchCardMenuDismissBound = false;
let pendingSingleConfirm: PendingSingleConfirm | null = null;
let pendingBatchConfirm: PendingBatchConfirm | null = null;
let lastBatchSummary: BatchResultSummary | null = null;
let alertBanner: AlertBannerState | null = null;
let pendingStatusLimit: PendingStatusLimitConfirm | null = null;
let pendingImport: PendingImportState | null = null;
let pulsedTaskId: string | null = null;
let pulsedTaskTimer: number | null = null;
let highlightedTaskId: string | null = null;
let highlightedTaskTimer: number | null = null;
let enteredTaskIds = new Set<string>();
let draggingTaskId: string | null = null;
let dispatchComposing = false;
const savedScrollPositions = new Map<string, number>();

// ---------- Fingerprint & ID helpers ----------
function normalizeForFingerprint(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\u200B-\u200D\uFEFF]+/g, "");
}

function fnv1a32(input: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** 办公室角色卡片「派单」：预选指派人并保留单人模式 */
export function preselectDispatchAssigneeKey(assigneeKey: string): void {
  formDraft.editingTaskId = null;
  formDraft.batchMode = false;
  formDraft.title = "";
  formDraft.content = "";
  formDraft.priority = "normal";
  formDraft.tagsText = "";
  formDraft.note = "";
  formDraft.assigneeKey = assigneeKey;
  formDraft.batchTargetKeys = [];
  formDraft.assigneeFilter = "";
  pendingSingleConfirm = null;
  pendingBatchConfirm = null;
  alertBanner = null;
}

export function computeTaskFingerprint(title: string, content: string): string {
  const normTitle = normalizeForFingerprint(title);
  const normContent = normalizeForFingerprint(content);
  const canonical = `${normTitle}\u001f${normContent}`;
  const h1 = fnv1a32(canonical, 0x811c9dc5);
  const h2 = fnv1a32(`${normContent}\u001e${normTitle}`, 0x9e3779b1);
  return `fp_${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

function generateTaskId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `disp_${ts}_${rand}`;
}

function clampSoftLimit(val: number): number {
  if (!Number.isFinite(val)) return DEFAULT_SOFT_DOING_LIMIT;
  return Math.max(MIN_SOFT_DOING_LIMIT, Math.min(MAX_SOFT_DOING_LIMIT, Math.round(val)));
}

function assigneeToKey(assignee: DispatchAssignee): string {
  if (!assignee) return "unassigned";
  return assignee.kind === "account"
    ? `acc:${assignee.providerId}:${assignee.uuid}`
    : `ext:${assignee.id}`;
}

function keyToAssignee(key: string): DispatchAssignee {
  if (!key || key === "unassigned") return null;
  if (key.startsWith("acc:")) {
    const rest = key.slice(4);
    const sep = rest.indexOf(":");
    if (sep > 0 && sep < rest.length - 1) {
      return {
        kind: "account",
        providerId: rest.slice(0, sep),
        uuid: rest.slice(sep + 1),
      };
    }
    return null;
  }
  if (key.startsWith("ext:")) {
    const id = key.slice(4).trim();
    return id ? { kind: "external", id } : null;
  }
  return null;
}

function sameAssignee(a: DispatchAssignee, b: DispatchAssignee): boolean {
  return assigneeToKey(a) === assigneeToKey(b);
}

function parseTagsInput(raw: string): string[] {
  const parts = raw
    .split(/[,，\s#]+/)
    .map((s) => s.trim().slice(0, 32))
    .filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const low = p.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(p);
    if (out.length >= 12) break;
  }
  return out;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// ---------- Persistence & Strict Validation ----------
function sanitizeTask(raw: unknown): DispatchTask | null {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim().slice(0, 120) : "";
  const title = typeof raw.title === "string" ? raw.title.trim().slice(0, 200) : "";
  if (!id || !title) return null;

  const content =
    typeof raw.content === "string" ? raw.content.slice(0, 20000) : "";
  const statusRaw = raw.status;
  if (
    typeof statusRaw !== "string" ||
    !VALID_STATUSES.has(statusRaw as DispatchTaskStatus)
  ) {
    return null;
  }
  const status = statusRaw as DispatchTaskStatus;

  const priorityRaw = raw.priority;
  const priority: DispatchPriority =
    typeof priorityRaw === "string" &&
    VALID_PRIORITIES.has(priorityRaw as DispatchPriority)
      ? (priorityRaw as DispatchPriority)
      : "normal";

  let assignee: DispatchAssignee = null;
  if (raw.assignee !== null && raw.assignee !== undefined) {
    if (!isPlainObject(raw.assignee)) return null;
    if (raw.assignee.kind === "account") {
      const providerId =
        typeof raw.assignee.providerId === "string"
          ? raw.assignee.providerId.trim().slice(0, 80)
          : "";
      const uuid =
        typeof raw.assignee.uuid === "string"
          ? raw.assignee.uuid.trim().slice(0, 120)
          : "";
      if (!providerId || !uuid) return null;
      assignee = { kind: "account", providerId, uuid };
    } else if (raw.assignee.kind === "external") {
      const extId =
        typeof raw.assignee.id === "string"
          ? raw.assignee.id.trim().slice(0, 120)
          : "";
      if (!extId) return null;
      assignee = { kind: "external", id: extId };
    } else {
      return null;
    }
  }

  const tags: string[] = [];
  if (Array.isArray(raw.tags)) {
    const seenTags = new Set<string>();
    for (const item of raw.tags) {
      if (typeof item !== "string") continue;
      const clean = item.trim().slice(0, 32);
      if (!clean) continue;
      const low = clean.toLowerCase();
      if (seenTags.has(low)) continue;
      seenTags.add(low);
      tags.push(clean);
      if (tags.length >= 20) break;
    }
  }

  const note = typeof raw.note === "string" ? raw.note.slice(0, 4000) : "";
  const now = Date.now();
  const createdAt =
    typeof raw.createdAt === "number" &&
    Number.isFinite(raw.createdAt) &&
    raw.createdAt > 0
      ? Math.round(raw.createdAt)
      : now;
  const updatedAt =
    typeof raw.updatedAt === "number" &&
    Number.isFinite(raw.updatedAt) &&
    raw.updatedAt > 0
      ? Math.round(raw.updatedAt)
      : createdAt;
  const sentAt =
    typeof raw.sentAt === "number" &&
    Number.isFinite(raw.sentAt) &&
    raw.sentAt > 0
      ? Math.round(raw.sentAt)
      : undefined;

  const history: DispatchHistoryEntry[] = [];
  if (Array.isArray(raw.history)) {
    for (const entry of raw.history) {
      if (!isPlainObject(entry)) continue;
      const at =
        typeof entry.at === "number" && Number.isFinite(entry.at) && entry.at > 0
          ? Math.round(entry.at)
          : createdAt;
      const action =
        typeof entry.action === "string"
          ? entry.action.trim().slice(0, 40)
          : "event";
      const detail =
        typeof entry.detail === "string" ? entry.detail.slice(0, 500) : "";
      history.push({ at, action: action || "event", detail });
      if (history.length >= 200) break;
    }
  }

  // Always recompute canonical fingerprint so tampered imports cannot bypass anti-collision.
  const fingerprint = computeTaskFingerprint(title, content);

  const task: DispatchTask = {
    id,
    title,
    content,
    assignee,
    status,
    priority,
    tags,
    note,
    fingerprint,
    createdAt,
    updatedAt,
    history,
  };
  if (sentAt !== undefined) {
    task.sentAt = sentAt;
  }
  return task;
}

function createEmptyLedger(): DispatchLedgerStorage {
  return {
    schemaVersion: DISPATCH_SCHEMA_VERSION,
    softDoingLimit: DEFAULT_SOFT_DOING_LIMIT,
    blockedCollisionsCount: 0,
    updatedAt: Date.now(),
    tasks: [],
  };
}

function loadLedger(): DispatchLedgerStorage {
  try {
    const raw = localStorage.getItem(DISPATCH_STORAGE_KEY);
    if (!raw) return createEmptyLedger();
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed) || parsed.schemaVersion !== DISPATCH_SCHEMA_VERSION) {
      return createEmptyLedger();
    }
    const rawTasks = Array.isArray(parsed.tasks) ? parsed.tasks : [];
    const seenIds = new Set<string>();
    const tasks: DispatchTask[] = [];
    for (const item of rawTasks) {
      const clean = sanitizeTask(item);
      if (!clean || seenIds.has(clean.id)) continue;
      seenIds.add(clean.id);
      tasks.push(clean);
    }
    const softDoingLimit = clampSoftLimit(
      typeof parsed.softDoingLimit === "number"
        ? parsed.softDoingLimit
        : DEFAULT_SOFT_DOING_LIMIT
    );
    const blockedCollisionsCount =
      typeof parsed.blockedCollisionsCount === "number" &&
      Number.isFinite(parsed.blockedCollisionsCount) &&
      parsed.blockedCollisionsCount >= 0
        ? Math.floor(parsed.blockedCollisionsCount)
        : 0;
    const updatedAt =
      typeof parsed.updatedAt === "number" &&
      Number.isFinite(parsed.updatedAt) &&
      parsed.updatedAt > 0
        ? Math.round(parsed.updatedAt)
        : Date.now();
    return {
      schemaVersion: DISPATCH_SCHEMA_VERSION,
      softDoingLimit,
      blockedCollisionsCount,
      updatedAt,
      tasks,
    };
  } catch {
    return createEmptyLedger();
  }
}

function saveLedger(): void {
  ledger.updatedAt = Date.now();
  try {
    localStorage.setItem(DISPATCH_STORAGE_KEY, JSON.stringify(ledger));
  } catch {
    // ignore quota errors
  }
  syncTopbarBadgeInDom();
}

export function getDispatchActiveBadgeCount(): number {
  let count = 0;
  for (const task of ledger.tasks) {
    if (
      task.status === "todo" ||
      task.status === "sent" ||
      task.status === "doing" ||
      task.status === "blocked"
    ) {
      count += 1;
    }
  }
  return count;
}

function syncTopbarBadgeInDom(): void {
  const badge = document.querySelector<HTMLElement>("[data-dispatch-topbar-count]");
  if (!badge) return;
  const count = getDispatchActiveBadgeCount();
  if (count > 0) {
    badge.textContent = count > 99 ? "99+" : String(count);
    badge.hidden = false;
  } else {
    badge.textContent = "";
    badge.hidden = true;
  }
}

// ---------- Assignee Lookup & Formatting ----------
interface ResolvedAssigneeInfo {
  key: string;
  label: string;
  shortProvider: string;
  avatarUrl?: string;
  avatarText: string;
  providerLogoHtml?: string;
  presenceState: "online" | "low" | "limited" | "offline" | "unknown" | "external";
  presenceLabel: string;
  canRealSend: boolean;
  channelHint: string;
  exists: boolean;
}

function resolveAssigneeInfo(
  assignee: DispatchAssignee,
  input: DispatchRenderInput = lastRenderInput
): ResolvedAssigneeInfo {
  if (!assignee) {
    return {
      key: "unassigned",
      label: t("未指派"),
      shortProvider: "",
      avatarText: "?",
      presenceState: "unknown",
      presenceLabel: t("待指派"),
      canRealSend: false,
      channelHint: t("仅记账"),
      exists: true,
    };
  }
  if (assignee.kind === "account") {
    const acc = input.accounts.find(
      (a) => a.providerId === assignee.providerId && a.uuid === assignee.uuid
    );
    if (!acc) {
      return {
        key: assigneeToKey(assignee),
        label: `${assignee.providerId} · ${assignee.uuid.slice(0, 6)}`,
        shortProvider: assignee.providerId,
        avatarText: "#",
        presenceState: "offline",
        presenceLabel: t("账号已移除"),
        canRealSend: false,
        channelHint: t("账号已移除"),
        exists: false,
      };
    }
    const channelHint = acc.canRealSend
      ? t("⚡ 可真发")
      : acc.isProtocolProvider
        ? t("需登录 · 仅记账")
        : t("网页 · 仅记账");
    return {
      key: assigneeToKey(assignee),
      label: acc.alias || acc.uuid.slice(0, 8),
      shortProvider: acc.providerShortName,
      avatarUrl: acc.avatarUrl,
      avatarText: acc.avatarText || "#",
      providerLogoHtml: acc.providerLogoHtml,
      presenceState: acc.presenceState,
      presenceLabel: acc.presenceLabel,
      canRealSend: acc.canRealSend,
      channelHint,
      exists: true,
    };
  }
  const ext = input.externalAgents.find((e) => e.id === assignee.id);
  if (!ext) {
    return {
      key: assigneeToKey(assignee),
      label: `Agent · ${assignee.id.slice(0, 6)}`,
      shortProvider: "API/CLI",
      avatarText: "A",
      presenceState: "offline",
      presenceLabel: t("成员已移除"),
      canRealSend: false,
      channelHint: t("外部 · 仅记账"),
      exists: false,
    };
  }
  return {
    key: assigneeToKey(assignee),
    label: ext.name,
    shortProvider: ext.kind === "openai_api" ? "API" : "CLI",
    avatarText: Array.from(ext.name.trim())[0]?.toUpperCase() || "A",
    presenceState: "external",
    presenceLabel: ext.model || (ext.kind === "openai_api" ? "OpenAI API" : t("本地 CLI")),
    canRealSend: false,
    channelHint: t("外部 · 仅记账"),
    exists: true,
  };
}

function countDoingForAssignee(
  assignee: DispatchAssignee,
  excludeTaskId?: string
): number {
  if (!assignee) return 0;
  const key = assigneeToKey(assignee);
  let count = 0;
  for (const task of ledger.tasks) {
    if (task.id === excludeTaskId) continue;
    if (task.status === "doing" && assigneeToKey(task.assignee) === key) {
      count += 1;
    }
  }
  return count;
}

function evaluateCollision(
  fingerprint: string,
  targetAssignee: DispatchAssignee,
  excludeTaskId?: string
): CollisionCheckResult {
  const targetKey = assigneeToKey(targetAssignee);
  let sameAccountTask: DispatchTask | undefined;
  const otherFingerprintTasks: DispatchTask[] = [];

  for (const task of ledger.tasks) {
    if (task.id === excludeTaskId) continue;
    if (!ACTIVE_COLLISION_STATUSES.has(task.status)) continue;
    if (task.fingerprint !== fingerprint) continue;
    if (targetAssignee !== null && assigneeToKey(task.assignee) === targetKey) {
      if (!sameAccountTask) sameAccountTask = task;
    } else {
      otherFingerprintTasks.push(task);
    }
  }

  const doingCount = countDoingForAssignee(targetAssignee, excludeTaskId);
  const overDoingLimit =
    targetAssignee !== null && doingCount >= ledger.softDoingLimit;

  if (sameAccountTask) {
    return {
      kind: "blocked",
      sameAccountTask,
      otherFingerprintTasks,
      doingCount,
      overDoingLimit,
    };
  }
  if (otherFingerprintTasks.length > 0 || overDoingLimit) {
    return {
      kind: "warn",
      otherFingerprintTasks,
      doingCount,
      overDoingLimit,
    };
  }
  return {
    kind: "ok",
    otherFingerprintTasks: [],
    doingCount,
    overDoingLimit: false,
  };
}

// ---------- Labels & Time Formatting ----------
function statusLabel(status: DispatchTaskStatus): string {
  switch (status) {
    case "todo":
      return t("待派");
    case "sent":
      return t("已发送");
    case "doing":
      return t("进行中");
    case "blocked":
      return t("阻塞");
    case "done":
      return t("已完成");
    case "failed":
      return t("失败");
  }
}

function priorityLabel(priority: DispatchPriority): string {
  switch (priority) {
    case "high":
      return t("高优先");
    case "normal":
      return t("普通");
    case "low":
      return t("低优先");
  }
}

function historyActionLabel(action: string): string {
  switch (action) {
    case "created":
      return t("创建");
    case "assigned":
      return t("指派");
    case "sent":
      return t("真发成功");
    case "send_failed":
      return t("发送失败");
    case "status_changed":
      return t("状态变更");
    case "edited":
      return t("编辑");
    case "note_updated":
      return t("更新备注");
    case "collision_blocked":
      return t("防撞拦截");
    case "collision_confirmed":
      return t("提醒放行");
    case "session_opened":
      return t("打开会话");
    case "imported":
      return t("导入");
    default:
      return action;
  }
}

function formatDispatchTime(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const isSameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (isSameDay) return hm;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

function isTodayTimestamp(ms: number): boolean {
  const d = new Date(ms);
  const now = new Date();
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

function prefersReducedMotion(): boolean {
  if (document.documentElement.dataset.reduceMotion === "true") return true;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

// ---------- Visual Feedback Helpers ----------
function triggerTaskPulse(taskId: string): void {
  pulsedTaskId = taskId;
  if (pulsedTaskTimer !== null) {
    window.clearTimeout(pulsedTaskTimer);
  }
  pulsedTaskTimer = window.setTimeout(() => {
    pulsedTaskId = null;
    pulsedTaskTimer = null;
    document
      .querySelectorAll<HTMLElement>(".dispatch-card.is-pulsing")
      .forEach((el) => el.classList.remove("is-pulsing"));
  }, 650);
}

function jumpToAndHighlightTask(taskId: string): void {
  const target = ledger.tasks.find((item) => item.id === taskId);
  if (!target) {
    alertBanner = {
      tone: "info",
      message: t("未找到该任务，可能已被删除"),
    };
    rerenderDispatchInPlace();
    return;
  }
  // Clear filters if they would hide the target task
  if (!matchesFilters(target)) {
    filterState.query = "";
    filterState.status = "all";
    filterState.assigneeKey = "all";
    filterState.tag = "";
  }
  expandedHistoryIds.add(taskId);
  highlightedTaskId = taskId;
  if (highlightedTaskTimer !== null) {
    window.clearTimeout(highlightedTaskTimer);
  }
  highlightedTaskTimer = window.setTimeout(() => {
    highlightedTaskId = null;
    highlightedTaskTimer = null;
    document
      .querySelectorAll<HTMLElement>(".dispatch-card.is-highlighted")
      .forEach((el) => el.classList.remove("is-highlighted"));
  }, 2200);
  rerenderDispatchInPlace();
  requestAnimationFrame(() => {
    const el = document.querySelector<HTMLElement>(
      `.dispatch-card[data-task-id="${CSS.escape(taskId)}"]`
    );
    if (el) {
      el.scrollIntoView({
        behavior: prefersReducedMotion() ? "auto" : "smooth",
        block: "center",
      });
    }
  });
}

function markTaskEntered(taskId: string): void {
  enteredTaskIds.add(taskId);
  window.setTimeout(() => {
    enteredTaskIds.delete(taskId);
  }, 360);
}

// ---------- Filtering & Stats ----------
function matchesFilters(task: DispatchTask): boolean {
  if (filterState.status !== "all" && task.status !== filterState.status) {
    return false;
  }
  if (filterState.assigneeKey !== "all") {
    if (assigneeToKey(task.assignee) !== filterState.assigneeKey) {
      return false;
    }
  }
  if (filterState.tag) {
    const want = filterState.tag.toLowerCase();
    if (!task.tags.some((tg) => tg.toLowerCase() === want)) {
      return false;
    }
  }
  const q = filterState.query.trim().toLowerCase();
  if (q) {
    const info = resolveAssigneeInfo(task.assignee);
    const haystack = [
      task.title,
      task.content,
      task.note,
      info.label,
      info.shortProvider,
      ...task.tags,
    ]
      .join("\n")
      .toLowerCase();
    if (!haystack.includes(q)) return false;
  }
  return true;
}

function collectAllTags(): string[] {
  const counts = new Map<string, { label: string; count: number }>();
  for (const task of ledger.tasks) {
    for (const tg of task.tags) {
      const low = tg.toLowerCase();
      const prev = counts.get(low);
      if (prev) prev.count += 1;
      else counts.set(low, { label: tg, count: 1 });
    }
  }
  return Array.from(counts.values())
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, 12)
    .map((x) => x.label);
}

function computeStats(): {
  inProgress: number;
  todoCount: number;
  blockedCount: number;
  doneToday: number;
  blockedCollisions: number;
} {
  let inProgress = 0;
  let todoCount = 0;
  let blockedCount = 0;
  let doneToday = 0;
  for (const task of ledger.tasks) {
    if (task.status === "sent" || task.status === "doing") {
      inProgress += 1;
    } else if (task.status === "todo") {
      todoCount += 1;
    } else if (task.status === "blocked" || task.status === "failed") {
      blockedCount += 1;
    } else if (task.status === "done" && isTodayTimestamp(task.updatedAt)) {
      doneToday += 1;
    }
  }
  return {
    inProgress,
    todoCount,
    blockedCount,
    doneToday,
    blockedCollisions: ledger.blockedCollisionsCount,
  };
}

// ---------- Rendering Helpers ----------
function renderAvatarHtml(info: ResolvedAssigneeInfo, size: "sm" | "md" = "sm"): string {
  const cls = `dispatch-avatar is-${size}`;
  if (info.avatarUrl) {
    return `<span class="${cls} has-photo"><img src="${escapeHtml(info.avatarUrl)}" alt="" class="wx-avatar-img" data-avatar-fallback="${escapeHtml(info.avatarText)}" /></span>`;
  }
  const tone =
    info.key === "unassigned"
      ? "is-unassigned"
      : info.presenceState === "external"
        ? "is-ext"
        : "is-account";
  return `<span class="${cls} ${tone}">${escapeHtml(info.avatarText)}</span>`;
}

function renderTaskCardHtml(task: DispatchTask): string {
  const info = resolveAssigneeInfo(task.assignee);
  const isSending = sendingTaskIds.has(task.id);
  const historyOpen = expandedHistoryIds.has(task.id);
  const noteEditing = editingNoteTaskId === task.id;
  const deleteConfirming = confirmDeleteTaskId === task.id;
  const isPulsing = pulsedTaskId === task.id;
  const isHighlighted = highlightedTaskId === task.id;
  const isEntering = enteredTaskIds.has(task.id);
  const isLimitConfirming = pendingStatusLimit?.taskId === task.id;
  const draftNote = cardNoteDrafts.get(task.id) ?? task.note;
  const contentPreview = task.content.trim();
  const shortFp = task.fingerprint.replace(/^fp_/, "").slice(0, 6);

  const canSendNow = Boolean(
    task.assignee?.kind === "account" && info.exists && info.canRealSend
  );
  const canOpenSession = Boolean(task.assignee !== null && info.exists);
  const sendBtnLabel = isSending
    ? t("发送中…")
    : task.status === "failed"
      ? t("重试真发")
      : task.sentAt
        ? t("再次发送")
        : t("⚡ 真发");

  const menuOpen = openCardMenuTaskId === task.id;

  const statusMenuBtn = (
    id: string,
    next: DispatchTaskStatus,
    labelKey: string,
    danger = false
  ): string =>
    `<button class="dispatch-card-menu-item${danger ? " is-danger" : ""}" type="button" role="menuitem" data-dispatch-status="${escapeHtml(id)}" data-next-status="${next}">${tHtml(labelKey)}</button>`;

  const menuItems: string[] = [];

  if (canOpenSession && !(task.status === "todo" && !canSendNow)) {
    menuItems.push(
      `<button class="dispatch-card-menu-item" type="button" role="menuitem" data-dispatch-open-session="${escapeHtml(task.id)}" title="${escapeHtml(canSendNow ? t("切换到该账号会话查看回复") : t("打开会话窗口手动粘贴发送"))}">${canSendNow ? tHtml("打开会话") : tHtml("打开去发 ↗")}</button>`
    );
  }

  if (canSendNow && task.status !== "done") {
    menuItems.push(
      `<button class="dispatch-card-menu-item" type="button" role="menuitem" data-dispatch-send="${escapeHtml(task.id)}" ${isSending ? "disabled" : ""}>${escapeHtml(sendBtnLabel)}</button>`
    );
  }

  if (task.status !== "doing" && task.status !== "done" && task.status !== "failed") {
    menuItems.push(statusMenuBtn(task.id, "doing", "开始"));
  }
  if (task.status !== "blocked" && task.status !== "done" && task.status !== "failed") {
    menuItems.push(statusMenuBtn(task.id, "blocked", "阻塞"));
  }
  if (task.status === "doing") {
    menuItems.push(statusMenuBtn(task.id, "done", "完成"));
    menuItems.push(statusMenuBtn(task.id, "failed", "失败", true));
  }
  if (task.status === "blocked") {
    menuItems.push(statusMenuBtn(task.id, "failed", "失败", true));
    menuItems.push(statusMenuBtn(task.id, "todo", "重开"));
  }
  if (task.status === "done" || task.status === "failed") {
    if (task.status === "failed") {
      menuItems.push(statusMenuBtn(task.id, "todo", "重开"));
    }
  }

  menuItems.push(
    `<button class="dispatch-card-menu-item" type="button" role="menuitem" data-dispatch-edit-note="${escapeHtml(task.id)}">${tHtml("备注")}</button>`,
    `<button class="dispatch-card-menu-item${historyOpen ? " is-active" : ""}" type="button" role="menuitem" data-dispatch-toggle-history="${escapeHtml(task.id)}">${tHtml("历史")} (${task.history.length})</button>`,
    `<button class="dispatch-card-menu-item" type="button" role="menuitem" data-dispatch-edit="${escapeHtml(task.id)}">${tHtml("编辑")}</button>`,
    `<button class="dispatch-card-menu-item" type="button" role="menuitem" data-dispatch-clone="${escapeHtml(task.id)}" title="${tHtml("复制任务内容到表单以新建一单")}">${tHtml("复制任务")}</button>`,
    `<button class="dispatch-card-menu-item" type="button" role="menuitem" data-dispatch-copy-prompt="${escapeHtml(task.id)}" title="${tHtml("复制提示词文本到剪贴板")}">${tHtml("复制文案")}</button>`
  );
  if (deleteConfirming) {
    menuItems.push(
      `<button class="dispatch-card-menu-item is-danger" type="button" role="menuitem" data-dispatch-delete-confirm="${escapeHtml(task.id)}">${tHtml("确认删除")}</button>`,
      `<button class="dispatch-card-menu-item" type="button" role="menuitem" data-dispatch-delete-cancel="1">${tHtml("取消")}</button>`
    );
  } else {
    menuItems.push(
      `<button class="dispatch-card-menu-item is-danger" type="button" role="menuitem" data-dispatch-delete-ask="${escapeHtml(task.id)}">${tHtml("删除")}</button>`
    );
  }

  const menuHtml = menuOpen
    ? `<div class="dispatch-card-menu" role="menu">${menuItems.join("")}</div>`
    : "";

  let primaryOpsHtml = "";
  if (task.status === "todo") {
    if (canSendNow) {
      primaryOpsHtml = `<button class="dispatch-pill-btn is-primary" data-dispatch-send="${escapeHtml(task.id)}" type="button" ${isSending ? "disabled" : ""}>${escapeHtml(sendBtnLabel)}</button>`;
    } else if (canOpenSession) {
      primaryOpsHtml = `<button class="dispatch-pill-btn is-primary-soft" data-dispatch-open-session="${escapeHtml(task.id)}" type="button" title="${escapeHtml(t("打开会话窗口手动粘贴发送"))}">${tHtml("打开去发 ↗")}</button>`;
    } else {
      primaryOpsHtml = `<button class="dispatch-pill-btn is-primary" data-dispatch-status="${escapeHtml(task.id)}" data-next-status="doing" type="button">${tHtml("开始")}</button>`;
    }
  } else if (task.status === "sent") {
    primaryOpsHtml = `<button class="dispatch-pill-btn is-primary" data-dispatch-status="${escapeHtml(task.id)}" data-next-status="doing" type="button">${tHtml("开始")}</button>`;
  } else if (task.status === "doing") {
    primaryOpsHtml = `<button class="dispatch-pill-btn is-primary" data-dispatch-status="${escapeHtml(task.id)}" data-next-status="done" type="button">${tHtml("完成")}</button>`;
  } else if (task.status === "blocked") {
    primaryOpsHtml = `<button class="dispatch-pill-btn is-primary" data-dispatch-status="${escapeHtml(task.id)}" data-next-status="doing" type="button">${tHtml("开始")}</button>`;
  } else if (task.status === "done") {
    primaryOpsHtml = `<button class="dispatch-pill-btn is-primary" data-dispatch-status="${escapeHtml(task.id)}" data-next-status="todo" type="button">${tHtml("重开")}</button>`;
  } else if (task.status === "failed") {
    primaryOpsHtml = canSendNow
      ? `<button class="dispatch-pill-btn is-primary" data-dispatch-send="${escapeHtml(task.id)}" type="button" ${isSending ? "disabled" : ""}>${escapeHtml(sendBtnLabel)}</button>`
      : `<button class="dispatch-pill-btn is-primary" data-dispatch-status="${escapeHtml(task.id)}" data-next-status="todo" type="button">${tHtml("重开")}</button>`;
  }

  const tagsHtml =
    task.tags.length > 0
      ? `<div class="dispatch-card-tags">${task.tags
          .map(
            (tg) =>
              `<button class="dispatch-tag-pill ${filterState.tag.toLowerCase() === tg.toLowerCase() ? "active" : ""}" data-dispatch-filter-tag="${escapeHtml(tg)}" type="button">#${escapeHtml(tg)}</button>`
          )
          .join("")}</div>`
      : "";

  const limitConfirmHtml =
    isLimitConfirming && pendingStatusLimit
      ? `<div class="dispatch-inline-warn">
          <span>${escapeHtml(
            t(
              "「{0}」当前进行中已达 {1}/{2}，确认仍要设为进行中？",
              pendingStatusLimit.assigneeLabel,
              pendingStatusLimit.doingCount,
              ledger.softDoingLimit
            )
          )}</span>
          <div class="dispatch-inline-warn-ops">
            <button class="dispatch-pill-btn is-warn" data-dispatch-confirm-status-limit="${escapeHtml(task.id)}" type="button">${tHtml("仍设为进行中")}</button>
            <button class="dispatch-pill-btn is-ghost" data-dispatch-cancel-status-limit="1" type="button">${tHtml("取消")}</button>
          </div>
        </div>`
      : "";

  const noteHtml = noteEditing
    ? `<div class="dispatch-card-note-editor">
        <textarea id="dispatch-card-note-${escapeHtml(task.id)}" class="dispatch-textarea is-compact" data-dispatch-card-note-input="${escapeHtml(task.id)}" rows="2" placeholder="${tHtml("填写执行结果、产出链接或失败原因…")}">${escapeHtml(draftNote)}</textarea>
        <div class="dispatch-note-editor-ops">
          <button class="dispatch-pill-btn is-primary" data-dispatch-save-note="${escapeHtml(task.id)}" type="button">${tHtml("保存备注")}</button>
          <button class="dispatch-pill-btn is-ghost" data-dispatch-cancel-note="1" type="button">${tHtml("取消")}</button>
        </div>
      </div>`
    : task.note.trim()
      ? `<div class="dispatch-card-note" data-dispatch-edit-note="${escapeHtml(task.id)}" title="${tHtml("点击编辑备注")}">
          <span class="dispatch-card-note-label">${tHtml("备注")}</span>
          <span class="dispatch-card-note-text">${escapeHtml(task.note.trim())}</span>
        </div>`
      : "";

  const historyHtml = historyOpen
    ? `<div class="dispatch-history-box">
        <div class="dispatch-history-title">${tHtml("流转历史")} (${task.history.length})</div>
        ${
          task.history.length === 0
            ? `<div class="dispatch-history-empty">${tHtml("暂无记录")}</div>`
            : `<ul class="dispatch-history-list">${task.history
                .slice()
                .reverse()
                .map(
                  (h) => `
                  <li class="dispatch-history-item is-${escapeHtml(h.action)}">
                    <span class="dispatch-history-time">${escapeHtml(formatDispatchTime(h.at))}</span>
                    <span class="dispatch-history-badge">${escapeHtml(historyActionLabel(h.action))}</span>
                    <span class="dispatch-history-detail">${escapeHtml(h.detail)}</span>
                  </li>
                `
                )
                .join("")}</ul>`
        }
      </div>`
    : "";

  const channelPillClass = info.canRealSend ? "is-real" : "is-ledger";
  const timeTip = task.sentAt
    ? t("创建 {0} · 发送 {1}", formatDispatchTime(task.createdAt), formatDispatchTime(task.sentAt))
    : t("创建 {0} · 更新 {1}", formatDispatchTime(task.createdAt), formatDispatchTime(task.updatedAt));

  return `
    <article
      class="dispatch-card status-${escapeHtml(task.status)} priority-${escapeHtml(task.priority)} ${isPulsing ? "is-pulsing" : ""} ${isHighlighted ? "is-highlighted" : ""} ${isEntering ? "is-entering" : ""}"
      data-task-id="${escapeHtml(task.id)}"
      draggable="true"
    >
      <div class="dispatch-card-top">
        <div class="dispatch-card-title-wrap">
          <span class="dispatch-priority-dot is-${escapeHtml(task.priority)}" title="${escapeHtml(priorityLabel(task.priority))}" aria-label="${escapeHtml(priorityLabel(task.priority))}"></span>
          <h4 class="dispatch-card-title" title="${escapeHtml(task.title)}">${escapeHtml(task.title)}</h4>
        </div>
        <div class="dispatch-card-top-right">
          <span class="dispatch-status-badge is-${escapeHtml(task.status)}">${escapeHtml(statusLabel(task.status))}</span>
          <div class="dispatch-card-more">
            <button
              class="dispatch-card-more-btn ${menuOpen ? "is-open" : ""}"
              type="button"
              aria-haspopup="menu"
              aria-expanded="${menuOpen ? "true" : "false"}"
              aria-label="${tHtml("更多操作")}"
              data-dispatch-toggle-menu="${escapeHtml(task.id)}"
            >⋯</button>
            ${menuHtml}
          </div>
        </div>
      </div>

      ${contentPreview ? `<p class="dispatch-card-content" title="${escapeHtml(contentPreview)}">${escapeHtml(contentPreview)}</p>` : ""}

      <div class="dispatch-card-assignee">
        ${renderAvatarHtml(info, "sm")}
        <div class="dispatch-card-assignee-meta">
          <span class="dispatch-card-assignee-name" title="${escapeHtml(info.label)}">${escapeHtml(info.label)}</span>
          ${info.shortProvider ? `<span class="dispatch-provider-chip">${info.providerLogoHtml ? `<span class="dispatch-provider-logo-slot">${info.providerLogoHtml}</span>` : ""}<span>${escapeHtml(info.shortProvider)}</span></span>` : ""}
        </div>
        <span class="dispatch-channel-badge ${channelPillClass}">${escapeHtml(info.channelHint)}</span>
      </div>

      ${tagsHtml}
      ${noteHtml}
      ${limitConfirmHtml}

      <div class="dispatch-card-meta">
        <span class="dispatch-card-time" title="${escapeHtml(timeTip)}">${escapeHtml(formatDispatchTime(task.updatedAt))}</span>
        <span class="dispatch-fp-pill" title="${escapeHtml(t("防撞指纹：{0}", task.fingerprint))}">#${escapeHtml(shortFp)}</span>
      </div>

      <div class="dispatch-card-primary-ops">
        ${primaryOpsHtml}
      </div>

      ${historyHtml}
    </article>
  `;
}

function renderBoardHtml(): string {
  const hasAnyTask = ledger.tasks.length > 0;
  if (!hasAnyTask) {
    return `
      <div class="dispatch-empty-board">
        <div class="dispatch-empty-icon" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="2"/><path d="M9 12h6"/><path d="M9 16h4"/></svg>
        </div>
        <h3 class="dispatch-empty-title">${tHtml("派单账本还是空的")}</h3>
        <p class="dispatch-empty-desc">${tHtml("在这里把任务一键分给多个子账号。系统会自动计算任务指纹，防止把同一单重复派给同一个账号，也会提醒并发超限。")}</p>
        <div class="dispatch-empty-actions">
          <button id="dispatch-empty-focus-btn" class="dispatch-pill-btn is-primary" type="button">${tHtml("新建第一单 →")}</button>
        </div>
      </div>
    `;
  }

  const filtered = ledger.tasks.filter(matchesFilters);
  if (filtered.length === 0) {
    return `
      <div class="dispatch-empty-board is-filtered">
        <h3 class="dispatch-empty-title">${tHtml("没有匹配当前筛选条件的任务")}</h3>
        <p class="dispatch-empty-desc">${tHtml("可以调整关键词、指派人或状态筛选。")}</p>
        <div class="dispatch-empty-actions">
          <button id="dispatch-clear-filters-btn" class="dispatch-pill-btn is-primary-soft" type="button">${tHtml("清空筛选")}</button>
        </div>
      </div>
    `;
  }

  const priorityRank: Record<DispatchPriority, number> = {
    high: 0,
    normal: 1,
    low: 2,
  };

  return `
    <div class="dispatch-kanban">
      ${LANE_DEFS.map((lane) => {
        const laneTasks = filtered
          .filter((item) => lane.statuses.includes(item.status))
          .sort((a, b) => {
            if (lane.id !== "done" && priorityRank[a.priority] !== priorityRank[b.priority]) {
              return priorityRank[a.priority] - priorityRank[b.priority];
            }
            return b.updatedAt - a.updatedAt;
          });
        return `
          <section class="dispatch-lane is-lane-${lane.id}" data-dispatch-lane="${lane.id}" data-drop-status="${lane.dropStatus}">
            <header class="dispatch-lane-head">
              <div class="dispatch-lane-title-wrap">
                <span class="dispatch-lane-dot is-${lane.id}" aria-hidden="true"></span>
                <h3 class="dispatch-lane-title">${tHtml(lane.titleKey)}</h3>
              </div>
              <span class="dispatch-lane-count">${laneTasks.length}</span>
            </header>
            <div class="dispatch-col-cards" data-dispatch-scroll-id="lane:${lane.id}">
              ${
                laneTasks.length === 0
                  ? `<div class="dispatch-lane-empty">${tHtml("拖拽卡片到此处")}</div>`
                  : laneTasks.map(renderTaskCardHtml).join("")
              }
            </div>
          </section>
        `;
      }).join("")}
    </div>
  `;
}

function renderAssigneePickerListHtml(input: DispatchRenderInput): string {
  const q = formDraft.assigneeFilter.trim().toLowerCase();
  const hasAnyMember = input.accounts.length > 0 || input.externalAgents.length > 0;

  if (!hasAnyMember) {
    return `
      <div class="dispatch-no-accounts">
        <div class="dispatch-no-accounts-title">${tHtml("还没有可用账号")}</div>
        <div class="dispatch-no-accounts-desc">${tHtml("请先在左侧添加 AI 账号或外部 API/CLI 成员；现在也可以先创建「未指派」任务留待后续分配。")}</div>
      </div>
    `;
  }

  const filteredAccounts = input.accounts.filter((acc) => {
    if (!q) return true;
    return (
      acc.alias.toLowerCase().includes(q) ||
      acc.providerShortName.toLowerCase().includes(q) ||
      acc.providerId.toLowerCase().includes(q)
    );
  });

  const filteredExternals = input.externalAgents.filter((ext) => {
    if (!q) return true;
    return (
      ext.name.toLowerCase().includes(q) ||
      ext.model.toLowerCase().includes(q) ||
      ext.kind.toLowerCase().includes(q)
    );
  });

  const batchSet = new Set(formDraft.batchTargetKeys);

  const unassignedRow =
    !formDraft.batchMode && !q
      ? `
        <button
          class="dispatch-assignee-opt ${formDraft.assigneeKey === "unassigned" ? "active" : ""}"
          data-dispatch-pick-assignee="unassigned"
          type="button"
        >
          <span class="dispatch-avatar is-sm is-unassigned">?</span>
          <div class="dispatch-assignee-opt-main">
            <div class="dispatch-assignee-opt-top">
              <span class="dispatch-assignee-opt-name">${tHtml("暂不指派（留待派）")}</span>
            </div>
            <div class="dispatch-assignee-opt-sub">${tHtml("先记入待派栏，稍后再分给具体账号")}</div>
          </div>
          <span class="dispatch-channel-badge is-ledger">${tHtml("仅记账")}</span>
        </button>
      `
      : "";

  const accountRows = filteredAccounts
    .map((acc) => {
      const key = `acc:${acc.providerId}:${acc.uuid}`;
      const selected = formDraft.batchMode
        ? batchSet.has(key)
        : formDraft.assigneeKey === key;
      const doingCount = countDoingForAssignee(
        { kind: "account", providerId: acc.providerId, uuid: acc.uuid },
        formDraft.editingTaskId ?? undefined
      );
      const overLimit = doingCount >= ledger.softDoingLimit;
      const channelText = acc.canRealSend
        ? t("⚡ 可真发")
        : acc.isProtocolProvider
          ? t("需登录 · 仅记账")
          : t("网页 · 仅记账");

      return `
        <button
          class="dispatch-assignee-opt ${selected ? "active" : ""} ${overLimit ? "is-busy" : ""}"
          ${formDraft.batchMode ? `data-dispatch-batch-toggle="${escapeHtml(key)}"` : `data-dispatch-pick-assignee="${escapeHtml(key)}"`}
          type="button"
        >
          ${
            formDraft.batchMode
              ? `<span class="dispatch-check-box ${selected ? "checked" : ""}" aria-hidden="true">${selected ? "✓" : ""}</span>`
              : ""
          }
          <span class="dispatch-avatar-wrap">
            ${
              acc.avatarUrl
                ? `<span class="dispatch-avatar is-sm has-photo"><img src="${escapeHtml(acc.avatarUrl)}" alt="" class="wx-avatar-img" data-avatar-fallback="${escapeHtml(acc.avatarText)}" /></span>`
                : `<span class="dispatch-avatar is-sm is-account">${escapeHtml(acc.avatarText)}</span>`
            }
            <span class="dispatch-presence-dot is-${escapeHtml(acc.presenceState)}" title="${escapeHtml(acc.presenceLabel)}"></span>
          </span>
          <div class="dispatch-assignee-opt-main">
            <div class="dispatch-assignee-opt-top">
              <span class="dispatch-assignee-opt-name" title="${escapeHtml(acc.alias)}">${escapeHtml(acc.alias)}</span>
              <span class="dispatch-provider-chip">${acc.providerLogoHtml ? `<span class="dispatch-provider-logo-slot">${acc.providerLogoHtml}</span>` : ""}<span>${escapeHtml(acc.providerShortName)}</span></span>
            </div>
            <div class="dispatch-assignee-opt-sub">
              <span>${escapeHtml(acc.presenceLabel)}</span>
              <span class="dispatch-load-pill ${overLimit ? "is-over" : ""}">${escapeHtml(t("进行中 {0}/{1}", doingCount, ledger.softDoingLimit))}</span>
            </div>
          </div>
          <span class="dispatch-channel-badge ${acc.canRealSend ? "is-real" : "is-ledger"}">${escapeHtml(channelText)}</span>
        </button>
      `;
    })
    .join("");

  const externalRows = filteredExternals
    .map((ext) => {
      const key = `ext:${ext.id}`;
      const selected = formDraft.batchMode
        ? batchSet.has(key)
        : formDraft.assigneeKey === key;
      const doingCount = countDoingForAssignee(
        { kind: "external", id: ext.id },
        formDraft.editingTaskId ?? undefined
      );
      const overLimit = doingCount >= ledger.softDoingLimit;
      const initial = Array.from(ext.name.trim())[0]?.toUpperCase() || "A";
      const kindTag = ext.kind === "openai_api" ? "API" : "CLI";

      return `
        <button
          class="dispatch-assignee-opt ${selected ? "active" : ""} ${overLimit ? "is-busy" : ""}"
          ${formDraft.batchMode ? `data-dispatch-batch-toggle="${escapeHtml(key)}"` : `data-dispatch-pick-assignee="${escapeHtml(key)}"`}
          type="button"
        >
          ${
            formDraft.batchMode
              ? `<span class="dispatch-check-box ${selected ? "checked" : ""}" aria-hidden="true">${selected ? "✓" : ""}</span>`
              : ""
          }
          <span class="dispatch-avatar-wrap">
            <span class="dispatch-avatar is-sm is-ext">${escapeHtml(initial)}</span>
            <span class="dispatch-presence-dot is-external" title="${escapeHtml(kindTag)}"></span>
          </span>
          <div class="dispatch-assignee-opt-main">
            <div class="dispatch-assignee-opt-top">
              <span class="dispatch-assignee-opt-name" title="${escapeHtml(ext.name)}">${escapeHtml(ext.name)}</span>
              <span class="dispatch-provider-chip is-ext">${kindTag}</span>
            </div>
            <div class="dispatch-assignee-opt-sub">
              <span>${escapeHtml(ext.model || kindTag)}</span>
              <span class="dispatch-load-pill ${overLimit ? "is-over" : ""}">${escapeHtml(t("进行中 {0}/{1}", doingCount, ledger.softDoingLimit))}</span>
            </div>
          </div>
          <span class="dispatch-channel-badge is-ledger">${tHtml("外部 · 仅记账")}</span>
        </button>
      `;
    })
    .join("");

  if (!unassignedRow && !accountRows && !externalRows) {
    return `<div class="dispatch-picker-empty">${tHtml("没有匹配的账号")}</div>`;
  }

  return `${unassignedRow}${accountRows}${externalRows}`;
}

function renderLiveGuardHtml(): string {
  const title = formDraft.title.trim();
  const content = formDraft.content.trim();
  if (!title && !content) {
    return `<div class="dispatch-live-guard is-idle">${tHtml("输入标题或提示词后自动进行防撞指纹校验")}</div>`;
  }
  const fp = computeTaskFingerprint(title, content);
  const shortFp = fp.replace(/^fp_/, "").slice(0, 6);

  if (formDraft.batchMode && !formDraft.editingTaskId) {
    const targets = formDraft.batchTargetKeys
      .map(keyToAssignee)
      .filter((x): x is NonNullable<DispatchAssignee> => x !== null);
    if (targets.length === 0) {
      return `<div class="dispatch-live-guard is-idle">${escapeHtml(t("指纹 #{0} · 请勾选至少 1 个派发账号", shortFp))}</div>`;
    }
    let blockedCount = 0;
    let warnCount = 0;
    for (const target of targets) {
      const res = evaluateCollision(fp, target);
      if (res.kind === "blocked") blockedCount += 1;
      else if (res.kind === "warn") warnCount += 1;
    }
    if (blockedCount > 0) {
      return `<div class="dispatch-live-guard is-blocked">${escapeHtml(t("指纹 #{0} · 预检：{1} 个账号将被防撞拦截，{2} 个需二次确认", shortFp, blockedCount, warnCount))}</div>`;
    }
    if (warnCount > 0) {
      return `<div class="dispatch-live-guard is-warn">${escapeHtml(t("指纹 #{0} · 预检：{1} 个账号有防撞/并发提醒，提交时需确认", shortFp, warnCount))}</div>`;
    }
    return `<div class="dispatch-live-guard is-ok">${escapeHtml(t("指纹 #{0} · 预检通过：已选 {1} 个账号均无冲突", shortFp, targets.length))}</div>`;
  }

  const targetAssignee = keyToAssignee(formDraft.assigneeKey);
  const check = evaluateCollision(
    fp,
    targetAssignee,
    formDraft.editingTaskId ?? undefined
  );
  if (check.kind === "blocked" && check.sameAccountTask) {
    const info = resolveAssigneeInfo(targetAssignee);
    return `<div class="dispatch-live-guard is-blocked">
      <span>${escapeHtml(t("指纹 #{0} · 冲突：该任务已派给「{1}」（{2}），提交将被拦截", shortFp, info.label, statusLabel(check.sameAccountTask.status)))}</span>
      <button class="dispatch-inline-jump" data-dispatch-jump-task="${escapeHtml(check.sameAccountTask.id)}" type="button">${tHtml("查看原任务")}</button>
    </div>`;
  }
  if (check.kind === "warn") {
    const parts: string[] = [];
    if (check.otherFingerprintTasks.length > 0) {
      const names = Array.from(
        new Set(
          check.otherFingerprintTasks.map((item) => resolveAssigneeInfo(item.assignee).label)
        )
      )
        .slice(0, 3)
        .join("、");
      parts.push(t("同指纹已派给 {0}", names));
    }
    if (check.overDoingLimit) {
      parts.push(t("进行中已达 {0}/{1}", check.doingCount, ledger.softDoingLimit));
    }
    const firstHit = check.otherFingerprintTasks[0];
    return `<div class="dispatch-live-guard is-warn">
      <span>${escapeHtml(t("指纹 #{0} · 提醒：{1}", shortFp, parts.join("；")))}</span>
      ${firstHit ? `<button class="dispatch-inline-jump" data-dispatch-jump-task="${escapeHtml(firstHit.id)}" type="button">${tHtml("查看原任务")}</button>` : ""}
    </div>`;
  }
  return `<div class="dispatch-live-guard is-ok">${escapeHtml(t("指纹 #{0} · 防撞校验通过，未发现重复或超限", shortFp))}</div>`;
}

function renderFormAlertsHtml(): string {
  const blocks: string[] = [];

  if (alertBanner) {
    const shakeCls = alertBanner.shake ? "is-shake" : "";
    alertBanner.shake = false;
    blocks.push(`
      <div class="dispatch-alert is-${alertBanner.tone} ${shakeCls}" role="alert">
        <div class="dispatch-alert-body">
          <span>${escapeHtml(alertBanner.message)}</span>
          ${
            alertBanner.taskId
              ? `<button class="dispatch-pill-btn is-subtle" data-dispatch-jump-task="${escapeHtml(alertBanner.taskId)}" type="button">${tHtml("查看原任务")}</button>`
              : ""
          }
        </div>
        <button class="dispatch-alert-close" data-dispatch-dismiss-alert="1" type="button" aria-label="${tHtml("关闭提示")}">×</button>
      </div>
    `);
  }

  if (pendingSingleConfirm) {
    blocks.push(`
      <div class="dispatch-confirm-card is-warn" role="alert">
        <div class="dispatch-confirm-head">${tHtml("防撞二次确认")}</div>
        <ul class="dispatch-confirm-list">
          ${pendingSingleConfirm.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}
        </ul>
        <div class="dispatch-confirm-ops">
          <button class="dispatch-pill-btn is-warn" id="dispatch-single-confirm-yes" type="button">${tHtml("确认继续派发")}</button>
          ${
            pendingSingleConfirm.relatedTaskId
              ? `<button class="dispatch-pill-btn is-subtle" data-dispatch-jump-task="${escapeHtml(pendingSingleConfirm.relatedTaskId)}" type="button">${tHtml("查看原任务")}</button>`
              : ""
          }
          <button class="dispatch-pill-btn is-ghost" id="dispatch-single-confirm-no" type="button">${tHtml("取消")}</button>
        </div>
      </div>
    `);
  }

  if (pendingBatchConfirm) {
    const cCount = pendingBatchConfirm.clean.length;
    const wCount = pendingBatchConfirm.warned.length;
    const bCount = pendingBatchConfirm.blocked.length;
    blocks.push(`
      <div class="dispatch-confirm-card is-warn" role="alert">
        <div class="dispatch-confirm-head">${escapeHtml(t("批量派单防撞预检：无风险 {0} · 提醒 {1} · 拦截 {2}", cCount, wCount, bCount))}</div>
        <div class="dispatch-batch-eval-list">
          ${pendingBatchConfirm.blocked
            .map(
              (item) => `
              <div class="dispatch-batch-eval-row is-blocked">
                <span>⛔ ${escapeHtml(item.label)}：${escapeHtml(item.reasons.join("；"))}</span>
                ${item.existingTaskId ? `<button class="dispatch-inline-jump" data-dispatch-jump-task="${escapeHtml(item.existingTaskId)}" type="button">${tHtml("查看原任务")}</button>` : ""}
              </div>
            `
            )
            .join("")}
          ${pendingBatchConfirm.warned
            .map(
              (item) => `
              <div class="dispatch-batch-eval-row is-warn">
                <span>⚠ ${escapeHtml(item.label)}：${escapeHtml(item.reasons.join("；"))}</span>
                ${item.existingTaskId ? `<button class="dispatch-inline-jump" data-dispatch-jump-task="${escapeHtml(item.existingTaskId)}" type="button">${tHtml("查看原任务")}</button>` : ""}
              </div>
            `
            )
            .join("")}
        </div>
        <div class="dispatch-confirm-ops">
          <button class="dispatch-pill-btn is-warn" id="dispatch-batch-confirm-all" type="button">${escapeHtml(t("放行提醒项并派发 ({0})", cCount + wCount))}</button>
          ${
            cCount > 0
              ? `<button class="dispatch-pill-btn is-primary-soft" id="dispatch-batch-confirm-clean" type="button">${escapeHtml(t("仅派发无风险项 ({0})", cCount))}</button>`
              : ""
          }
          <button class="dispatch-pill-btn is-ghost" id="dispatch-batch-confirm-cancel" type="button">${tHtml("取消")}</button>
        </div>
      </div>
    `);
  }

  if (lastBatchSummary) {
    const s = lastBatchSummary;
    blocks.push(`
      <div class="dispatch-batch-summary">
        <div class="dispatch-batch-summary-head">
          <strong>${tHtml("批量派单汇总")}</strong>
          <button class="dispatch-alert-close" data-dispatch-dismiss-batch="1" type="button" aria-label="${tHtml("关闭提示")}">×</button>
        </div>
        <div class="dispatch-batch-summary-stats">
          <span class="dispatch-mini-stat is-ok">${escapeHtml(t("建单成功 {0}", s.createdCount))}</span>
          ${s.sentSuccessCount > 0 ? `<span class="dispatch-mini-stat is-real">${escapeHtml(t("⚡ 真发成功 {0}", s.sentSuccessCount))}</span>` : ""}
          ${s.sentFailedCount > 0 ? `<span class="dispatch-mini-stat is-blocked">${escapeHtml(t("真发失败 {0}", s.sentFailedCount))}</span>` : ""}
          ${s.ledgerOnlyCount > 0 ? `<span class="dispatch-mini-stat is-ledger">${escapeHtml(t("仅记账 {0}", s.ledgerOnlyCount))}</span>` : ""}
          ${s.confirmedWarningCount > 0 ? `<span class="dispatch-mini-stat is-warn">${escapeHtml(t("提醒确认 {0}", s.confirmedWarningCount))}</span>` : ""}
          ${s.blockedItems.length > 0 ? `<span class="dispatch-mini-stat is-blocked">${escapeHtml(t("防撞拦截 {0}", s.blockedItems.length))}</span>` : ""}
        </div>
        ${
          s.blockedItems.length > 0
            ? `<div class="dispatch-batch-detail-list">
                ${s.blockedItems
                  .map(
                    (b) => `<div class="dispatch-batch-eval-row is-blocked">
                      <span>⛔ ${escapeHtml(t("已拦截：{0}", b.label))}</span>
                      ${b.existingTaskId ? `<button class="dispatch-inline-jump" data-dispatch-jump-task="${escapeHtml(b.existingTaskId)}" type="button">${tHtml("查看原任务")}</button>` : ""}
                    </div>`
                  )
                  .join("")}
              </div>`
            : ""
        }
        ${
          s.failedItems.length > 0
            ? `<div class="dispatch-batch-detail-list">
                ${s.failedItems
                  .map(
                    (f) => `<div class="dispatch-batch-eval-row is-blocked">
                      <span>✕ ${escapeHtml(f.label)}：${escapeHtml(f.error)}</span>
                    </div>`
                  )
                  .join("")}
              </div>`
            : ""
        }
      </div>
    `);
  }

  return blocks.join("");
}

function renderImportBannerHtml(): string {
  if (!pendingImport) return "";
  const p = pendingImport;
  return `
    <div class="dispatch-import-banner" role="region" aria-label="${tHtml("导入账本防撞核对")}">
      <div class="dispatch-import-banner-head">
        <strong>${escapeHtml(t("导入文件「{0}」防撞核对", p.fileName))}</strong>
        <span class="dispatch-import-counts">${escapeHtml(
          t(
            "可直接导入 {0} 条 · 同 ID 跳过 {1} 条 · 同指纹提醒 {2} 条{3}",
            p.ready.length,
            p.skippedById,
            p.conflicts.length,
            p.invalidCount > 0 ? t(" · 无效忽略 {0} 条", p.invalidCount) : ""
          )
        )}</span>
      </div>
      <div class="dispatch-import-conflict-list">
        ${p.conflicts
          .slice(0, 6)
          .map((c) => {
            const existingAssignee = resolveAssigneeInfo(c.existing.assignee).label;
            return `
              <div class="dispatch-import-conflict-row">
                <span>⚠ ${escapeHtml(c.incoming.title)}</span>
                <span class="dispatch-import-conflict-meta">${escapeHtml(
                  t(
                    "与现有「{0}」（{1} · {2}）同指纹",
                    c.existing.title,
                    existingAssignee,
                    statusLabel(c.existing.status)
                  )
                )}</span>
                <button class="dispatch-inline-jump" data-dispatch-jump-task="${escapeHtml(c.existing.id)}" type="button">${tHtml("查看原任务")}</button>
              </div>
            `;
          })
          .join("")}
        ${
          p.conflicts.length > 6
            ? `<div class="dispatch-import-more">${escapeHtml(t("其余 {0} 条同指纹项已折叠", p.conflicts.length - 6))}</div>`
            : ""
        }
      </div>
      <div class="dispatch-import-ops">
        ${
          p.ready.length > 0
            ? `<button id="dispatch-import-skip-conflicts" class="dispatch-pill-btn is-primary" type="button">${escapeHtml(t("跳过同指纹，仅导入 {0} 条", p.ready.length))}</button>`
            : ""
        }
        <button id="dispatch-import-include-conflicts" class="dispatch-pill-btn is-warn" type="button">${escapeHtml(t("全部导入 ({0} 条)", p.ready.length + p.conflicts.length))}</button>
        <button id="dispatch-import-cancel" class="dispatch-pill-btn is-ghost" type="button">${tHtml("取消导入")}</button>
      </div>
    </div>
  `;
}

function renderInnerDispatchHtml(input: DispatchRenderInput): string {
  const stats = computeStats();
  const allTags = collectAllTags();
  const isEditing = Boolean(formDraft.editingTaskId);
  const selectedSingleAssignee = keyToAssignee(formDraft.assigneeKey);
  const selectedSingleInfo = resolveAssigneeInfo(selectedSingleAssignee, input);

  const selectedBatchAccounts = formDraft.batchTargetKeys
    .map(keyToAssignee)
    .filter((a): a is NonNullable<DispatchAssignee> => a !== null);
  const batchRealSendCount = selectedBatchAccounts.filter(
    (a) => resolveAssigneeInfo(a, input).canRealSend
  ).length;
  const totalRealSendAvailable = input.accounts.filter((a) => a.canRealSend).length;

  const filterAssigneeOptions: string[] = [
    `<option value="all" ${filterState.assigneeKey === "all" ? "selected" : ""}>${tHtml("全部指派人")}</option>`,
    `<option value="unassigned" ${filterState.assigneeKey === "unassigned" ? "selected" : ""}>${tHtml("未指派")}</option>`,
  ];
  for (const acc of input.accounts) {
    const key = `acc:${acc.providerId}:${acc.uuid}`;
    filterAssigneeOptions.push(
      `<option value="${escapeHtml(key)}" ${filterState.assigneeKey === key ? "selected" : ""}>${escapeHtml(`${acc.providerShortName} · ${acc.alias}`)}</option>`
    );
  }
  for (const ext of input.externalAgents) {
    const key = `ext:${ext.id}`;
    filterAssigneeOptions.push(
      `<option value="${escapeHtml(key)}" ${filterState.assigneeKey === key ? "selected" : ""}>${escapeHtml(`${ext.kind === "openai_api" ? "API" : "CLI"} · ${ext.name}`)}</option>`
    );
  }

  const hasActiveFilters = Boolean(
    filterState.query.trim() ||
      filterState.status !== "all" ||
      filterState.assigneeKey !== "all" ||
      filterState.tag
  );

  const parsedDraftTags = parseTagsInput(formDraft.tagsText);

  return `
    <header class="dispatch-header">
      <div class="dispatch-header-left">
        <div class="dispatch-title-row">
          <h2 class="dispatch-page-title">${tHtml("派单防撞账本")}</h2>
          <span class="dispatch-version-pill">v${DISPATCH_SCHEMA_VERSION}</span>
          <button id="dispatch-rules-toggle-btn" class="dispatch-pill-btn is-ghost ${rulesHelpOpen ? "active" : ""}" type="button">${tHtml("防撞规则说明")}</button>
        </div>
        <p class="dispatch-page-sub">${tHtml("主控派单台账 · 自动指纹防重 · 协议已登录号支持直发，网页/外部成员清晰区分仅记账")}</p>
      </div>

      <div class="dispatch-header-right">
        <div class="dispatch-stats-group" role="region" aria-label="${tHtml("派单统计")}">
          <div class="dispatch-stat-pill is-active" title="${escapeHtml(t("已派/进行中 {0} · 待派 {1} · 阻塞/失败 {2}", stats.inProgress, stats.todoCount, stats.blockedCount))}">
            <span class="dispatch-stat-num">${stats.inProgress}</span>
            <span class="dispatch-stat-label">${tHtml("进行中")}</span>
          </div>
          <div class="dispatch-stat-pill is-done">
            <span class="dispatch-stat-num">${stats.doneToday}</span>
            <span class="dispatch-stat-label">${tHtml("今日完成")}</span>
          </div>
          <div class="dispatch-stat-pill is-blocked">
            <span class="dispatch-stat-num">${stats.blockedCollisions}</span>
            <span class="dispatch-stat-label">${tHtml("防撞拦截")}</span>
          </div>
        </div>

        <div class="dispatch-toolbar-actions">
          <div class="dispatch-limit-stepper" title="${tHtml("同一账号同时处于「进行中」的软上限，超出时会提醒确认")}">
            <span class="dispatch-limit-label">${tHtml("单号并发上限")}</span>
            <button id="dispatch-limit-dec" class="dispatch-step-btn" type="button" ${ledger.softDoingLimit <= MIN_SOFT_DOING_LIMIT ? "disabled" : ""} aria-label="${tHtml("减少并发上限")}">−</button>
            <span class="dispatch-limit-val">${ledger.softDoingLimit}</span>
            <button id="dispatch-limit-inc" class="dispatch-step-btn" type="button" ${ledger.softDoingLimit >= MAX_SOFT_DOING_LIMIT ? "disabled" : ""} aria-label="${tHtml("增加并发上限")}">+</button>
          </div>
          <button id="dispatch-export-btn" class="dispatch-pill-btn is-subtle" type="button" ${ledger.tasks.length === 0 ? "disabled" : ""}>${tHtml("导出 JSON")}</button>
          <button id="dispatch-import-btn" class="dispatch-pill-btn is-subtle" type="button">${tHtml("导入 JSON")}</button>
          <input id="dispatch-import-file-input" type="file" accept=".json,application/json" hidden />
        </div>
      </div>
    </header>

    ${
      rulesHelpOpen
        ? `<section class="dispatch-rules-panel">
            <div class="dispatch-rule-item">
              <span class="dispatch-rule-badge is-blocked">${tHtml("强拦截")}</span>
              <div>
                <strong>${tHtml("同指纹 + 同账号")}</strong>
                <p>${tHtml("标题与正文归一化后生成防撞指纹。若同一账号已有同指纹任务处于待派/已发/进行中，自动拦截并定位原任务，防止重复刷单。")}</p>
              </div>
            </div>
            <div class="dispatch-rule-item">
              <span class="dispatch-rule-badge is-warn">${tHtml("黄牌确认")}</span>
              <div>
                <strong>${tHtml("同指纹 + 不同账号")}</strong>
                <p>${tHtml("允许有意多号并行对比，但会弹出黄色防撞提醒并要求二次确认。")}</p>
              </div>
            </div>
            <div class="dispatch-rule-item">
              <span class="dispatch-rule-badge is-info">${tHtml("并发软上限")}</span>
              <div>
                <strong>${tHtml("单账号同时进行中上限（当前 {0}）", ledger.softDoingLimit)}</strong>
                <p>${tHtml("当目标账号进行中任务达到上限时发出提醒，可随时在右上角调节上限。")}</p>
              </div>
            </div>
            <div class="dispatch-rule-item">
              <span class="dispatch-rule-badge is-real">${tHtml("通道区分")}</span>
              <div>
                <strong>${tHtml("⚡ 协议可真发 vs 仅记账")}</strong>
                <p>${tHtml("仅已登录的协议账号（Muse/Hark/Cue/小豆/Dot/Gemini）支持一键真实发送；网页渠道与外部 API/CLI 仅记账并提供「打开去发」入口。")}</p>
              </div>
            </div>
          </section>`
        : ""
    }

    ${renderImportBannerHtml()}

    <div class="dispatch-filter-bar">
      <div class="dispatch-search-wrap">
        <span class="dispatch-search-icon" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        </span>
        <input id="dispatch-search-input" class="dispatch-search-input" type="text" placeholder="${tHtml("搜索任务标题、正文、标签、备注或指派人…")}" value="${escapeHtml(filterState.query)}" autocomplete="off" />
        <button id="dispatch-search-clear-btn" class="dispatch-input-clear" type="button" aria-label="${tHtml("清除搜索")}" ${filterState.query ? "" : "hidden"}>×</button>
      </div>

      <select id="dispatch-filter-assignee" class="dispatch-select" aria-label="${tHtml("按指派人筛选")}">
        ${filterAssigneeOptions.join("")}
      </select>

      <div class="dispatch-status-pills" role="tablist" aria-label="${tHtml("按状态筛选")}">
        ${(
          [
            ["all", "全部"],
            ["todo", "待派"],
            ["sent", "已发送"],
            ["doing", "进行中"],
            ["blocked", "阻塞"],
            ["failed", "失败"],
            ["done", "已完成"],
          ] as const
        )
          .map(
            ([val, lbl]) =>
              `<button class="dispatch-filter-chip ${filterState.status === val ? "active" : ""}" data-dispatch-filter-status="${val}" type="button">${tHtml(lbl)}</button>`
          )
          .join("")}
      </div>

      <div class="dispatch-filter-right" data-dispatch-filter-summary="1">
        ${
          hasActiveFilters
            ? `<button id="dispatch-reset-filters-btn" class="dispatch-link-btn" type="button">${tHtml("重置筛选")}</button>`
            : ""
        }
      </div>
    </div>

    ${
      allTags.length > 0
        ? `<div class="dispatch-tag-filter-row">
            <span class="dispatch-tag-filter-label">${tHtml("标签")}</span>
            ${allTags
              .map(
                (tg) =>
                  `<button class="dispatch-tag-pill ${filterState.tag.toLowerCase() === tg.toLowerCase() ? "active" : ""}" data-dispatch-filter-tag="${escapeHtml(tg)}" type="button">#${escapeHtml(tg)}</button>`
              )
              .join("")}
          </div>`
        : ""
    }

    <div class="dispatch-main-grid">
      <section class="dispatch-board-col" data-dispatch-board-area="1" data-dispatch-scroll-id="board">
        ${renderBoardHtml()}
      </section>

      <aside class="dispatch-form-col">
        <div class="dispatch-form-card">
          <div class="dispatch-form-head">
            <h3 class="dispatch-form-title">${isEditing ? tHtml("编辑派单任务") : tHtml("新建派单")}</h3>
            ${
              isEditing
                ? `<button id="dispatch-cancel-edit-btn" class="dispatch-pill-btn is-ghost" type="button">${tHtml("取消编辑")}</button>`
                : `<div class="dispatch-mode-seg" role="group" aria-label="${tHtml("派单模式")}">
                    <button class="dispatch-mode-btn ${!formDraft.batchMode ? "active" : ""}" data-dispatch-form-mode="single" type="button">${tHtml("单人派单")}</button>
                    <button class="dispatch-mode-btn ${formDraft.batchMode ? "active" : ""}" data-dispatch-form-mode="batch" type="button">${tHtml("批量派单")}</button>
                  </div>`
            }
          </div>

          <div class="dispatch-form-body" data-dispatch-scroll-id="form">
            <div class="dispatch-field">
              <label class="dispatch-label" for="dispatch-title-input">${tHtml("任务标题")} <span class="dispatch-req">*</span></label>
              <input id="dispatch-title-input" class="dispatch-input" type="text" maxlength="200" placeholder="${tHtml("例如：整理竞品功能对比表")}" value="${escapeHtml(formDraft.title)}" autocomplete="off" />
            </div>

            <div class="dispatch-field">
              <label class="dispatch-label" for="dispatch-content-input">${tHtml("任务正文 / 提示词")}</label>
              <textarea id="dispatch-content-input" class="dispatch-textarea" rows="4" maxlength="20000" placeholder="${tHtml("输入要发给子账号的完整指令或提示词（真发时发送正文；正文留空则发送标题）")}">${escapeHtml(formDraft.content)}</textarea>
            </div>

            <div class="dispatch-field-row">
              <div class="dispatch-field is-priority">
                <span class="dispatch-label">${tHtml("优先级")}</span>
                <div class="dispatch-priority-seg" role="group" aria-label="${tHtml("优先级")}">
                  ${(
                    [
                      ["low", "低"],
                      ["normal", "普通"],
                      ["high", "高"],
                    ] as const
                  )
                    .map(
                      ([pVal, pLbl]) =>
                        `<button class="dispatch-prio-btn is-${pVal} ${formDraft.priority === pVal ? "active" : ""}" data-dispatch-priority="${pVal}" type="button"><i class="dispatch-priority-dot is-${pVal}"></i>${tHtml(pLbl)}</button>`
                    )
                    .join("")}
                </div>
              </div>

              <div class="dispatch-field is-tags">
                <label class="dispatch-label" for="dispatch-tags-input">${tHtml("标签")}</label>
                <input id="dispatch-tags-input" class="dispatch-input" type="text" maxlength="160" placeholder="${tHtml("逗号或空格分隔，如：调研,日报")}" value="${escapeHtml(formDraft.tagsText)}" autocomplete="off" />
              </div>
            </div>

            <div id="dispatch-tags-preview" class="dispatch-tags-preview">
              ${parsedDraftTags.map((tg) => `<span class="dispatch-tag-pill is-static">#${escapeHtml(tg)}</span>`).join("")}
            </div>

            ${
              isEditing
                ? `<div class="dispatch-field">
                    <label class="dispatch-label" for="dispatch-note-input">${tHtml("结果 / 备注回填")}</label>
                    <textarea id="dispatch-note-input" class="dispatch-textarea is-compact" rows="2" maxlength="4000" placeholder="${tHtml("记录执行产出、结论或阻断点")}">${escapeHtml(formDraft.note)}</textarea>
                  </div>`
                : ""
            }

            <div class="dispatch-field dispatch-assignee-field">
              <div class="dispatch-assignee-head">
                <span class="dispatch-label">${
                  formDraft.batchMode && !isEditing
                    ? escapeHtml(t("批量勾选指派账号（已选 {0}）", selectedBatchAccounts.length))
                    : tHtml("指派账号")
                }</span>
                ${
                  formDraft.batchMode && !isEditing
                    ? `<div class="dispatch-batch-quick-ops">
                        <button id="dispatch-batch-pick-realsend" class="dispatch-link-btn" type="button" ${totalRealSendAvailable === 0 ? "disabled" : ""}>${tHtml("全选可真发")}</button>
                        <button id="dispatch-batch-pick-all" class="dispatch-link-btn" type="button" ${input.accounts.length + input.externalAgents.length === 0 ? "disabled" : ""}>${tHtml("全选")}</button>
                        <button id="dispatch-batch-pick-clear" class="dispatch-link-btn" type="button" ${formDraft.batchTargetKeys.length === 0 ? "disabled" : ""}>${tHtml("清空")}</button>
                      </div>`
                    : ""
                }
              </div>

              ${
                input.accounts.length + input.externalAgents.length > 5
                  ? `<input id="dispatch-assignee-filter-input" class="dispatch-input is-sm" type="text" placeholder="${tHtml("筛选账号名或平台…")}" value="${escapeHtml(formDraft.assigneeFilter)}" autocomplete="off" />`
                  : ""
              }

              <div class="dispatch-assignee-list" data-dispatch-assignee-list="1" data-dispatch-scroll-id="assignee-list">
                ${renderAssigneePickerListHtml(input)}
              </div>
            </div>

            <div id="dispatch-live-guard">${renderLiveGuardHtml()}</div>
            <div id="dispatch-form-alerts">${renderFormAlertsHtml()}</div>
          </div>

          <div class="dispatch-form-footer">
            ${
              isEditing
                ? `<button id="dispatch-submit-save-btn" class="dispatch-pill-btn is-primary is-lg" type="button">${tHtml("保存修改")}</button>
                   <button id="dispatch-reset-form-btn" class="dispatch-pill-btn is-subtle is-lg" type="button">${tHtml("取消")}</button>`
                : formDraft.batchMode
                  ? `<button id="dispatch-batch-submit-send-btn" class="dispatch-pill-btn is-primary is-lg" type="button" ${selectedBatchAccounts.length === 0 || batchRealSendCount === 0 ? "disabled" : ""} title="${escapeHtml(t("对已登录协议账号立即真发，其余账号记入账本"))}">${escapeHtml(t("批量派单并真发 (可发 {0}/{1})", batchRealSendCount, selectedBatchAccounts.length))}</button>
                     <button id="dispatch-batch-submit-ledger-btn" class="dispatch-pill-btn is-subtle is-lg" type="button" ${selectedBatchAccounts.length === 0 ? "disabled" : ""}>${escapeHtml(t("批量仅记账 ({0})", selectedBatchAccounts.length))}</button>`
                  : selectedSingleInfo.canRealSend
                    ? `<button id="dispatch-submit-send-btn" class="dispatch-pill-btn is-primary is-lg" type="button">${tHtml("⚡ 派单并立即发送")}</button>
                       <button id="dispatch-submit-ledger-btn" class="dispatch-pill-btn is-subtle is-lg" type="button">${tHtml("仅记账保存")}</button>`
                    : `<div class="dispatch-footer-stack">
                        <button id="dispatch-submit-ledger-btn" class="dispatch-pill-btn is-primary is-lg" type="button">${tHtml("保存派单（仅记账）")}</button>
                        ${
                          selectedSingleAssignee !== null
                            ? `<span class="dispatch-footer-note">${tHtml("当前所选为网页渠道/未登录/外部成员，保存后可点「打开去发」手动发送")}</span>`
                            : ""
                        }
                      </div>`
            }
          </div>
        </div>
      </aside>
    </div>
  `;
}

export function renderDispatchHtml(input: DispatchRenderInput): string {
  lastRenderInput = input;
  return `<div class="dispatch-wrap" data-dispatch-root="1">${renderInnerDispatchHtml(input)}</div>`;
}

// ---------- Scroll Preservation & In-Place Re-render ----------
function captureDispatchScrolls(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>("[data-dispatch-scroll-id]").forEach((el) => {
    const key = el.dataset.dispatchScrollId;
    if (key) {
      savedScrollPositions.set(key, el.scrollTop);
    }
  });
}

function restoreDispatchScrolls(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>("[data-dispatch-scroll-id]").forEach((el) => {
    const key = el.dataset.dispatchScrollId;
    if (!key) return;
    const prev = savedScrollPositions.get(key);
    if (typeof prev === "number" && prev > 0) {
      el.scrollTop = prev;
    }
  });
}

function rerenderDispatchInPlace(): void {
  const root = document.querySelector<HTMLElement>("[data-dispatch-root='1']");
  if (!root) return;
  captureDispatchScrolls(root);

  const ae = document.activeElement;
  const savedSelection =
    (ae instanceof HTMLInputElement || ae instanceof HTMLTextAreaElement) &&
    root.contains(ae) &&
    ae.id
      ? {
          id: ae.id,
          start: ae.selectionStart,
          end: ae.selectionEnd,
          direction: ae.selectionDirection,
        }
      : null;

  root.dataset.dispatchBound = "0";
  root.innerHTML = renderInnerDispatchHtml(lastRenderInput);
  restoreDispatchScrolls(root);
  if (lastCallbacks) {
    bindDispatchEvents(lastCallbacks);
  }
  syncTopbarBadgeInDom();

  if (savedSelection) {
    const nextEl = document.getElementById(savedSelection.id) as
      | HTMLInputElement
      | HTMLTextAreaElement
      | null;
    if (nextEl && root.contains(nextEl)) {
      nextEl.focus({ preventScroll: true });
      if (
        nextEl instanceof HTMLTextAreaElement ||
        (nextEl instanceof HTMLInputElement && nextEl.type !== "number")
      ) {
        try {
          nextEl.setSelectionRange(
            savedSelection.start,
            savedSelection.end,
            savedSelection.direction ?? undefined
          );
        } catch {
          // ignore unsupported selection types
        }
      }
    }
  }
}

function patchLiveFormHelpersInPlace(refreshAlerts = false): void {
  const guardEl = document.querySelector<HTMLElement>("#dispatch-live-guard");
  if (guardEl) {
    guardEl.innerHTML = renderLiveGuardHtml();
    bindJumpTaskButtons(guardEl);
  }
  const tagsPrev = document.querySelector<HTMLElement>("#dispatch-tags-preview");
  if (tagsPrev) {
    const parsed = parseTagsInput(formDraft.tagsText);
    tagsPrev.innerHTML = parsed
      .map((tg) => `<span class="dispatch-tag-pill is-static">#${escapeHtml(tg)}</span>`)
      .join("");
  }
  if (refreshAlerts) {
    const alertsEl = document.querySelector<HTMLElement>("#dispatch-form-alerts");
    if (alertsEl) {
      alertsEl.innerHTML = renderFormAlertsHtml();
      bindJumpTaskButtons(alertsEl);
      alertsEl
        .querySelector("[data-dispatch-dismiss-alert]")
        ?.addEventListener("click", () => {
          alertBanner = null;
          rerenderDispatchInPlace();
        });
      alertsEl
        .querySelector("[data-dispatch-dismiss-batch]")
        ?.addEventListener("click", () => {
          lastBatchSummary = null;
          rerenderDispatchInPlace();
        });
    }
  }
}

function patchBoardOnlyInPlace(): void {
  const boardEl = document.querySelector<HTMLElement>("[data-dispatch-board-area='1']");
  if (!boardEl) return;
  captureDispatchScrolls(boardEl);
  boardEl.innerHTML = renderBoardHtml();
  restoreDispatchScrolls(boardEl);
  bindBoardRegionEvents(boardEl);

  const filterSummary = document.querySelector<HTMLElement>(
    "[data-dispatch-filter-summary='1']"
  );
  if (filterSummary) {
    const hasActiveFilters = Boolean(
      filterState.query.trim() ||
        filterState.status !== "all" ||
        filterState.assigneeKey !== "all" ||
        filterState.tag
    );
    filterSummary.innerHTML = hasActiveFilters
      ? `<button id="dispatch-reset-filters-btn" class="dispatch-link-btn" type="button">${tHtml("重置筛选")}</button>`
      : "";
    filterSummary
      .querySelector("#dispatch-reset-filters-btn")
      ?.addEventListener("click", resetAllFilters);
  }
}

function patchAssigneeListOnlyInPlace(): void {
  const listEl = document.querySelector<HTMLElement>("[data-dispatch-assignee-list='1']");
  if (!listEl) return;
  const scrollTop = listEl.scrollTop;
  listEl.innerHTML = renderAssigneePickerListHtml(lastRenderInput);
  listEl.scrollTop = scrollTop;
  bindAssigneePickerEvents(listEl);
}

// ---------- Ledger Mutations & Actions ----------
function resetAllFilters(): void {
  filterState.query = "";
  filterState.status = "all";
  filterState.assigneeKey = "all";
  filterState.tag = "";
  rerenderDispatchInPlace();
}

function clearFormDraft(keepBatchMode = true): void {
  formDraft.editingTaskId = null;
  if (!keepBatchMode) formDraft.batchMode = false;
  formDraft.title = "";
  formDraft.content = "";
  formDraft.priority = "normal";
  formDraft.tagsText = "";
  formDraft.note = "";
  pendingSingleConfirm = null;
  pendingBatchConfirm = null;
}

function recordCollisionBlock(existingTask: DispatchTask, targetLabel: string): void {
  const now = Date.now();
  ledger.blockedCollisionsCount += 1;
  existingTask.history.push({
    at: now,
    action: "collision_blocked",
    detail: t("拦截重复派单给「{0}」", targetLabel),
  });
  existingTask.updatedAt = now;
}

function buildSendPayload(task: DispatchTask): string {
  const body = task.content.trim();
  return body || task.title.trim();
}

async function sendTaskNow(taskId: string): Promise<DispatchSendResult> {
  if (!lastCallbacks) return { ok: false, error: t("发送通道未就绪") };
  const task = ledger.tasks.find((item) => item.id === taskId);
  if (!task) return { ok: false, error: t("任务不存在") };
  if (sendingTaskIds.has(taskId)) {
    return { ok: false, error: t("该任务正在发送中") };
  }
  if (!task.assignee || task.assignee.kind !== "account") {
    return { ok: false, error: t("非协议账号，无法直接发送，请打开会话手动发送") };
  }
  const info = resolveAssigneeInfo(task.assignee);
  if (!info.exists || !info.canRealSend) {
    return {
      ok: false,
      error: t("该账号当前不可协议直发，请点击「打开去发」手动发送"),
    };
  }

  const payload = buildSendPayload(task);
  if (!payload) {
    return { ok: false, error: t("任务标题和正文均为空") };
  }

  sendingTaskIds.add(taskId);
  rerenderDispatchInPlace();

  try {
    const res = await lastCallbacks.onSendTask(
      task.assignee.providerId,
      task.assignee.uuid,
      payload
    );
    const freshTask = ledger.tasks.find((item) => item.id === taskId);
    sendingTaskIds.delete(taskId);
    if (!freshTask) return res;
    const now = Date.now();
    if (res.ok) {
      freshTask.status = "sent";
      freshTask.sentAt = now;
      freshTask.updatedAt = now;
      freshTask.history.push({
        at: now,
        action: "sent",
        detail: t("已通过协议通道发送给「{0}」", info.label),
      });
      saveLedger();
      triggerTaskPulse(freshTask.id);
      lastCallbacks.onNotice?.(t("已发送派单「{0}」给 {1}", freshTask.title, info.label));
    } else {
      const errMsg = res.error?.trim() || t("发送失败");
      freshTask.status = "failed";
      freshTask.updatedAt = now;
      const errLine = t("[发送失败] {0}", errMsg);
      freshTask.note = freshTask.note.trim()
        ? `${freshTask.note.trim()}\n${errLine}`
        : errLine;
      freshTask.history.push({
        at: now,
        action: "send_failed",
        detail: errMsg,
      });
      saveLedger();
      triggerTaskPulse(freshTask.id);
      lastCallbacks.onNotice?.(t("派单发送失败：{0}", errMsg));
    }
    return res;
  } finally {
    sendingTaskIds.delete(taskId);
    rerenderDispatchInPlace();
  }
}

function submitSingleForm(autoSend: boolean, confirmedWarnings: boolean): void {
  const title = formDraft.title.trim();
  const content = formDraft.content.trim();
  if (!title) {
    alertBanner = {
      tone: "warn",
      message: t("请先填写任务标题"),
      shake: true,
    };
    rerenderDispatchInPlace();
    document.getElementById("dispatch-title-input")?.focus();
    return;
  }

  const targetAssignee = keyToAssignee(formDraft.assigneeKey);
  const targetInfo = resolveAssigneeInfo(targetAssignee);
  const fp = computeTaskFingerprint(title, content);
  const excludeId = formDraft.editingTaskId ?? undefined;
  const check = evaluateCollision(fp, targetAssignee, excludeId);

  if (check.kind === "blocked" && check.sameAccountTask) {
    recordCollisionBlock(check.sameAccountTask, targetInfo.label);
    saveLedger();
    pendingSingleConfirm = null;
    alertBanner = {
      tone: "blocked",
      message: t(
        "这个任务已经派给「{0}」了（当前：{1}），已防撞拦截",
        targetInfo.label,
        statusLabel(check.sameAccountTask.status)
      ),
      taskId: check.sameAccountTask.id,
      shake: true,
    };
    rerenderDispatchInPlace();
    return;
  }

  if (check.kind === "warn" && !confirmedWarnings) {
    const reasons: string[] = [];
    if (check.otherFingerprintTasks.length > 0) {
      const names = Array.from(
        new Set(
          check.otherFingerprintTasks.map(
            (item) => resolveAssigneeInfo(item.assignee).label
          )
        )
      ).join("、");
      reasons.push(
        t(
          "防撞提醒：相同指纹任务已派给「{0}」，确认要并行派给「{1}」吗？",
          names,
          targetInfo.label
        )
      );
    }
    if (check.overDoingLimit) {
      reasons.push(
        t(
          "并发提醒：「{0}」当前进行中任务已达 {1}/{2} 软上限，确认继续指派？",
          targetInfo.label,
          check.doingCount,
          ledger.softDoingLimit
        )
      );
    }
    const firstRelated = check.otherFingerprintTasks[0];
    pendingSingleConfirm = {
      mode: formDraft.editingTaskId ? "edit" : "create",
      autoSend,
      reasons,
      relatedTaskId: firstRelated?.id,
      relatedTaskTitle: firstRelated?.title,
    };
    alertBanner = null;
    rerenderDispatchInPlace();
    return;
  }

  const now = Date.now();
  const tags = parseTagsInput(formDraft.tagsText);

  if (formDraft.editingTaskId) {
    const existing = ledger.tasks.find((item) => item.id === formDraft.editingTaskId);
    if (!existing) {
      clearFormDraft(true);
      rerenderDispatchInPlace();
      return;
    }
    const prevAssignee = existing.assignee;
    existing.title = title;
    existing.content = content;
    existing.priority = formDraft.priority;
    existing.tags = tags;
    existing.note = formDraft.note.trim();
    existing.assignee = targetAssignee;
    existing.fingerprint = fp;
    existing.updatedAt = now;
    existing.history.push({
      at: now,
      action: "edited",
      detail: t("更新任务内容与配置"),
    });
    if (!sameAssignee(prevAssignee, targetAssignee)) {
      existing.history.push({
        at: now,
        action: "assigned",
        detail: t("改派给「{0}」", targetInfo.label),
      });
    }
    if (confirmedWarnings && check.kind === "warn") {
      existing.history.push({
        at: now,
        action: "collision_confirmed",
        detail: t("已确认防撞/并发提醒并保存"),
      });
    }
    saveLedger();
    triggerTaskPulse(existing.id);
    clearFormDraft(true);
    alertBanner = {
      tone: "success",
      message: t("已保存对「{0}」的修改", existing.title),
    };
    rerenderDispatchInPlace();
    return;
  }

  const history: DispatchHistoryEntry[] = [
    {
      at: now,
      action: "created",
      detail: t("创建派单（优先级：{0}）", priorityLabel(formDraft.priority)),
    },
  ];
  if (targetAssignee) {
    history.push({
      at: now,
      action: "assigned",
      detail: t(
        "指派给「{0}」（{1}）",
        targetInfo.label,
        targetInfo.canRealSend ? t("可真发") : t("仅记账")
      ),
    });
  }
  if (confirmedWarnings && check.kind === "warn") {
    history.push({
      at: now,
      action: "collision_confirmed",
      detail: t("确认防撞/并发提醒后放行派单"),
    });
  }

  const newTask: DispatchTask = {
    id: generateTaskId(),
    title,
    content,
    assignee: targetAssignee,
    status: "todo",
    priority: formDraft.priority,
    tags,
    note: "",
    fingerprint: fp,
    createdAt: now,
    updatedAt: now,
    history,
  };
  ledger.tasks.unshift(newTask);
  saveLedger();
  markTaskEntered(newTask.id);
  clearFormDraft(true);

  if (autoSend && targetInfo.canRealSend) {
    alertBanner = {
      tone: "info",
      message: t("已建单「{0}」，正在向「{1}」发送…", newTask.title, targetInfo.label),
    };
    rerenderDispatchInPlace();
    void sendTaskNow(newTask.id);
  } else {
    alertBanner = {
      tone: "success",
      message: targetAssignee
        ? t("已记账派单「{0}」给「{1}」", newTask.title, targetInfo.label)
        : t("已创建待派任务「{0}」", newTask.title),
    };
    rerenderDispatchInPlace();
  }
}

function prepareBatchSubmission(autoSend: boolean): void {
  const title = formDraft.title.trim();
  const content = formDraft.content.trim();
  if (!title) {
    alertBanner = {
      tone: "warn",
      message: t("请先填写任务标题"),
      shake: true,
    };
    rerenderDispatchInPlace();
    document.getElementById("dispatch-title-input")?.focus();
    return;
  }

  const uniqueKeys = Array.from(new Set(formDraft.batchTargetKeys));
  if (uniqueKeys.length === 0) {
    alertBanner = {
      tone: "warn",
      message: t("请至少勾选 1 个派发账号"),
      shake: true,
    };
    rerenderDispatchInPlace();
    return;
  }

  const fp = computeTaskFingerprint(title, content);
  const clean: BatchTargetEval[] = [];
  const warned: BatchTargetEval[] = [];
  const blocked: BatchTargetEval[] = [];

  for (const key of uniqueKeys) {
    const assignee = keyToAssignee(key);
    if (!assignee) continue;
    const info = resolveAssigneeInfo(assignee);
    const check = evaluateCollision(fp, assignee);

    if (check.kind === "blocked" && check.sameAccountTask) {
      blocked.push({
        key,
        assignee,
        label: info.label,
        canRealSend: info.canRealSend,
        status: "blocked",
        reasons: [
          t(
            "同指纹任务已派给此账号（{0}）",
            statusLabel(check.sameAccountTask.status)
          ),
        ],
        existingTaskId: check.sameAccountTask.id,
      });
    } else if (check.kind === "warn") {
      const reasons: string[] = [];
      if (check.otherFingerprintTasks.length > 0) {
        const names = Array.from(
          new Set(
            check.otherFingerprintTasks.map(
              (item) => resolveAssigneeInfo(item.assignee).label
            )
          )
        )
          .slice(0, 3)
          .join("、");
        reasons.push(t("同指纹已派给 {0}", names));
      }
      if (check.overDoingLimit) {
        reasons.push(t("进行中已达 {0}/{1}", check.doingCount, ledger.softDoingLimit));
      }
      warned.push({
        key,
        assignee,
        label: info.label,
        canRealSend: info.canRealSend,
        status: "warn",
        reasons,
        existingTaskId: check.otherFingerprintTasks[0]?.id,
      });
    } else {
      clean.push({
        key,
        assignee,
        label: info.label,
        canRealSend: info.canRealSend,
        status: "clean",
        reasons: [],
      });
    }
  }

  if (warned.length > 0) {
    pendingBatchConfirm = { autoSend, clean, warned, blocked };
    alertBanner = null;
    lastBatchSummary = null;
    rerenderDispatchInPlace();
    return;
  }

  void executeBatchDispatch({ autoSend, clean, warned: [], blocked }, false);
}

async function executeBatchDispatch(
  plan: PendingBatchConfirm,
  includeWarned: boolean
): Promise<void> {
  const title = formDraft.title.trim();
  const content = formDraft.content.trim();
  const tags = parseTagsInput(formDraft.tagsText);
  const priority = formDraft.priority;
  const fp = computeTaskFingerprint(title, content);
  const now = Date.now();

  const blockedItems: Array<{ label: string; existingTaskId?: string }> = [];
  for (const b of plan.blocked) {
    const existing = b.existingTaskId
      ? ledger.tasks.find((item) => item.id === b.existingTaskId)
      : undefined;
    if (existing) {
      recordCollisionBlock(existing, b.label);
    } else {
      ledger.blockedCollisionsCount += 1;
    }
    blockedItems.push({ label: b.label, existingTaskId: b.existingTaskId });
  }

  const approved = includeWarned
    ? [...plan.clean, ...plan.warned]
    : [...plan.clean];
  const createdTasks: Array<{ task: DispatchTask; label: string; canRealSend: boolean }> = [];

  for (const item of approved) {
    const history: DispatchHistoryEntry[] = [
      {
        at: now,
        action: "created",
        detail: t("批量派单创建（优先级：{0}）", priorityLabel(priority)),
      },
      {
        at: now,
        action: "assigned",
        detail: t(
          "指派给「{0}」（{1}）",
          item.label,
          item.canRealSend ? t("可真发") : t("仅记账")
        ),
      },
    ];
    if (item.status === "warn") {
      history.push({
        at: now,
        action: "collision_confirmed",
        detail: t("批量提醒后确认放行：{0}", item.reasons.join("；")),
      });
    }
    const task: DispatchTask = {
      id: generateTaskId(),
      title,
      content,
      assignee: item.assignee,
      status: "todo",
      priority,
      tags: [...tags],
      note: "",
      fingerprint: fp,
      createdAt: now,
      updatedAt: now,
      history,
    };
    ledger.tasks.unshift(task);
    markTaskEntered(task.id);
    createdTasks.push({ task, label: item.label, canRealSend: item.canRealSend });
  }

  saveLedger();
  pendingBatchConfirm = null;

  const summary: BatchResultSummary = {
    totalRequested: plan.clean.length + plan.warned.length + plan.blocked.length,
    createdCount: createdTasks.length,
    sentSuccessCount: 0,
    sentFailedCount: 0,
    ledgerOnlyCount: 0,
    confirmedWarningCount: includeWarned ? plan.warned.length : 0,
    blockedItems,
    failedItems: [],
  };

  if (createdTasks.length > 0) {
    clearFormDraft(true);
  }
  lastBatchSummary = summary;
  alertBanner =
    createdTasks.length === 0 && blockedItems.length > 0
      ? {
          tone: "blocked",
          message: t("所选 {0} 个账号均触发防撞拦截，未新建重复任务", blockedItems.length),
          taskId: blockedItems[0]?.existingTaskId,
          shake: true,
        }
      : null;
  rerenderDispatchInPlace();

  for (const entry of createdTasks) {
    if (plan.autoSend && entry.canRealSend) {
      const res = await sendTaskNow(entry.task.id);
      if (res.ok) {
        summary.sentSuccessCount += 1;
      } else {
        summary.sentFailedCount += 1;
        summary.failedItems.push({
          label: entry.label,
          error: res.error || t("发送失败"),
        });
      }
      lastBatchSummary = { ...summary };
      rerenderDispatchInPlace();
    } else {
      summary.ledgerOnlyCount += 1;
    }
  }
  lastBatchSummary = { ...summary };
  rerenderDispatchInPlace();
}

function transitionTaskStatus(
  taskId: string,
  nextStatus: DispatchTaskStatus,
  confirmedLimit = false
): void {
  const task = ledger.tasks.find((item) => item.id === taskId);
  if (!task || task.status === nextStatus) return;

  // Check hard collision when re-activating a non-active task into todo/sent/doing
  if (
    !ACTIVE_COLLISION_STATUSES.has(task.status) &&
    ACTIVE_COLLISION_STATUSES.has(nextStatus) &&
    task.assignee !== null
  ) {
    const check = evaluateCollision(task.fingerprint, task.assignee, task.id);
    if (check.kind === "blocked" && check.sameAccountTask) {
      const info = resolveAssigneeInfo(task.assignee);
      recordCollisionBlock(check.sameAccountTask, info.label);
      saveLedger();
      alertBanner = {
        tone: "blocked",
        message: t(
          "无法重开：「{0}」已有同指纹任务处于{1}",
          info.label,
          statusLabel(check.sameAccountTask.status)
        ),
        taskId: check.sameAccountTask.id,
        shake: true,
      };
      rerenderDispatchInPlace();
      return;
    }
  }

  // Check doing soft concurrency limit
  if (nextStatus === "doing" && task.assignee !== null && !confirmedLimit) {
    const doingCount = countDoingForAssignee(task.assignee, task.id);
    if (doingCount >= ledger.softDoingLimit) {
      const info = resolveAssigneeInfo(task.assignee);
      pendingStatusLimit = {
        taskId: task.id,
        targetStatus: "doing",
        assigneeLabel: info.label,
        doingCount,
      };
      rerenderDispatchInPlace();
      return;
    }
  }

  const prevLabel = statusLabel(task.status);
  const now = Date.now();
  task.status = nextStatus;
  task.updatedAt = now;
  task.history.push({
    at: now,
    action: "status_changed",
    detail: confirmedLimit
      ? t("{0} → {1}（超并发上限已确认）", prevLabel, statusLabel(nextStatus))
      : t("{0} → {1}", prevLabel, statusLabel(nextStatus)),
  });
  pendingStatusLimit = null;
  saveLedger();
  triggerTaskPulse(task.id);
  rerenderDispatchInPlace();
}

function exportLedgerJson(): void {
  const payload = {
    schemaVersion: DISPATCH_SCHEMA_VERSION,
    exportedAt: Date.now(),
    softDoingLimit: ledger.softDoingLimit,
    blockedCollisionsCount: ledger.blockedCollisionsCount,
    tasks: ledger.tasks,
  };
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  const link = document.createElement("a");
  link.href = url;
  link.download = `diehao-dispatch-ledger-${stamp}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  lastCallbacks?.onNotice?.(t("已导出派单账本（共 {0} 条任务）", ledger.tasks.length));
}

function handleImportFile(file: File): void {
  if (file.size > MAX_IMPORT_BYTES) {
    alertBanner = {
      tone: "blocked",
      message: t("导入文件过大（超过 5MB 限制）"),
      shake: true,
    };
    rerenderDispatchInPlace();
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    const text = typeof reader.result === "string" ? reader.result : "";
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      alertBanner = {
        tone: "blocked",
        message: t("导入失败：文件不是有效的 JSON 格式"),
        shake: true,
      };
      rerenderDispatchInPlace();
      return;
    }
    if (!isPlainObject(parsed)) {
      alertBanner = {
        tone: "blocked",
        message: t("导入失败：JSON 根节点必须是对象"),
        shake: true,
      };
      rerenderDispatchInPlace();
      return;
    }
    if (parsed.schemaVersion !== DISPATCH_SCHEMA_VERSION) {
      alertBanner = {
        tone: "blocked",
        message: t(
          "导入失败：不支持的账本 schema 版本（{0}），当前仅支持 v{1}",
          String(parsed.schemaVersion ?? "unknown"),
          DISPATCH_SCHEMA_VERSION
        ),
        shake: true,
      };
      rerenderDispatchInPlace();
      return;
    }
    if (!Array.isArray(parsed.tasks)) {
      alertBanner = {
        tone: "blocked",
        message: t("导入失败：缺少 tasks 数组字段"),
        shake: true,
      };
      rerenderDispatchInPlace();
      return;
    }
    if (parsed.tasks.length > MAX_IMPORT_TASKS) {
      alertBanner = {
        tone: "blocked",
        message: t("导入失败：单次最多导入 {0} 条任务", MAX_IMPORT_TASKS),
        shake: true,
      };
      rerenderDispatchInPlace();
      return;
    }

    const existingIds = new Set(ledger.tasks.map((item) => item.id));
    const existingActiveByFp = new Map<string, DispatchTask>();
    const existingAnyByFp = new Map<string, DispatchTask>();
    for (const item of ledger.tasks) {
      if (ACTIVE_COLLISION_STATUSES.has(item.status) && !existingActiveByFp.has(item.fingerprint)) {
        existingActiveByFp.set(item.fingerprint, item);
      }
      if (!existingAnyByFp.has(item.fingerprint)) {
        existingAnyByFp.set(item.fingerprint, item);
      }
    }

    const seenInFileIds = new Set<string>();
    const ready: DispatchTask[] = [];
    const conflicts: ImportConflictItem[] = [];
    let skippedById = 0;
    let invalidCount = 0;

    for (const rawItem of parsed.tasks) {
      const clean = sanitizeTask(rawItem);
      if (!clean) {
        invalidCount += 1;
        continue;
      }
      if (existingIds.has(clean.id) || seenInFileIds.has(clean.id)) {
        skippedById += 1;
        continue;
      }
      seenInFileIds.add(clean.id);
      const activeHit = existingActiveByFp.get(clean.fingerprint);
      const anyHit = activeHit ?? existingAnyByFp.get(clean.fingerprint);
      if (anyHit) {
        conflicts.push({
          incoming: clean,
          existing: anyHit,
          isActiveConflict: Boolean(activeHit),
        });
      } else {
        ready.push(clean);
      }
    }

    if (conflicts.length > 0) {
      pendingImport = {
        fileName: file.name,
        ready,
        conflicts,
        skippedById,
        invalidCount,
      };
      alertBanner = null;
      rerenderDispatchInPlace();
      return;
    }

    commitImportTasks(ready, skippedById, 0, invalidCount);
  };
  reader.onerror = () => {
    alertBanner = {
      tone: "blocked",
      message: t("读取导入文件失败，请重试"),
      shake: true,
    };
    rerenderDispatchInPlace();
  };
  reader.readAsText(file, "utf-8");
}

function commitImportTasks(
  tasksToAdd: DispatchTask[],
  skippedById: number,
  skippedByFp: number,
  invalidCount: number
): void {
  const now = Date.now();
  for (const item of tasksToAdd) {
    item.history.push({
      at: now,
      action: "imported",
      detail: t("从 JSON 备份导入"),
    });
    ledger.tasks.push(item);
    markTaskEntered(item.id);
  }
  ledger.tasks.sort((a, b) => b.updatedAt - a.updatedAt);
  pendingImport = null;
  saveLedger();
  const parts = [t("已导入 {0} 条任务", tasksToAdd.length)];
  if (skippedById > 0) parts.push(t("跳过同 ID {0} 条", skippedById));
  if (skippedByFp > 0) parts.push(t("跳过同指纹 {0} 条", skippedByFp));
  if (invalidCount > 0) parts.push(t("忽略无效项 {0} 条", invalidCount));
  alertBanner = {
    tone: "success",
    message: parts.join(" · "),
  };
  lastCallbacks?.onNotice?.(alertBanner.message);
  rerenderDispatchInPlace();
}

// ---------- Event Binding (Idempotent) ----------
function bindJumpTaskButtons(scope: ParentNode): void {
  scope.querySelectorAll<HTMLButtonElement>("[data-dispatch-jump-task]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const tid = btn.dataset.dispatchJumpTask;
      if (tid) jumpToAndHighlightTask(tid);
    });
  });
}

function bindAssigneePickerEvents(scope: ParentNode): void {
  scope
    .querySelectorAll<HTMLButtonElement>("[data-dispatch-pick-assignee]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.dispatchPickAssignee ?? "unassigned";
        if (formDraft.assigneeKey === key) return;
        formDraft.assigneeKey = key;
        pendingSingleConfirm = null;
        alertBanner = null;
        rerenderDispatchInPlace();
      });
    });

  scope
    .querySelectorAll<HTMLButtonElement>("[data-dispatch-batch-toggle]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.dispatchBatchToggle;
        if (!key) return;
        const idx = formDraft.batchTargetKeys.indexOf(key);
        if (idx >= 0) {
          formDraft.batchTargetKeys.splice(idx, 1);
        } else {
          formDraft.batchTargetKeys.push(key);
        }
        pendingBatchConfirm = null;
        rerenderDispatchInPlace();
      });
    });
}

function bindBoardRegionEvents(boardRoot: HTMLElement): void {
  boardRoot.querySelector("#dispatch-empty-focus-btn")?.addEventListener("click", () => {
    document.getElementById("dispatch-title-input")?.focus();
  });

  boardRoot.querySelector("#dispatch-clear-filters-btn")?.addEventListener("click", resetAllFilters);

  boardRoot.querySelectorAll<HTMLButtonElement>("[data-dispatch-toggle-menu]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const tid = btn.dataset.dispatchToggleMenu;
      openCardMenuTaskId = tid && openCardMenuTaskId === tid ? null : tid ?? null;
      rerenderDispatchInPlace();
    });
  });

  if (!dispatchCardMenuDismissBound) {
    dispatchCardMenuDismissBound = true;
    window.addEventListener("click", () => {
      if (!openCardMenuTaskId) return;
      openCardMenuTaskId = null;
      rerenderDispatchInPlace();
    });
  }

  boardRoot.querySelectorAll<HTMLButtonElement>("[data-dispatch-send]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const tid = btn.dataset.dispatchSend;
      if (tid) void sendTaskNow(tid);
    });
  });

  boardRoot
    .querySelectorAll<HTMLButtonElement>("[data-dispatch-open-session]")
    .forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const tid = btn.dataset.dispatchOpenSession;
        const task = tid ? ledger.tasks.find((item) => item.id === tid) : undefined;
        if (!task || !task.assignee || !lastCallbacks) return;
        const info = resolveAssigneeInfo(task.assignee);
        task.history.push({
          at: Date.now(),
          action: "session_opened",
          detail: info.canRealSend
            ? t("打开「{0}」会话窗口", info.label)
            : t("打开「{0}」会话准备手动发送", info.label),
        });
        saveLedger();
        if (task.assignee.kind === "account") {
          void lastCallbacks.onOpenAccount(
            task.assignee.providerId,
            task.assignee.uuid
          );
        } else {
          void lastCallbacks.onOpenExternal(task.assignee.id);
        }
      });
    });

  boardRoot.querySelectorAll<HTMLButtonElement>("[data-dispatch-status]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const tid = btn.dataset.dispatchStatus;
      const next = btn.dataset.nextStatus as DispatchTaskStatus | undefined;
      if (tid && next && VALID_STATUSES.has(next)) {
        transitionTaskStatus(tid, next, false);
      }
    });
  });

  boardRoot
    .querySelectorAll<HTMLButtonElement>("[data-dispatch-confirm-status-limit]")
    .forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const tid = btn.dataset.dispatchConfirmStatusLimit;
        if (tid && pendingStatusLimit && pendingStatusLimit.taskId === tid) {
          transitionTaskStatus(tid, pendingStatusLimit.targetStatus, true);
        }
      });
    });

  boardRoot
    .querySelectorAll<HTMLButtonElement>("[data-dispatch-cancel-status-limit]")
    .forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        pendingStatusLimit = null;
        rerenderDispatchInPlace();
      });
    });

  boardRoot
    .querySelectorAll<HTMLButtonElement>("[data-dispatch-toggle-history]")
    .forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const tid = btn.dataset.dispatchToggleHistory;
        if (!tid) return;
        if (expandedHistoryIds.has(tid)) expandedHistoryIds.delete(tid);
        else expandedHistoryIds.add(tid);
        rerenderDispatchInPlace();
      });
    });

  boardRoot.querySelectorAll<HTMLElement>("[data-dispatch-edit-note]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const tid = btn.dataset.dispatchEditNote;
      if (!tid) return;
      const task = ledger.tasks.find((item) => item.id === tid);
      if (!task) return;
      if (editingNoteTaskId === tid) {
        editingNoteTaskId = null;
      } else {
        editingNoteTaskId = tid;
        cardNoteDrafts.set(tid, task.note);
      }
      rerenderDispatchInPlace();
      if (editingNoteTaskId) {
        document.getElementById(`dispatch-card-note-${tid}`)?.focus();
      }
    });
  });

  boardRoot
    .querySelectorAll<HTMLTextAreaElement>("[data-dispatch-card-note-input]")
    .forEach((ta) => {
      const tid = ta.dataset.dispatchCardNoteInput;
      if (!tid) return;
      ta.addEventListener("input", () => {
        cardNoteDrafts.set(tid, ta.value);
      });
    });

  boardRoot.querySelectorAll<HTMLButtonElement>("[data-dispatch-save-note]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const tid = btn.dataset.dispatchSaveNote;
      const task = tid ? ledger.tasks.find((item) => item.id === tid) : undefined;
      if (!tid || !task) return;
      const nextNote = (cardNoteDrafts.get(tid) ?? "").trim().slice(0, 4000);
      const now = Date.now();
      task.note = nextNote;
      task.updatedAt = now;
      task.history.push({
        at: now,
        action: "note_updated",
        detail: nextNote ? nextNote.slice(0, 120) : t("清空备注"),
      });
      editingNoteTaskId = null;
      cardNoteDrafts.delete(tid);
      saveLedger();
      triggerTaskPulse(task.id);
      rerenderDispatchInPlace();
    });
  });

  boardRoot.querySelectorAll<HTMLButtonElement>("[data-dispatch-cancel-note]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      editingNoteTaskId = null;
      rerenderDispatchInPlace();
    });
  });

  boardRoot.querySelectorAll<HTMLButtonElement>("[data-dispatch-edit]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const tid = btn.dataset.dispatchEdit;
      const task = tid ? ledger.tasks.find((item) => item.id === tid) : undefined;
      if (!task) return;
      formDraft.editingTaskId = task.id;
      formDraft.batchMode = false;
      formDraft.title = task.title;
      formDraft.content = task.content;
      formDraft.priority = task.priority;
      formDraft.tagsText = task.tags.join(", ");
      formDraft.note = task.note;
      formDraft.assigneeKey = assigneeToKey(task.assignee);
      pendingSingleConfirm = null;
      pendingBatchConfirm = null;
      alertBanner = null;
      rerenderDispatchInPlace();
      document.getElementById("dispatch-title-input")?.focus();
    });
  });

  boardRoot.querySelectorAll<HTMLButtonElement>("[data-dispatch-clone]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const tid = btn.dataset.dispatchClone;
      const task = tid ? ledger.tasks.find((item) => item.id === tid) : undefined;
      if (!task) return;
      formDraft.editingTaskId = null;
      formDraft.title = task.title;
      formDraft.content = task.content;
      formDraft.priority = task.priority;
      formDraft.tagsText = task.tags.join(", ");
      formDraft.note = "";
      formDraft.assigneeKey = "unassigned";
      pendingSingleConfirm = null;
      pendingBatchConfirm = null;
      alertBanner = {
        tone: "info",
        message: t("已复制任务内容到表单，请选择目标账号派发（同指纹防撞仍生效）"),
      };
      rerenderDispatchInPlace();
      document.getElementById("dispatch-title-input")?.focus();
    });
  });

  boardRoot
    .querySelectorAll<HTMLButtonElement>("[data-dispatch-copy-prompt]")
    .forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const tid = btn.dataset.dispatchCopyPrompt;
        const task = tid ? ledger.tasks.find((item) => item.id === tid) : undefined;
        if (!task) return;
        const text = buildSendPayload(task);
        void navigator.clipboard
          ?.writeText(text)
          .then(() => {
            lastCallbacks?.onNotice?.(t("已复制任务提示词到剪贴板"));
          })
          .catch(() => {
            lastCallbacks?.onNotice?.(t("复制失败，请手动选中复制"));
          });
      });
    });

  boardRoot.querySelectorAll<HTMLButtonElement>("[data-dispatch-delete-ask]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      confirmDeleteTaskId = btn.dataset.dispatchDeleteAsk ?? null;
      rerenderDispatchInPlace();
    });
  });

  boardRoot
    .querySelectorAll<HTMLButtonElement>("[data-dispatch-delete-cancel]")
    .forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        confirmDeleteTaskId = null;
        rerenderDispatchInPlace();
      });
    });

  boardRoot
    .querySelectorAll<HTMLButtonElement>("[data-dispatch-delete-confirm]")
    .forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const tid = btn.dataset.dispatchDeleteConfirm;
        if (!tid) return;
        ledger.tasks = ledger.tasks.filter((item) => item.id !== tid);
        confirmDeleteTaskId = null;
        if (formDraft.editingTaskId === tid) {
          clearFormDraft(true);
        }
        expandedHistoryIds.delete(tid);
        if (editingNoteTaskId === tid) editingNoteTaskId = null;
        cardNoteDrafts.delete(tid);
        saveLedger();
        rerenderDispatchInPlace();
      });
    });

  boardRoot
    .querySelectorAll<HTMLButtonElement>("[data-dispatch-filter-tag]")
    .forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const tg = btn.dataset.dispatchFilterTag ?? "";
        filterState.tag =
          filterState.tag.toLowerCase() === tg.toLowerCase() ? "" : tg;
        rerenderDispatchInPlace();
      });
    });

  // HTML5 Drag & Drop across Kanban lanes
  boardRoot.querySelectorAll<HTMLElement>(".dispatch-card[data-task-id]").forEach((card) => {
    card.addEventListener("dragstart", (ev) => {
      const target = ev.target as HTMLElement | null;
      if (target && target.closest("input, textarea, button, select")) {
        ev.preventDefault();
        return;
      }
      const tid = card.dataset.taskId ?? null;
      if (!tid) {
        ev.preventDefault();
        return;
      }
      draggingTaskId = tid;
      if (ev.dataTransfer) {
        ev.dataTransfer.effectAllowed = "move";
        ev.dataTransfer.setData("text/plain", tid);
      }
      requestAnimationFrame(() => card.classList.add("is-dragging"));
    });

    card.addEventListener("dragend", () => {
      draggingTaskId = null;
      boardRoot
        .querySelectorAll<HTMLElement>(".dispatch-card.is-dragging, .dispatch-lane.is-drop-over")
        .forEach((el) => {
          el.classList.remove("is-dragging", "is-drop-over");
        });
    });
  });

  boardRoot.querySelectorAll<HTMLElement>(".dispatch-lane[data-drop-status]").forEach((lane) => {
    lane.addEventListener("dragover", (ev) => {
      if (!draggingTaskId) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
      lane.classList.add("is-drop-over");
    });

    lane.addEventListener("dragleave", (ev) => {
      if (lane.contains(ev.relatedTarget as Node | null)) return;
      lane.classList.remove("is-drop-over");
    });

    lane.addEventListener("drop", (ev) => {
      if (!draggingTaskId) return;
      ev.preventDefault();
      ev.stopPropagation();
      const tid = draggingTaskId;
      draggingTaskId = null;
      lane.classList.remove("is-drop-over");
      const nextStatus = lane.dataset.dropStatus as DispatchTaskStatus | undefined;
      if (nextStatus && VALID_STATUSES.has(nextStatus)) {
        transitionTaskStatus(tid, nextStatus, false);
      }
    });
  });

  // Track scroll positions inside board lanes
  boardRoot.querySelectorAll<HTMLElement>("[data-dispatch-scroll-id]").forEach((el) => {
    el.addEventListener(
      "scroll",
      () => {
        const key = el.dataset.dispatchScrollId;
        if (key) savedScrollPositions.set(key, el.scrollTop);
      },
      { passive: true }
    );
  });
}

export function bindDispatchEvents(callbacks: DispatchBindCallbacks): void {
  lastCallbacks = callbacks;
  const root = document.querySelector<HTMLElement>("[data-dispatch-root='1']");
  if (!root) return;
  if (root.dataset.dispatchBound === "1") return;
  root.dataset.dispatchBound = "1";

  restoreDispatchScrolls(root);
  syncTopbarBadgeInDom();

  // Persist scroll positions on scroll (board lanes are bound in bindBoardRegionEvents)
  root.querySelectorAll<HTMLElement>("[data-dispatch-scroll-id]").forEach((el) => {
    if (el.closest("[data-dispatch-board-area='1']") && !el.hasAttribute("data-dispatch-board-area")) {
      return;
    }
    el.addEventListener(
      "scroll",
      () => {
        const key = el.dataset.dispatchScrollId;
        if (key) savedScrollPositions.set(key, el.scrollTop);
      },
      { passive: true }
    );
  });

  // Header controls
  root.querySelector("#dispatch-rules-toggle-btn")?.addEventListener("click", () => {
    rulesHelpOpen = !rulesHelpOpen;
    rerenderDispatchInPlace();
  });

  root.querySelector("#dispatch-limit-dec")?.addEventListener("click", () => {
    if (ledger.softDoingLimit <= MIN_SOFT_DOING_LIMIT) return;
    ledger.softDoingLimit = clampSoftLimit(ledger.softDoingLimit - 1);
    saveLedger();
    rerenderDispatchInPlace();
  });

  root.querySelector("#dispatch-limit-inc")?.addEventListener("click", () => {
    if (ledger.softDoingLimit >= MAX_SOFT_DOING_LIMIT) return;
    ledger.softDoingLimit = clampSoftLimit(ledger.softDoingLimit + 1);
    saveLedger();
    rerenderDispatchInPlace();
  });

  root.querySelector("#dispatch-export-btn")?.addEventListener("click", () => {
    exportLedgerJson();
  });

  const importFileInput = root.querySelector<HTMLInputElement>(
    "#dispatch-import-file-input"
  );
  root.querySelector("#dispatch-import-btn")?.addEventListener("click", () => {
    importFileInput?.click();
  });
  importFileInput?.addEventListener("change", () => {
    const file = importFileInput.files?.[0];
    importFileInput.value = "";
    if (file) handleImportFile(file);
  });

  // Import conflict resolution controls
  root.querySelector("#dispatch-import-skip-conflicts")?.addEventListener("click", () => {
    if (!pendingImport) return;
    commitImportTasks(
      pendingImport.ready,
      pendingImport.skippedById,
      pendingImport.conflicts.length,
      pendingImport.invalidCount
    );
  });

  root.querySelector("#dispatch-import-include-conflicts")?.addEventListener("click", () => {
    if (!pendingImport) return;
    const allTasks = [
      ...pendingImport.ready,
      ...pendingImport.conflicts.map((c) => c.incoming),
    ];
    commitImportTasks(
      allTasks,
      pendingImport.skippedById,
      0,
      pendingImport.invalidCount
    );
  });

  root.querySelector("#dispatch-import-cancel")?.addEventListener("click", () => {
    pendingImport = null;
    rerenderDispatchInPlace();
  });

  // Filter bar controls (IME-safe search: never re-renders the input itself)
  const searchInput = root.querySelector<HTMLInputElement>("#dispatch-search-input");
  const searchClearBtn = root.querySelector<HTMLButtonElement>("#dispatch-search-clear-btn");
  const syncSearchClearVisibility = () => {
    if (searchClearBtn) searchClearBtn.hidden = !filterState.query;
  };
  searchInput?.addEventListener("compositionstart", () => {
    dispatchComposing = true;
  });
  searchInput?.addEventListener("compositionend", () => {
    dispatchComposing = false;
    filterState.query = searchInput.value;
    syncSearchClearVisibility();
    patchBoardOnlyInPlace();
  });
  searchInput?.addEventListener("blur", () => {
    dispatchComposing = false;
  });
  searchInput?.addEventListener("input", () => {
    filterState.query = searchInput.value;
    syncSearchClearVisibility();
    if (!dispatchComposing) {
      patchBoardOnlyInPlace();
    }
  });

  root.querySelector("#dispatch-search-clear-btn")?.addEventListener("click", () => {
    filterState.query = "";
    rerenderDispatchInPlace();
    document.getElementById("dispatch-search-input")?.focus();
  });

  root
    .querySelector<HTMLSelectElement>("#dispatch-filter-assignee")
    ?.addEventListener("change", (ev) => {
      filterState.assigneeKey = (ev.currentTarget as HTMLSelectElement).value || "all";
      rerenderDispatchInPlace();
    });

  root
    .querySelectorAll<HTMLButtonElement>("[data-dispatch-filter-status]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.dataset.dispatchFilterStatus as
          | "all"
          | DispatchTaskStatus
          | undefined;
        if (!next) return;
        filterState.status = next;
        rerenderDispatchInPlace();
      });
    });

  root.querySelector("#dispatch-reset-filters-btn")?.addEventListener("click", resetAllFilters);

  root
    .querySelectorAll<HTMLButtonElement>(".dispatch-tag-filter-row [data-dispatch-filter-tag]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const tg = btn.dataset.dispatchFilterTag ?? "";
        filterState.tag =
          filterState.tag.toLowerCase() === tg.toLowerCase() ? "" : tg;
        rerenderDispatchInPlace();
      });
    });

  // Board region events
  const boardArea = root.querySelector<HTMLElement>("[data-dispatch-board-area='1']");
  if (boardArea) {
    bindBoardRegionEvents(boardArea);
  }

  // Form mode & editing controls
  root.querySelectorAll<HTMLButtonElement>("[data-dispatch-form-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextBatch = btn.dataset.dispatchFormMode === "batch";
      if (formDraft.batchMode === nextBatch) return;
      formDraft.batchMode = nextBatch;
      pendingSingleConfirm = null;
      pendingBatchConfirm = null;
      alertBanner = null;
      rerenderDispatchInPlace();
    });
  });

  root.querySelector("#dispatch-cancel-edit-btn")?.addEventListener("click", () => {
    clearFormDraft(true);
    alertBanner = null;
    rerenderDispatchInPlace();
  });

  root.querySelector("#dispatch-reset-form-btn")?.addEventListener("click", () => {
    clearFormDraft(true);
    alertBanner = null;
    rerenderDispatchInPlace();
  });

  // Form text inputs (IME-safe: only update module draft & live preview strip)
  const titleInput = root.querySelector<HTMLInputElement>("#dispatch-title-input");
  titleInput?.addEventListener("input", () => {
    formDraft.title = titleInput.value;
    const hadConfirm = Boolean(pendingSingleConfirm || pendingBatchConfirm);
    pendingSingleConfirm = null;
    pendingBatchConfirm = null;
    patchLiveFormHelpersInPlace(hadConfirm);
  });

  const contentInput = root.querySelector<HTMLTextAreaElement>("#dispatch-content-input");
  contentInput?.addEventListener("input", () => {
    formDraft.content = contentInput.value;
    const hadConfirm = Boolean(pendingSingleConfirm || pendingBatchConfirm);
    pendingSingleConfirm = null;
    pendingBatchConfirm = null;
    patchLiveFormHelpersInPlace(hadConfirm);
  });

  const tagsInput = root.querySelector<HTMLInputElement>("#dispatch-tags-input");
  tagsInput?.addEventListener("input", () => {
    formDraft.tagsText = tagsInput.value;
    patchLiveFormHelpersInPlace();
  });

  const noteInput = root.querySelector<HTMLTextAreaElement>("#dispatch-note-input");
  noteInput?.addEventListener("input", () => {
    formDraft.note = noteInput.value;
  });

  const assigneeFilterInput = root.querySelector<HTMLInputElement>(
    "#dispatch-assignee-filter-input"
  );
  assigneeFilterInput?.addEventListener("compositionstart", () => {
    dispatchComposing = true;
  });
  assigneeFilterInput?.addEventListener("compositionend", () => {
    dispatchComposing = false;
    formDraft.assigneeFilter = assigneeFilterInput.value;
    patchAssigneeListOnlyInPlace();
  });
  assigneeFilterInput?.addEventListener("blur", () => {
    dispatchComposing = false;
  });
  assigneeFilterInput?.addEventListener("input", () => {
    formDraft.assigneeFilter = assigneeFilterInput.value;
    if (!dispatchComposing) {
      patchAssigneeListOnlyInPlace();
    }
  });

  // Priority selector
  root.querySelectorAll<HTMLButtonElement>("[data-dispatch-priority]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = btn.dataset.dispatchPriority as DispatchPriority | undefined;
      if (p && VALID_PRIORITIES.has(p) && formDraft.priority !== p) {
        formDraft.priority = p;
        rerenderDispatchInPlace();
      }
    });
  });

  // Assignee picker & batch quick select
  const assigneeList = root.querySelector<HTMLElement>("[data-dispatch-assignee-list='1']");
  if (assigneeList) {
    bindAssigneePickerEvents(assigneeList);
  }

  root.querySelector("#dispatch-batch-pick-realsend")?.addEventListener("click", () => {
    formDraft.batchTargetKeys = lastRenderInput.accounts
      .filter((a) => a.canRealSend)
      .map((a) => `acc:${a.providerId}:${a.uuid}`);
    pendingBatchConfirm = null;
    rerenderDispatchInPlace();
  });

  root.querySelector("#dispatch-batch-pick-all")?.addEventListener("click", () => {
    formDraft.batchTargetKeys = [
      ...lastRenderInput.accounts.map((a) => `acc:${a.providerId}:${a.uuid}`),
      ...lastRenderInput.externalAgents.map((e) => `ext:${e.id}`),
    ];
    pendingBatchConfirm = null;
    rerenderDispatchInPlace();
  });

  root.querySelector("#dispatch-batch-pick-clear")?.addEventListener("click", () => {
    formDraft.batchTargetKeys = [];
    pendingBatchConfirm = null;
    rerenderDispatchInPlace();
  });

  // Alert & Confirmation buttons
  bindJumpTaskButtons(root);

  root.querySelector("[data-dispatch-dismiss-alert]")?.addEventListener("click", () => {
    alertBanner = null;
    rerenderDispatchInPlace();
  });

  root.querySelector("[data-dispatch-dismiss-batch]")?.addEventListener("click", () => {
    lastBatchSummary = null;
    rerenderDispatchInPlace();
  });

  root.querySelector("#dispatch-single-confirm-yes")?.addEventListener("click", () => {
    if (!pendingSingleConfirm) return;
    const autoSend = pendingSingleConfirm.autoSend;
    pendingSingleConfirm = null;
    submitSingleForm(autoSend, true);
  });

  root.querySelector("#dispatch-single-confirm-no")?.addEventListener("click", () => {
    pendingSingleConfirm = null;
    rerenderDispatchInPlace();
  });

  root.querySelector("#dispatch-batch-confirm-all")?.addEventListener("click", () => {
    if (!pendingBatchConfirm) return;
    const plan = pendingBatchConfirm;
    void executeBatchDispatch(plan, true);
  });

  root.querySelector("#dispatch-batch-confirm-clean")?.addEventListener("click", () => {
    if (!pendingBatchConfirm) return;
    const plan = pendingBatchConfirm;
    void executeBatchDispatch(plan, false);
  });

  root.querySelector("#dispatch-batch-confirm-cancel")?.addEventListener("click", () => {
    pendingBatchConfirm = null;
    rerenderDispatchInPlace();
  });

  // Submit buttons
  root.querySelector("#dispatch-submit-send-btn")?.addEventListener("click", () => {
    submitSingleForm(true, false);
  });

  root.querySelector("#dispatch-submit-ledger-btn")?.addEventListener("click", () => {
    submitSingleForm(false, false);
  });

  root.querySelector("#dispatch-submit-save-btn")?.addEventListener("click", () => {
    submitSingleForm(false, false);
  });

  root.querySelector("#dispatch-batch-submit-send-btn")?.addEventListener("click", () => {
    prepareBatchSubmission(true);
  });

  root.querySelector("#dispatch-batch-submit-ledger-btn")?.addEventListener("click", () => {
    prepareBatchSubmission(false);
  });
}
