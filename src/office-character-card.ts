// SPEC-actions §24：点击小人弹出星露谷风木框角色卡片（办公室专用浮层）

import { idleEmployeeFrameId, officeAtlas } from "./office-atlas";
import { MANAGER_OFFICES } from "./office-layout";
import type { OfficePresence } from "./office";

export type OfficeCharacterCardTarget =
  | {
      kind: "account";
      key: string;
      providerId: string;
      uuid: string;
      name: string;
      providerName: string;
      presence: OfficePresence;
      presenceLabel: string;
      taskText: string;
      avatarUrl?: string;
    }
  | {
      kind: "manager";
      managerId: string;
      name: string;
      taskText: string;
      presence: OfficePresence;
      presenceLabel: string;
      avatarUrl?: string;
    };

export interface OfficeCharacterCardActions {
  onOpenChat: (target: OfficeCharacterCardTarget) => void | Promise<void>;
  onDispatch: (target: OfficeCharacterCardTarget) => void | Promise<void>;
  onViewProxy: (target: OfficeCharacterCardTarget) => void | Promise<void>;
  onMeetingPlaceholder: (target: OfficeCharacterCardTarget) => void;
}

interface AnchorPx {
  x: number;
  y: number;
}

const CARD_DESKTOP_W = 268;
const CARD_GAP = 12;
const CARD_MARGIN = 12;
const NARROW_MQ = "(max-width: 640px)";

let actions: OfficeCharacterCardActions | null = null;
let hostEl: HTMLElement | null = null;
let backdropEl: HTMLDivElement | null = null;
let cardEl: HTMLDivElement | null = null;
let openTarget: OfficeCharacterCardTarget | null = null;
let flipBelow = false;
let escBound = false;
let resizeBound = false;

export function bindOfficeCharacterCardActions(next: OfficeCharacterCardActions): void {
  actions = next;
}

export function mountOfficeCharacterCardHost(stageRoot: HTMLElement): void {
  if (hostEl && hostEl.parentElement === stageRoot) return;
  teardownOfficeCharacterCardHost();
  hostEl = stageRoot;

  backdropEl = document.createElement("div");
  backdropEl.className = "office-char-backdrop";
  backdropEl.hidden = true;
  backdropEl.addEventListener("click", () => closeOfficeCharacterCard());

  cardEl = document.createElement("div");
  cardEl.className = "office-char-card";
  cardEl.setAttribute("role", "dialog");
  cardEl.setAttribute("aria-modal", "true");
  cardEl.hidden = true;
  cardEl.innerHTML = buildCardInnerHtml();
  cardEl.addEventListener("click", (ev) => ev.stopPropagation());

  bindCardButtonHandlers(cardEl);

  stageRoot.appendChild(backdropEl);
  stageRoot.appendChild(cardEl);

  if (!resizeBound) {
    resizeBound = true;
    window.addEventListener("resize", () => {
      if (openTarget) repositionOfficeCharacterCard(openTarget);
    });
    const mq = window.matchMedia(NARROW_MQ);
    mq.addEventListener?.("change", () => {
      if (openTarget) repositionOfficeCharacterCard(openTarget);
    });
  }
}

export function teardownOfficeCharacterCardHost(): void {
  closeOfficeCharacterCard();
  backdropEl?.remove();
  cardEl?.remove();
  backdropEl = null;
  cardEl = null;
  hostEl = null;
}

export function isOfficeCharacterCardOpen(): boolean {
  return Boolean(openTarget);
}

export function closeOfficeCharacterCard(): void {
  if (!cardEl || !backdropEl) {
    openTarget = null;
    return;
  }
  openTarget = null;
  cardEl.hidden = true;
  backdropEl.hidden = true;
  cardEl.classList.remove("is-open");
  backdropEl.classList.remove("is-open");
  unbindEsc();
}

