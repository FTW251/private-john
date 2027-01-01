import type {
  CrossAccountSearchHit,
  CrossAccountSearchResponse,
  LocalMcpStatus,
  McpAuditLogEntry,
  PendingMcpWriteConfirmation,
  SearchIndexStatus,
} from "./types";

export interface RainbowMcpToolDescriptor {
  name: string;
  label: string;
  isWrite: boolean;
  highRisk?: boolean;
}

export const RAINBOW_MCP_TOOLS: RainbowMcpToolDescriptor[] = [
  { name: "list_accounts", label: "账号列表", isWrite: false },
  { name: "get_quota", label: "额度查询", isWrite: false },
  { name: "account_health", label: "健康诊断", isWrite: false },
  { name: "open_account", label: "打开账号", isWrite: true },
  { name: "send_message", label: "发送消息", isWrite: true },
  { name: "broadcast", label: "一键群发", isWrite: true, highRisk: true },
];

export function escapeHtmlBasic(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatBytesKb(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 KB";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

export function formatTimeShort(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return "尚未构建";
  const d = new Date(ms);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return `今天 ${hh}:${mm}`;
  }
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

export function highlightSnippetHtml(snippet: string, query: string): string {
  const terms = Array.from(
    new Set(
      query
        .trim()
        .split(/\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    )
  ).sort((a, b) => b.length - a.length);
  if (terms.length === 0) return escapeHtmlBasic(snippet);
  const pattern = terms
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  try {
    const re = new RegExp(pattern, "gi");
    let out = "";
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(snippet)) !== null) {
      const hit = match[0];
      if (!hit) {
        re.lastIndex += 1;
        continue;
      }
      if (match.index > lastIndex) {
        out += escapeHtmlBasic(snippet.slice(lastIndex, match.index));
      }
      out += `<mark class="cs-hl">${escapeHtmlBasic(hit)}</mark>`;
      lastIndex = match.index + hit.length;
    }
    if (lastIndex < snippet.length) {
      out += escapeHtmlBasic(snippet.slice(lastIndex));
    }
    return out;
  } catch {
    return escapeHtmlBasic(snippet);
  }
}

export interface SettingsMcpCardParams {
  enabled: boolean;
  port: number;
  requireWriteConfirmation: boolean;
  showToken: boolean;
  saving: boolean;
  status: LocalMcpStatus | null | undefined;
  message?: string | null;
  auditLog?: McpAuditLogEntry[];
  t?: (s: string, ...args: Array<string | number>) => string;
}

export function renderSettingsLocalMcpCard(params: SettingsMcpCardParams): string {
  const tr = params.t ?? ((s: string) => s);
  const st = params.status;
  const running = Boolean(st?.running);
  const token = st?.token || "";
  const maskedToken = token
    ? params.showToken
      ? token
      : `${token.slice(0, 8)}••••••••••••${token.slice(-4)}`
    : tr("启用或保存后自动生成 256-bit Token");
  const endpoint = st?.endpoint || `http://127.0.0.1:${params.port || 19732}/mcp`;
  const badgeClass = running ? "ok" : st?.lastError ? "err" : "";
  const badgeText = running
    ? tr("运行中 · 127.0.0.1:{0}", st?.port ?? params.port)
    : st?.lastError
      ? tr("启动失败")
      : tr("已关闭（默认关）");

  const toolsHtml = RAINBOW_MCP_TOOLS.map((tool) => {
    const cls = tool.highRisk
      ? "mcp-tool-chip is-high"
      : tool.isWrite
        ? "mcp-tool-chip is-write"
        : "mcp-tool-chip is-read";
    const lock = tool.isWrite ? "🔒 " : "";
    const tag = tool.highRisk ? "高危确认" : tool.isWrite ? "写·需确认" : "只读";
    return `<span class="${cls}" title="${escapeHtmlBasic(tool.label)} · ${tag}"><code>${lock}${escapeHtmlBasic(tool.name)}</code><em>${tag}</em></span>`;
  }).join("");

  const recentAudit = (params.auditLog ?? []).slice(0, 4);
  const auditHtml =
    recentAudit.length > 0
      ? `
        <div class="mcp-audit-mini">
          <div class="mcp-audit-mini-head">${escapeHtmlBasic(tr("最近调用审计"))}</div>
          ${recentAudit
            .map((entry) => {
              const outCls =
                entry.outcome === "allowed" || entry.outcome === "auto"
                  ? "is-ok"
                  : entry.outcome === "denied" || entry.outcome === "timeout"
                    ? "is-warn"
                    : "is-err";
              const outLbl =
                entry.outcome === "allowed"
                  ? "已放行"
                  : entry.outcome === "auto"
                    ? "自动"
                    : entry.outcome === "denied"
                      ? "已拒绝"
                      : entry.outcome === "timeout"
                        ? "超时取消"
                        : "错误";
              return `
                <div class="mcp-audit-row">
                  <code class="mcp-audit-tool">${escapeHtmlBasic(entry.toolName)}</code>
                  <span class="mcp-audit-summary">${escapeHtmlBasic(entry.summary)}</span>
                  <span class="mcp-audit-outcome ${outCls}">${outLbl}</span>
                  <span class="mcp-audit-time">${escapeHtmlBasic(formatTimeShort(entry.timestampMs))}</span>
                </div>
              `;
            })
            .join("")}
        </div>
      `
      : "";

  return `
    <div class="setting-field rainbow-mcp-card">
      <div class="setting-field-head">
        <div class="rainbow-card-title-wrap">
          <span class="modal-desc">${escapeHtmlBasic(tr("Rainbow 本地 MCP 服务端（127.0.0.1 · Token 鉴权）"))}</span>
          <span class="rainbow-card-sub">${escapeHtmlBasic(tr("仅绑定本机回环地址，不暴露 Cookie 或代理账密；默认关闭"))}</span>
        </div>
        <span class="shortcut-status-pill ${badgeClass}" title="${escapeHtmlBasic(st?.lastError ?? "")}">${escapeHtmlBasic(badgeText)}</span>
      </div>

      <label class="setting-row" for="settings-mcp-enabled">
        <span class="setting-label">${escapeHtmlBasic(tr("启用本地 MCP 服务端（默认关闭）"))}</span>
        <input id="settings-mcp-enabled" class="setting-checkbox" type="checkbox" ${params.enabled ? "checked" : ""} ${params.saving ? "disabled" : ""} />
      </label>

      <label class="setting-row" for="settings-mcp-confirm-write">
        <span class="setting-label">${escapeHtmlBasic(tr("写操作与桌面控制前弹窗人工确认（open_account / send_message / broadcast / diehao_* / desktop_*）"))}</span>
        <input id="settings-mcp-confirm-write" class="setting-checkbox" type="checkbox" ${params.requireWriteConfirmation ? "checked" : ""} ${params.saving ? "disabled" : ""} />
      </label>

      <div class="bridge-grid">
        <div>
          <label class="bridge-sub-label" for="settings-mcp-port">${escapeHtmlBasic(tr("监听端口（固定 127.0.0.1）"))}</label>
          <input id="settings-mcp-port" class="modal-input mono" type="number" min="1024" max="65535" value="${escapeHtmlBasic(String(params.port || 19732))}" ${params.saving ? "disabled" : ""} />
        </div>
        <div>
          <span class="bridge-sub-label">${escapeHtmlBasic(tr("MCP 接入地址"))}</span>
          <input class="modal-input mono" type="text" readonly value="${escapeHtmlBasic(endpoint)}" />
        </div>
      </div>

      <div>
        <span class="bridge-sub-label">${escapeHtmlBasic(tr("Bearer Token 鉴权密钥"))}</span>
        <div class="bridge-token-row">
          <input id="settings-mcp-token-input" class="modal-input mono" type="text" readonly value="${escapeHtmlBasic(maskedToken)}" />
          <button id="settings-mcp-toggle-token-btn" class="btn mini-test-btn" type="button" ${!token ? "disabled" : ""}>${escapeHtmlBasic(params.showToken ? tr("隐藏") : tr("显示"))}</button>
          <button id="settings-mcp-copy-token-btn" class="btn mini-test-btn" type="button" ${!token ? "disabled" : ""}>${escapeHtmlBasic(tr("复制"))}</button>
          <button id="settings-mcp-regen-token-btn" class="btn mini-test-btn" type="button" ${params.saving ? "disabled" : ""}>${escapeHtmlBasic(tr("重置密钥"))}</button>
        </div>
      </div>

      <div class="mcp-tools-matrix">
        <span class="bridge-sub-label">${escapeHtmlBasic(tr("已暴露核心工具（3 只读 + 3 写操作，另含受确认审计保护的 diehao_* 与桌面控制工具）"))}</span>
        <div class="mcp-tools-chips">${toolsHtml}</div>
      </div>

      <div class="bridge-actions-row">
        <button id="settings-mcp-apply-btn" class="btn mini-test-btn primary" type="button" ${params.saving ? "disabled" : ""}>${escapeHtmlBasic(params.saving ? tr("应用中...") : params.enabled ? tr("保存并启动") : tr("保存配置"))}</button>
        <button id="settings-mcp-copy-json-btn" class="btn mini-test-btn" type="button" ${!token ? "disabled" : ""}>${escapeHtmlBasic(tr("复制客户端配置 JSON"))}</button>
      </div>

      ${st?.lastError ? `<div class="modal-hint error-hint">${escapeHtmlBasic(st.lastError)}</div>` : ""}
      ${params.message ? `<div class="modal-hint ok-hint">${escapeHtmlBasic(params.message)}</div>` : ""}
      ${auditHtml}
    </div>
  `;
}

export interface SettingsFtsCardParams {
  status: SearchIndexStatus | null | undefined;
  ftsEnabledFallback: boolean;
  busy: boolean;
  message?: string | null;
  error?: string | null;
  t?: (s: string, ...args: Array<string | number>) => string;
}

export function renderSettingsSearchFtsCard(params: SettingsFtsCardParams): string {
  const tr = params.t ?? ((s: string) => s);
  const st = params.status;
  const ftsEnabled = st ? st.ftsEnabled : params.ftsEnabledFallback;
  const badgeClass = ftsEnabled ? (st?.indexExists ? "ok" : "") : "";
  const badgeText = !ftsEnabled
    ? tr("FTS 已关闭 · 实时扫描")
    : st?.indexExists
      ? tr("FTS5 已索引 · {0} 条", st.indexedDocs)
      : tr("FTS5 待首次构建");

  return `
    <div class="setting-field rainbow-fts-card">
      <div class="setting-field-head">
        <div class="rainbow-card-title-wrap">
          <span class="modal-desc">${escapeHtmlBasic(tr("跨账号搜索 · SQLite FTS5 本地索引"))}</span>
          <span class="rainbow-card-sub">${escapeHtmlBasic(tr("仅检索本机已有聊天记录与笔记本（含 SQLite 历史归档），不联网、可随时清除或关闭"))}</span>
        </div>
        <span class="shortcut-status-pill ${badgeClass}">${escapeHtmlBasic(badgeText)}</span>
      </div>

      <label class="setting-row" for="settings-fts-enabled">
        <span class="setting-label">${escapeHtmlBasic(tr("启用 SQLite FTS5 全文检索索引（支持中文短语与多词匹配）"))}</span>
        <input id="settings-fts-enabled" class="setting-checkbox" type="checkbox" ${ftsEnabled ? "checked" : ""} ${params.busy ? "disabled" : ""} />
      </label>

      <div class="fts-stats-grid">
        <div class="fts-stat-pill">
          <span class="fts-stat-val">${st?.indexedDocs ?? 0}</span>
          <span class="fts-stat-lbl">${escapeHtmlBasic(tr("索引总量"))}</span>
        </div>
        <div class="fts-stat-pill">
          <span class="fts-stat-val">${st?.directDocs ?? 0}</span>
          <span class="fts-stat-lbl">${escapeHtmlBasic(tr("单聊消息"))}</span>
        </div>
        <div class="fts-stat-pill">
          <span class="fts-stat-val">${st?.groupDocs ?? 0}</span>
          <span class="fts-stat-lbl">${escapeHtmlBasic(tr("群聊消息"))}</span>
        </div>
        <div class="fts-stat-pill">
          <span class="fts-stat-val">${st?.noteDocs ?? 0}</span>
          <span class="fts-stat-lbl">${escapeHtmlBasic(tr("全局笔记"))}</span>
        </div>
        <div class="fts-stat-pill">
          <span class="fts-stat-val">${escapeHtmlBasic(formatBytesKb(st?.indexSizeBytes ?? 0))}</span>
          <span class="fts-stat-lbl">${escapeHtmlBasic(tr("索引占用"))}</span>
        </div>
        <div class="fts-stat-pill">
          <span class="fts-stat-val fts-stat-time">${escapeHtmlBasic(formatTimeShort(st?.lastBuiltAtMs))}</span>
          <span class="fts-stat-lbl">${escapeHtmlBasic(tr("最近构建"))}</span>
        </div>
      </div>

      <div class="bridge-actions-row">
        <button id="settings-fts-rebuild-btn" class="btn mini-test-btn primary" type="button" ${params.busy || !ftsEnabled ? "disabled" : ""}>${escapeHtmlBasic(params.busy ? tr("处理中...") : tr("立即重建索引"))}</button>
        <button id="settings-fts-clear-btn" class="btn mini-test-btn danger-outline" type="button" ${params.busy || !st?.indexExists ? "disabled" : ""}>${escapeHtmlBasic(tr("清除本地索引"))}</button>
        <button id="settings-open-cross-search-btn" class="btn mini-test-btn" type="button">${escapeHtmlBasic(tr("打开跨账号搜索"))}</button>
      </div>

      ${params.error ? `<div class="modal-hint error-hint">${escapeHtmlBasic(params.error)}</div>` : ""}
      ${params.message ? `<div class="modal-hint ok-hint">${escapeHtmlBasic(params.message)}</div>` : ""}
    </div>
  `;
}

export function renderMcpWriteConfirmationOverlay(
  pending: PendingMcpWriteConfirmation[],
  busyId: string | null,
  nowMs = Date.now(),
  errorMessage: string | null = null
): string {
  if (!pending || pending.length === 0) return "";
  const cur = pending[0];
  const remainSecs = Math.max(0, Math.ceil((cur.expiresAtMs - nowMs) / 1000));
  const isHigh = cur.riskLevel === "high_write" || cur.toolName === "broadcast";
  const isBusy = busyId === cur.confirmationId;

  const targetsHtml =
    cur.targets.length > 0
      ? `
        <div class="mcp-confirm-section">
          <div class="mcp-confirm-label">目标账号（${cur.targets.length}）</div>
          <div class="mcp-confirm-targets">
            ${cur.targets
              .slice(0, 12)
              .map((tgt) => `<span class="mcp-confirm-target-chip">${escapeHtmlBasic(tgt)}</span>`)
              .join("")}
            ${cur.targets.length > 12 ? `<span class="mcp-confirm-target-chip is-more">+${cur.targets.length - 12} 个</span>` : ""}
          </div>
        </div>
      `
      : "";

  const previewHtml = cur.contentPreview
    ? `
      <div class="mcp-confirm-section">
        <div class="mcp-confirm-label">将要发送的内容预览</div>
        <div class="mcp-confirm-preview">${escapeHtmlBasic(cur.contentPreview)}</div>
      </div>
    `
    : "";

  const errorHtml = errorMessage?.trim()
    ? `<div class="mcp-confirm-error" role="alert">${escapeHtmlBasic(errorMessage.trim())}</div>`
    : "";

  return `
    <div id="mcp-write-confirm-overlay" class="inline-modal mcp-confirm-overlay" role="alertdialog" aria-modal="true" aria-label="本地 MCP 写操作确认">
      <div class="modal-card mcp-confirm-card ${isHigh ? "is-high" : ""}">
        <div class="mcp-confirm-head">
          <div class="mcp-confirm-head-left">
            <span class="mcp-confirm-badge ${isHigh ? "is-high" : ""}">${isHigh ? "高影响写操作" : "写操作需确认"}</span>
            <code class="mcp-confirm-tool">${escapeHtmlBasic(cur.toolName)}</code>
            <span class="mcp-confirm-queue"${pending.length > 1 ? "" : ' style="display:none"'}>${pending.length > 1 ? `待处理 1 / ${pending.length}` : ""}</span>
          </div>
          <span class="mcp-confirm-timer" title="超时将自动拒绝">剩余 ${remainSecs}s</span>
        </div>

        <h3 class="mcp-confirm-title">${escapeHtmlBasic(cur.title)}</h3>
        <p class="mcp-confirm-summary">${escapeHtmlBasic(cur.summary)}</p>

        ${targetsHtml}
        ${previewHtml}

        <div class="mcp-confirm-notice">
          来自本机 <code>127.0.0.1</code> 已鉴权 MCP 客户端的写操作请求；仅在你点击「确认执行」后才会真正调用账号。
        </div>

        ${errorHtml}

        <div class="mcp-confirm-footer">
          <button id="mcp-confirm-deny-btn" class="btn mcp-deny-btn" data-mcp-confirm-action="deny" data-mcp-confirm-id="${escapeHtmlBasic(cur.confirmationId)}" type="button" ${isBusy ? "disabled" : ""}>拒绝</button>
          <button id="mcp-confirm-allow-btn" class="btn primary mcp-allow-btn" data-mcp-confirm-action="allow" data-mcp-confirm-id="${escapeHtmlBasic(cur.confirmationId)}" type="button" ${isBusy ? "disabled" : ""}>${isBusy ? "处理中..." : "确认允许执行"}</button>
        </div>
      </div>
    </div>
  `;
}

export interface CrossSearchModalRenderParams {
  query: string;
  scope: "all" | "direct" | "group" | "note";
  providerId: string;
  accountUuid: string;
  loading: boolean;
  ftsBusy: boolean;
  error?: string | null;
  response: CrossAccountSearchResponse | null;
  indexStatus: SearchIndexStatus | null;
  ftsEnabledFallback: boolean;
  providers: Array<{ id: string; label: string }>;
  accounts: Array<{ providerId: string; uuid: string; label: string }>;
}

export function renderCrossAccountSearchModalHtml(params: CrossSearchModalRenderParams): string {
  const st = params.indexStatus ?? params.response?.indexStatus;
  const ftsEnabled = st ? st.ftsEnabled : params.ftsEnabledFallback;
  const counts = params.response?.counts ?? { all: 0, direct: 0, group: 0, note: 0 };
  const hits: CrossAccountSearchHit[] = params.response?.hits ?? [];
  const engineLabel =
    params.response?.engine === "scan" || !ftsEnabled
      ? "实时扫描（FTS 已关闭）"
      : "SQLite FTS5";

  const scopeTabs: Array<{ id: "all" | "direct" | "group" | "note"; label: string; count: number }> = [
    { id: "all", label: "全部", count: counts.all },
    { id: "direct", label: "单聊", count: counts.direct },
    { id: "group", label: "群聊", count: counts.group },
    { id: "note", label: "笔记", count: counts.note },
  ];

  const filteredAccounts = params.providerId
    ? params.accounts.filter((a) => a.providerId === params.providerId)
    : params.accounts;

  const hitsHtml = !params.query.trim()
    ? `
      <div class="cs-empty-state">
        <div class="cs-empty-title">跨账号本地全文检索</div>
        <div class="cs-empty-desc">支持按关键词检索所有账号的单聊记录（含 SQLite 历史归档）、多 AI 群聊与全局笔记本；支持中英文混合查询，纯本地检索不上传任何数据。</div>
        <div class="cs-quick-tips">
          <span>示例：</span>
          <button class="skill-preset-chip" data-cs-sample="配额" type="button">配额</button>
          <button class="skill-preset-chip" data-cs-sample="代理池" type="button">代理池</button>
          <button class="skill-preset-chip" data-cs-sample="验收" type="button">验收</button>
          <button class="skill-preset-chip" data-cs-sample="MCP" type="button">MCP</button>
        </div>
      </div>
    `
    : params.loading && hits.length === 0
      ? `<div class="cs-empty-state"><div class="cs-empty-desc">正在本地检索中…</div></div>`
      : hits.length === 0
        ? `
          <div class="cs-empty-state">
            <div class="cs-empty-title">未找到匹配「${escapeHtmlBasic(params.query)}」的本地记录</div>
            <div class="cs-empty-desc">可尝试切换平台/范围筛选，或点击下方「重建索引」同步最新本地记录。</div>
          </div>
        `
        : hits
            .map((h) => {
              const kindBadge =
                h.kind === "group" ? "群聊" : h.kind === "note" ? "笔记" : "单聊";
              const kindCls =
                h.kind === "group" ? "is-group" : h.kind === "note" ? "is-note" : "is-direct";
              const titleText =
                h.kind === "direct" && h.topicTitle
                  ? `${h.accountAlias} · ${h.topicTitle}`
                  : h.accountAlias;
              const tagsHtml =
                h.tags && h.tags.length > 0
                  ? `<div class="cs-hit-tags">${h.tags
                      .slice(0, 5)
                      .map((tg) => `<span class="wx-note-tag">#${escapeHtmlBasic(tg)}</span>`)
                      .join("")}</div>`
                  : "";
              return `
                <button
                  class="cs-hit-card"
                  type="button"
                  data-cs-hit-kind="${escapeHtmlBasic(h.kind)}"
                  data-cs-hit-provider="${escapeHtmlBasic(h.providerId)}"
                  data-cs-hit-uuid="${escapeHtmlBasic(h.accountUuid)}"
                  data-cs-hit-topic="${escapeHtmlBasic(h.topicId ?? "")}"
                  data-cs-hit-msg="${escapeHtmlBasic(h.msgId)}"
                >
                  <div class="cs-hit-top">
                    <span class="cs-kind-pill ${kindCls}">${kindBadge}</span>
                    <span class="cs-hit-title">${escapeHtmlBasic(titleText)}</span>
                    <span class="wx-brand-tag">${escapeHtmlBasic(h.providerName)}</span>
                    <span class="cs-hit-sender">${escapeHtmlBasic(h.senderName)}</span>
                    <span class="cs-hit-time">${escapeHtmlBasic(formatTimeShort(h.createdAtMs))}</span>
                  </div>
                  <div class="cs-hit-snippet">${highlightSnippetHtml(h.snippet, params.query)}</div>
                  ${tagsHtml}
                </button>
              `;
            })
            .join("");

  return `
    <div class="inline-modal cs-modal-backdrop" id="cross-search-modal-backdrop" role="dialog" aria-modal="true" aria-label="跨账号搜索">
      <div class="modal-card cs-modal-card">
        <div class="cs-modal-head">
          <div class="cs-head-title-group">
            <span class="modal-title">跨账号本地搜索</span>
            <span class="cs-engine-pill ${ftsEnabled ? "is-fts" : "is-scan"}">
              ${escapeHtmlBasic(engineLabel)}${params.response ? ` · ${params.response.elapsedMs}ms` : ""}
            </span>
          </div>
          <button id="cs-close-btn" class="ghost-icon-btn modal-close-x" type="button" title="关闭">×</button>
        </div>

        <div class="cs-search-input-row">
          <input
            id="cross-search-input"
            class="modal-input cs-search-input"
            type="text"
            placeholder="输入关键词搜索所有账号的单聊、群聊与笔记（支持中文短语 + 英文前缀）…"
            value="${escapeHtmlBasic(params.query)}"
            autocomplete="off"
          />
          ${params.query ? `<button id="cs-clear-query-btn" class="btn mini-test-btn" type="button">清空</button>` : ""}
          <button id="cs-submit-btn" class="btn primary mini-test-btn" type="button" ${params.loading ? "disabled" : ""}>${params.loading ? "检索中…" : "搜索"}</button>
        </div>

        <div class="cs-filters-bar">
          <div class="cs-scope-tabs" role="tablist" aria-label="搜索范围">
            ${scopeTabs
              .map(
                (tab) => {
                  const active = params.scope === tab.id;
                  return `
                  <button
                    class="cs-scope-pill${active ? " is-active" : ""}"
                    data-cs-scope="${tab.id}"
                    type="button"
                    role="tab"
                    aria-selected="${active ? "true" : "false"}"
                  >
                    <span class="cs-scope-pill-label">${tab.label}</span>
                    ${params.query.trim() ? `<span class="cs-scope-pill-count">${tab.count}</span>` : ""}
                  </button>
                `;
                }
              )
              .join("")}
          </div>
          <div class="cs-select-filters">
            <select id="cs-provider-filter" class="modal-input cs-filter-select" aria-label="按平台筛选">
              <option value="">全部平台</option>
              ${params.providers
                .map(
                  (p) =>
                    `<option value="${escapeHtmlBasic(p.id)}" ${params.providerId === p.id ? "selected" : ""}>${escapeHtmlBasic(p.label)}</option>`
                )
                .join("")}
            </select>
            <select id="cs-account-filter" class="modal-input cs-filter-select" aria-label="按账号筛选">
              <option value="">全部账号</option>
              ${filteredAccounts
                .map(
                  (a) =>
                    `<option value="${escapeHtmlBasic(a.uuid)}" ${params.accountUuid === a.uuid ? "selected" : ""}>${escapeHtmlBasic(a.label)}</option>`
                )
                .join("")}
            </select>
          </div>
        </div>

        ${params.error ? `<div class="update-error-box" style="margin:0 0 8px;">${escapeHtmlBasic(params.error)}</div>` : ""}

        <div class="cs-results-list">
          ${hitsHtml}
        </div>

        <div class="cs-fts-footer">
          <div class="cs-fts-footer-left">
            <label class="cs-fts-toggle">
              <input id="cs-fts-toggle-checkbox" class="setting-checkbox" type="checkbox" ${ftsEnabled ? "checked" : ""} ${params.ftsBusy ? "disabled" : ""} />
              <span>FTS5 索引</span>
            </label>
            <span class="cs-fts-meta">
              ${
                st && st.indexExists
                  ? `已索引 ${st.indexedDocs} 条（单聊 ${st.directDocs} / 群聊 ${st.groupDocs} / 笔记 ${st.noteDocs}）· ${formatBytesKb(st.indexSizeBytes)}`
                  : ftsEnabled
                    ? "尚未生成索引（首次检索自动构建）"
                    : "FTS 索引已关闭，当前仅本地实时扫描"
              }
            </span>
          </div>
          <div class="cs-fts-footer-actions">
            <button id="cs-fts-rebuild-btn" class="btn mini-test-btn" type="button" ${params.ftsBusy || !ftsEnabled ? "disabled" : ""}>重建索引</button>
            <button id="cs-fts-clear-btn" class="btn mini-test-btn danger-outline" type="button" ${params.ftsBusy || !st?.indexExists ? "disabled" : ""}>清除索引</button>
          </div>
        </div>
      </div>
    </div>
  `;
}
