import type { AccountRecord, NoteRecord, NoteVisibility, ProviderId } from "./types";

/** Compact note visibility popover width (CSS + viewport anchoring). */
export const NOTE_VIS_POPOVER_WIDTH = 260;

export function accountKeyString(providerId: ProviderId, uuid: string): string {
  return `${providerId}:${uuid}`;
}

export function accountKeyFromAccount(acc: AccountRecord): string {
  return accountKeyString(acc.providerId, acc.uuid);
}

type NoteVisibilityInput = Pick<NoteRecord, "visibility" | "allowedAccountIds">;

export function canAccountReadNote(
  note: NoteVisibilityInput,
  callerAccountId: string | null | undefined
): boolean {
  const mode = note.visibility ?? "all";
  if (mode === "all") return true;
  if (mode === "private") return false;
  if (!callerAccountId) return false;
  const allowList = note.allowedAccountIds ?? [];
  return allowList.includes(callerAccountId);
}

export function effectiveNoteVisibility(
  visibility: NoteVisibility | undefined,
  allowedAccountIds: string[] | undefined
): NoteVisibility {
  if (visibility === "selected" && (allowedAccountIds ?? []).length === 0) {
    return "private";
  }
  return visibility ?? "all";
}

export function noteVisibilityTriggerMeta(
  visibility: NoteVisibility | undefined,
  allowedCount: number
): { icon: string; label: string; tone: "all" | "selected" | "private" } {
  const raw = visibility ?? "all";
  if (raw === "private") {
    return { icon: "🔒", label: "仅自己可见", tone: "private" };
  }
  if (raw === "selected") {
    if (allowedCount === 0) {
      return { icon: "👥", label: "指定账号", tone: "selected" };
    }
    return { icon: "👥", label: `指定 ${allowedCount} 个账号`, tone: "selected" };
  }
  return { icon: "🌐", label: "全部 AI 可见", tone: "all" };
}

export function noteVisibilityBadgeHtml(
  visibility: NoteVisibility | undefined,
  allowedCount: number
): string {
  const mode = visibility ?? "all";
  if (mode === "all") return "";
  if (mode === "private") {
    return `<span class="note-vis-badge note-vis-badge--private" title="仅自己可见">🔒</span>`;
  }
  const n = allowedCount > 0 ? allowedCount : 0;
  return `<span class="note-vis-badge note-vis-badge--selected" title="指定账号可见">指定 ${n}</span>`;
}export const NOTE_VIS_POPOVER_WIDTH = 260;