export function openOfficeCharacterCard(target: OfficeCharacterCardTarget, anchor: AnchorPx): void {
  if (!cardEl || !backdropEl || !hostEl) return;
  openTarget = target;
  fillCardContent(target);
  repositionOfficeCharacterCard(target, anchor);
  const narrow = window.matchMedia(NARROW_MQ).matches;
  backdropEl.hidden = !narrow;
  cardEl.hidden = false;
  requestAnimationFrame(() => {
    cardEl?.classList.add("is-open");
    if (narrow) backdropEl?.classList.add("is-open");
  });
  bindEsc();
}

export function repositionOfficeCharacterCard(
  _target: OfficeCharacterCardTarget,
  anchor?: AnchorPx
): void {
  if (!cardEl || !hostEl) return;
  const narrow = window.matchMedia(NARROW_MQ).matches;
  const stageW = hostEl.clientWidth;
  const stageH = hostEl.clientHeight;
  const cardW = narrow
    ? Math.min(300, Math.max(240, stageW - CARD_MARGIN * 2))
    : CARD_DESKTOP_W;

  cardEl.style.width = `${cardW}px`;

  if (narrow) {
    flipBelow = false;
    cardEl.style.left = `${Math.round((stageW - cardW) / 2)}px`;
    cardEl.style.top = `${Math.round(Math.max(CARD_MARGIN, (stageH - cardEl.offsetHeight) / 2))}px`;
    cardEl.classList.remove("is-flip-below", "is-centered");
    cardEl.classList.add("is-centered");
    return;
  }

  const ax = anchor?.x ?? stageW / 2;
  const ay = anchor?.y ?? stageH / 2;
  let left = ax - cardW / 2;
  left = Math.max(CARD_MARGIN, Math.min(left, stageW - cardW - CARD_MARGIN));

  const cardH = cardEl.offsetHeight || 300;
  let top = ay - CARD_GAP - cardH;
  flipBelow = top < CARD_MARGIN;
  if (flipBelow) {
    top = ay + CARD_GAP + 14;
    top = Math.min(top, stageH - cardH - CARD_MARGIN);
  } else {
    top = Math.max(CARD_MARGIN, top);
  }

  cardEl.style.left = `${Math.round(left)}px`;
  cardEl.style.top = `${Math.round(top)}px`;
  cardEl.classList.remove("is-centered");
  cardEl.classList.toggle("is-flip-below", flipBelow);
}

export function presenceStatusUi(presence: OfficePresence, label: string): {
  pillClass: string;
  dotClass: string;
  pillText: string;
} {
  switch (presence) {
    case "online":
      return { pillClass: "is-online", dotClass: "is-online", pillText: label || "在线" };
    case "low":
      return { pillClass: "is-low", dotClass: "is-low", pillText: label || "低额" };
    case "limited":
      return { pillClass: "is-limited", dotClass: "is-limited", pillText: label || "限额" };
    case "offline":
      return { pillClass: "is-offline", dotClass: "is-offline", pillText: label || "离线" };
    default:
      return { pillClass: "is-offline", dotClass: "is-offline", pillText: label || "未知" };
  }
}

export function buildAccountAvatarUrl(archetype: number): string | undefined {
  const { frameId } = idleEmployeeFrameId(archetype, "down");
  return officeAtlas.getThumbnailDataUrl("employees", frameId, 44) ?? undefined;
}

export function buildManagerAvatarUrl(atlasPrefix: string): string | undefined {
  const frameId = `${atlasPrefix}_desk_0`;
  return officeAtlas.getThumbnailDataUrl("managers", frameId, 44) ?? undefined;
}

export function managerTaskText(managerIndex: number, signatureMode: boolean): string {
  const names = ["架构批注与流程图中", "灵感闪现 · 轻抿咖啡", "锐利审视双屏中", "悬浮冥想编排中"];
  if (signatureMode) return names[managerIndex] ?? "主管室专属动作中";
  return "主管室坐镇 · 巡阅进度";
}

export function managerIdFromIndex(idx: number): string {
  return MANAGER_OFFICES[idx]?.id ?? `mgr-${idx}`;
}

function buildCardInnerHtml(): string {
  return `
    <span class="office-char-rivet office-char-rivet-tl" aria-hidden="true"></span>
    <span class="office-char-rivet office-char-rivet-tr" aria-hidden="true"></span>
    <span class="office-char-rivet office-char-rivet-bl" aria-hidden="true"></span>
    <span class="office-char-rivet office-char-rivet-br" aria-hidden="true"></span>
    <span class="office-char-arrow" aria-hidden="true"></span>
    <button type="button" class="office-char-close" data-office-char-close aria-label="关闭">×</button>
    <div class="office-char-body">
      <div class="office-char-head-row">
        <div class="office-char-avatar-wrap">
          <div class="office-char-avatar" data-office-char-avatar></div>
          <span class="office-char-status-dot" data-office-char-dot></span>
        </div>
        <div class="office-char-title-wrap">
          <div class="office-char-name" data-office-char-name></div>
          <span class="office-char-presence-pill" data-office-char-pill></span>
        </div>
      </div>
      <section class="office-char-task" aria-label="当前任务">
        <div class="office-char-task-label">当前任务</div>
        <div class="office-char-task-text" data-office-char-task></div>
      </section>
      <div class="office-char-actions-row">
        <button type="button" class="office-char-btn is-primary" data-office-char-action="chat">打开对话</button>
        <button type="button" class="office-char-btn is-secondary" data-office-char-action="dispatch">派单</button>
        <button type="button" class="office-char-btn is-secondary" data-office-char-action="proxy">查看代理</button>
      </div>
      <button type="button" class="office-char-meeting-btn" data-office-char-action="meeting">拉进会议（群聊）</button>
    </div>
  `;
}

function bindCardButtonHandlers(root: HTMLElement): void {
  root.querySelector("[data-office-char-close]")?.addEventListener("click", () => closeOfficeCharacterCard());
  root.querySelectorAll<HTMLButtonElement>("[data-office-char-action]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!openTarget || !actions) return;
      const action = btn.dataset.officeCharAction;
      const target = openTarget;
      if (action === "meeting") {
        actions.onMeetingPlaceholder(target);
        return;
      }
      closeOfficeCharacterCard();
      if (action === "chat") await actions.onOpenChat(target);
      else if (action === "dispatch") await actions.onDispatch(target);
      else if (action === "proxy") await actions.onViewProxy(target);
    });
  });
}

function fillCardContent(target: OfficeCharacterCardTarget): void {
  if (!cardEl) return;
  const ui = presenceStatusUi(target.presence, target.presenceLabel);
  const nameEl = cardEl.querySelector<HTMLElement>("[data-office-char-name]");
  const pillEl = cardEl.querySelector<HTMLElement>("[data-office-char-pill]");
  const taskEl = cardEl.querySelector<HTMLElement>("[data-office-char-task]");
  const dotEl = cardEl.querySelector<HTMLElement>("[data-office-char-dot]");
  const avEl = cardEl.querySelector<HTMLElement>("[data-office-char-avatar]");

  if (nameEl) nameEl.textContent = target.name;
  if (pillEl) {
    pillEl.textContent = ui.pillText;
    pillEl.className = `office-char-presence-pill ${ui.pillClass}`;
  }
  if (taskEl) taskEl.textContent = target.taskText;
  if (dotEl) dotEl.className = `office-char-status-dot ${ui.dotClass}`;

  if (avEl) {
    if (target.avatarUrl) {
      avEl.textContent = "";
      avEl.style.backgroundImage = `url("${target.avatarUrl}")`;
    } else {
      avEl.style.backgroundImage = "";
      avEl.textContent = target.name.trim().charAt(0).toUpperCase() || "?";
    }
  }

  cardEl.setAttribute("aria-label", `${target.name} 角色卡片`);
}

function bindEsc(): void {
  if (escBound) return;
  escBound = true;
  window.addEventListener("keydown", onEscKey, true);
}

function unbindEsc(): void {
  if (!escBound) return;
  escBound = false;
  window.removeEventListener("keydown", onEscKey, true);
}

function onEscKey(ev: KeyboardEvent): void {
  if (ev.key !== "Escape" || !openTarget) return;
  const t = ev.target as HTMLElement | null;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
  ev.preventDefault();
  closeOfficeCharacterCard();
}