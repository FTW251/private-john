/**
 * Stardew Valley Cozy Wood UI — Phase 1 Acceptance Preview Entry
 * Renders with mock data:
 *   1. Main desktop shell + wooden topbar (carved "Rainbow" plaque & wood capsules)
 *   2. Left wooden dock rail + middle sidebar (mini live office status strip)
 *   3. Cream account list cards (circular avatars, 8px pixel LED dots, rounded
 *      quota troughs, terracotta unread badges, active 3px sage indicator bar)
 *   4. Sample chat window (paper backdrop, sage/cream bubbles, #2E2219 code
 *      block, desktop stationery floating composer with sage toggle & wood btn)
 *
 * URL Params for fast commander screenshots:
 *   ?theme=light  (default · 暖阳木屋)
 *   ?theme=dark   (深夜灯火)
 *   ?account=codex|muse|grok|ag|group|muse07|hark03
 *   ?page=chat|dispatch|proxy|notebook|matrix|settings
 */

import { renderRainbowAppLogoSvg } from "./app-logo-svg";
import {
  renderCrossAccountSearchModalHtml,
  renderMcpWriteConfirmationOverlay,
  renderSettingsLocalMcpCard,
  renderSettingsSearchFtsCard,
} from "./mcp-search-helpers";
import "./tokens.css";
import "./styles.css";
import "./dispatch.css";
import "./matrix.css";
import "./preview-ui.css";

export type PreviewTheme = "light" | "dark";
export type PreviewFilter = "all" | "online" | "alert";
export type PreviewPage =
  | "chat"
  | "dispatch"
  | "proxy"
  | "notebook"
  | "matrix"
  | "settings"
  | "cross-search"
  | "mcp-confirm";
export type PreviewSettingsTab =
  | "general"
  | "appearance"
  | "automation"
  | "integrations"
  | "network";

export interface PreviewUiOptions {
  theme?: PreviewTheme;
  initialPage?: PreviewPage;
  initialAccountId?: string;
}

const PREVIEW_PAGE_IDS: PreviewPage[] = [
  "chat",
  "dispatch",
  "proxy",
  "notebook",
  "matrix",
  "settings",
  "cross-search",
  "mcp-confirm",
];

function parsePreviewPage(raw: string | null): PreviewPage | null {
  if (!raw) return null;
  return PREVIEW_PAGE_IDS.includes(raw as PreviewPage) ? (raw as PreviewPage) : null;
}

interface MockMessage {
  id: string;
  role: "user" | "assistant";
  senderName?: string;
  senderBadge?: string;
  time: string;
  html: string;
}

interface MockAccount {
  id: string;
  alias: string;
  initials: string;
  avatarTone: string;
  providerShort: string;
  providerBadgeClass: string;
  supervisor?: boolean;
  isGroup?: boolean;
  pinned?: boolean;
  presence: "online" | "low" | "limited" | "offline";
  presenceLabel: string;
  unread: number;
  timeText: string;
  preview: string;
  quotaTone: "normal" | "extra" | "low" | "limited" | "none";
  quotaPct: number;
  quotaText: string;
  resetText: string;
  alertBanner?: string;
  messages: MockMessage[];
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const APP_LOGO_SVG = renderRainbowAppLogoSvg("glass-topbar-brand-img", "Rainbow");

const ICON_CHAT = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;
const ICON_GROUP = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`;
const ICON_SEARCH = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`;
const ICON_PLUS = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`;
const ICON_SORT = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M7 12h10"/><path d="M10 18h4"/></svg>`;
const ICON_BRAIN = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2a3.5 3.5 0 0 0-3.5 3.5c0 .6.1 1.1.4 1.6A3.5 3.5 0 0 0 4 10.5c0 1.2.6 2.2 1.5 2.8A3.5 3.5 0 0 0 7 19.5c.8.3 1.7.5 2.5.5H12V2H9.5z"/><path d="M14.5 2a3.5 3.5 0 0 1 3.5 3.5c0 .6-.1 1.1-.4 1.6A3.5 3.5 0 0 1 20 10.5c0 1.2-.6 2.2-1.5 2.8A3.5 3.5 0 0 1 17 19.5c-.8.3-1.7.5-2.5.5H12V2h2.5z"/></svg>`;
const ICON_SLIDERS = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>`;
const ICON_SETTINGS = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;
const ICON_SUN = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`;
const ICON_MOON = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
const ICON_CABIN = `<svg width="14" height="14" viewBox="0 0 16 16" shape-rendering="crispEdges"><path d="M8 1L1 7h2v7h10V7h2L8 1z" fill="currentColor" opacity="0.22"/><path d="M8 2L2 7h2v6h8V7h2L8 2zm-1 9V8h2v3H7z" fill="currentColor"/></svg>`;
const ICON_SEND = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>`;
const ICON_HAMMER = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 12-8.5 8.5c-.83.83-2.17.83-3 0 0 0 0 0 0 0a2.12 2.12 0 0 1 0-3L12 9"/><path d="M17.64 15 22 10.64"/><path d="m20.91 11.7-1.25-1.25c-.6-.6-.93-1.4-.93-2.25v-.86L16.01 4.6a5.56 5.56 0 0 0-3.94-1.64H9l.92.82A6.18 6.18 0 0 1 12 8.4v1.56l2 2h2.47l2.26 1.91"/></svg>`;
const ICON_BROADCAST = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9"/><path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5"/><circle cx="12" cy="12" r="2"/><path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5"/><path d="M19.1 4.9C23 8.8 23 15.1 19.1 19"/></svg>`;

function buildMockAccounts(): MockAccount[] {
  return [
    {
      id: "codex",
      alias: "Codex · 主调度",
      initials: "CX",
      avatarTone: "sd-av-codex",
      providerShort: "Codex ⚡协议",
      providerBadgeClass: "proto",
      supervisor: true,
      pinned: true,
      presence: "online",
      presenceLabel: "在线 · 主管常驻",
      unread: 0,
      timeText: "14:32",
      preview: "tokens.css 与暖阳木屋第一阶段外壳已就绪，请验收",
      quotaTone: "normal",
      quotaPct: 82,
      quotaText: "余 82% · Pro",
      resetText: "3h后重置",
      messages: [
        {
          id: "m-1",
          role: "user",
          time: "14:28",
          html: `<p>帮我按 <span class="sd-inline-code">SPEC-actions.md</span> 第 15 节核对一下「暖阳木屋 / 深夜灯火」第一阶段落地清单，确认正文可读性和低功耗上限。</p>`,
        },
        {
          id: "m-2",
          role: "assistant",
          senderName: "Codex · 主调度",
          senderBadge: "主管",
          time: "14:30",
          html: `
            <p>已按第 15 节完成第一阶段设计变量与主界面换肤验证。像素装饰严格收敛在<strong>木质铭牌、8px 状态灯、圆角角标与边框</strong>，正文与代码全部使用现代无衬线与等宽字体，确保长时间阅读不累眼。</p>
            <div class="md-code-block">
              <div class="md-code-head">
                <span>css · src/tokens.css</span>
                <button class="md-copy-code-btn" data-copy-sample="1" type="button">复制</button>
              </div>
              <pre class="md-pre"><span class="sd-code-tok-cmt">/* 亮色默认 · 暖阳木屋 (SPEC §15.2) */</span>
<span class="sd-code-tok-prop">--bg-app</span>: <span class="sd-code-tok-val">#F6EFE2</span>;            <span class="sd-code-tok-cmt">/* 奶油纸底 */</span>
<span class="sd-code-tok-prop">--bg-surface</span>: <span class="sd-code-tok-val">#FFFDF7</span>;        <span class="sd-code-tok-cmt">/* 卡片与聊天主区 */</span>
<span class="sd-code-tok-prop">--bg-wood-sidebar</span>: <span class="sd-code-tok-val">#E8D4B4</span>;   <span class="sd-code-tok-cmt">/* 暖木侧栏与顶栏 */</span>
<span class="sd-code-tok-prop">--accent-sage</span>: <span class="sd-code-tok-val">#6B8E70</span>;       <span class="sd-code-tok-cmt">/* 鼠尾草绿主按钮 */</span>
<span class="sd-code-tok-prop">--accent-terracotta</span>: <span class="sd-code-tok-val">#C86D51</span>; <span class="sd-code-tok-cmt">/* 陶土未读与告警 */</span></pre>
            </div>
            <table class="md-table">
              <thead>
                <tr>
                  <th>验收维度</th>
                  <th>亮色「暖阳木屋」</th>
                  <th>暗色「深夜灯火」</th>
                  <th>约束指标</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>纸底 / 卡片</td>
                  <td><span class="sd-swatch-dot" style="background:#F6EFE2"></span>#F6EFE2 / #FFFDF7</td>
                  <td><span class="sd-swatch-dot" style="background:#221912"></span>#221912 / #2E2219</td>
                  <td>14px 圆角 · 1.5px 描边</td>
                </tr>
                <tr>
                  <td>主按钮 / 告警</td>
                  <td><span class="sd-swatch-dot" style="background:#6B8E70"></span>#6B8E70 / #C86D51</td>
                  <td><span class="sd-swatch-dot" style="background:#7FA684"></span>#7FA684 / #D98265</td>
                  <td>2px 木框 · 按压下移 2px</td>
                </tr>
                <tr>
                  <td>动效与功耗</td>
                  <td>160–220ms 轻缓过渡</td>
                  <td>无全局模糊滤镜</td>
                  <td>30 FPS 静音 · 零空转</td>
                </tr>
              </tbody>
            </table>
          `,
        },
        {
          id: "m-3",
          role: "user",
          time: "14:31",
          html: `<p>侧栏和账号列表的视觉层级很干净！点顶部主题开关可以直接切换「深夜灯火」吗？</p>`,
        },
        {
          id: "m-4",
          role: "assistant",
          senderName: "Codex · 主调度",
          senderBadge: "主管",
          time: "14:32",
          html: `<p>可以！点击顶栏右侧 <strong>☀ / 🌙</strong> 胶囊或访问 <span class="sd-inline-code">?theme=dark</span> 即可实时切换深胡桃木夜景；未改造的矩阵、派单账本、浮窗也会通过 <span class="sd-inline-code">tokens.css</span> 变量桥接自动继承暖木色盘，且 <strong>main.ts 零改动</strong>。</p>`,
        },
      ],
    },
    {
      id: "muse",
      alias: "Muse · 创意规划",
      initials: "MS",
      avatarTone: "sd-av-muse",
      providerShort: "Muse ⚡协议",
      providerBadgeClass: "proto",
      supervisor: true,
      presence: "online",
      presenceLabel: "在线 · 咖啡灵感中",
      unread: 3,
      timeText: "14:26",
      preview: "暖阳木屋与深夜灯火配色对比度已全部核对通过 ✓",
      quotaTone: "normal",
      quotaPct: 68,
      quotaText: "余 68% · Max",
      resetText: "2h后重置",
      messages: [
        {
          id: "ms-1",
          role: "user",
          time: "14:21",
          html: `<p>Muse，帮我看一下奶油小卡片放在暖木侧栏里会不会发白发飘？</p>`,
        },
        {
          id: "ms-2",
          role: "assistant",
          senderName: "Muse · 创意规划",
          senderBadge: "主管",
          time: "14:26",
          html: `<p>不会发飘！左侧窄导航栏用 <span class="sd-inline-code">#E8D4B4</span> 暖木底色框住边界，中间账号列用 <span class="sd-inline-code">#F6EFE2</span> 奶油纸底托住每张 <span class="sd-inline-code">#FFFDF7</span> 奶油小卡，再配上 1.5px 柔和木边和 2px 底部木影，层次刚刚好。</p><p>选中账号后切为鼠尾草浅绿 <span class="sd-inline-code">#E3EDE4</span> + 左侧 3px 鼠尾草竖条，一眼就能定位当前工位。</p>`,
        },
      ],
    },
    {
      id: "grok",
      alias: "Grok · 审查主管",
      initials: "GK",
      avatarTone: "sd-av-grok",
      providerShort: "Grok ⚡协议",
      providerBadgeClass: "proto",
      supervisor: true,
      presence: "low",
      presenceLabel: "低额提醒 · 余 16%",
      unread: 2,
      timeText: "14:19",
      preview: "已复核 14 项圆角与对比度细节，额度条已切陶土红",
      quotaTone: "low",
      quotaPct: 16,
      quotaText: "余 16% · 低额",
      resetText: "45m后重置",
      alertBanner: "当前账号剩余额度仅 16%（预计 45 分钟后重置），可一键切换至空闲账号。",
      messages: [
        {
          id: "gk-1",
          role: "assistant",
          senderName: "Grok · 审查主管",
          senderBadge: "主管",
          time: "14:19",
          html: `<p>已逐项核对第一阶段交付契约：</p><p>1. <strong>零侵入契约</strong>：<span class="sd-inline-code">src/main.ts</span> 未改动任何业务逻辑、标识符或依赖。<br/>2. <strong>陶土低额联动</strong>：当额度进入低额状态时，圆润槽体 <span class="sd-inline-code">#EFE4D0</span> 内进度条自动由鼠尾草绿切为陶土红 <span class="sd-inline-code">#C86D51</span>。<br/>3. <strong>表格数字对齐</strong>：所有额度百分比、时间与状态计数已启用 <span class="sd-inline-code">tabular-nums</span>。</p>`,
        },
      ],
    },
    {
      id: "ag",
      alias: "Anti-Gravity · 重构",
      initials: "AG",
      avatarTone: "sd-av-ag",
      providerShort: "AG · 主管",
      providerBadgeClass: "sd-vip",
      supervisor: true,
      presence: "online",
      presenceLabel: "在线 · 编排中",
      unread: 0,
      timeText: "14:05",
      preview: "tokens.css 级联优先级验证通过，零侵入 main.ts",
      quotaTone: "extra",
      quotaPct: 94,
      quotaText: "余 94% · +额外",
      resetText: "5h后重置",
      messages: [
        {
          id: "ag-1",
          role: "assistant",
          senderName: "Anti-Gravity · 重构",
          senderBadge: "主管",
          time: "14:05",
          html: `<p><span class="sd-inline-code">src/tokens.css</span> 使用 <span class="sd-inline-code">html:root</span> 选择器声明全局语义变量与旧变量桥接，无需改动 <span class="sd-inline-code">matrix.css</span>、<span class="sd-inline-code">dispatch.css</span> 与 <span class="sd-inline-code">floating.css</span> 的布局代码即可完成色盘覆盖。</p>`,
        },
      ],
    },
    {
      id: "group",
      alias: "星露谷改版协同群",
      initials: "群",
      avatarTone: "sd-av-grok",
      providerShort: "群(4)",
      providerBadgeClass: "group",
      isGroup: true,
      presence: "online",
      presenceLabel: "4 位主管在线",
      unread: 2,
      timeText: "13:58",
      preview: "Muse: 聊天窗口信笺输入区配色太治愈了！",
      quotaTone: "none",
      quotaPct: 0,
      quotaText: "",
      resetText: "",
      messages: [
        {
          id: "gp-1",
          role: "assistant",
          senderName: "Muse · 创意规划",
          senderBadge: "主管",
          time: "13:55",
          html: `<p>信笺式输入卡片配鼠尾草绿木扣发送按钮，按下去下移 2px 的清脆木头手感太像星露谷公告栏啦！</p>`,
        },
        {
          id: "gp-2",
          role: "assistant",
          senderName: "Codex · 主调度",
          senderBadge: "主管",
          time: "13:58",
          html: `<p>等指挥官截图验收第一阶段后，我们第二阶段再按节奏推进聊天窗、设置页、矩阵布告栏、浮窗与派单手账全量升级。</p>`,
        },
      ],
    },
    {
      id: "muse07",
      alias: "Muse-07 · 备用工位",
      initials: "07",
      avatarTone: "sd-av-limited",
      providerShort: "Muse · 网页",
      providerBadgeClass: "web",
      presence: "limited",
      presenceLabel: "已限额 · 42m后重置",
      unread: 0,
      timeText: "13:40",
      preview: "已达 5h 额度上限，点击智能切号至空闲工位",
      quotaTone: "limited",
      quotaPct: 100,
      quotaText: "已限额",
      resetText: "42m后重置",
      alertBanner: "该账号已达到 5 小时额度上限（42 分钟后自动恢复），建议智能切换到 Codex · 主调度。",
      messages: [
        {
          id: "m7-1",
          role: "assistant",
          senderName: "Muse-07 · 备用工位",
          time: "13:40",
          html: `<p>本轮 5h 额度已全部消耗完毕，系统已自动为卡片切换陶土红提醒状态，避免误派单。</p>`,
        },
      ],
    },
    {
      id: "hark03",
      alias: "Hark-03 · 夜间值守",
      initials: "H3",
      avatarTone: "sd-av-offline",
      providerShort: "Hark · 网页",
      providerBadgeClass: "web",
      presence: "offline",
      presenceLabel: "离线 · 需重登",
      unread: 0,
      timeText: "昨天",
      preview: "登录态已失效，点击重新认证恢复在线",
      quotaTone: "none",
      quotaPct: 0,
      quotaText: "",
      resetText: "",
      messages: [
        {
          id: "h3-1",
          role: "assistant",
          senderName: "Hark-03 · 夜间值守",
          time: "昨天 23:12",
          html: `<p>当前账号处于离线状态，头像左下角像素状态灯显示为暖灰离线态。点击重登即可重新接入协议池。</p>`,
        },
      ],
    },
  ];
}

const SVG_MATRIX_MARK = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>`;
const SVG_MATRIX_SEARCH = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`;
const SVG_MATRIX_REFRESH = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>`;
const SVG_MATRIX_PROXY = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.93 4.93l2.12 2.12M16.95 16.95l2.12 2.12M2 12h3M19 12h3"/></svg>`;

function renderPreviewDispatchCard(input: {
  title: string;
  content: string;
  status: string;
  priority: "high" | "normal" | "low";
  assignee: string;
  provider: string;
  initials: string;
  avatarClass: string;
  channel: string;
  channelClass: string;
  time: string;
  fp: string;
  tags?: string[];
  primaryBtn: string;
  primaryClass?: string;
}): string {
  const tagsHtml =
    input.tags && input.tags.length > 0
      ? `<div class="dispatch-card-tags">${input.tags.map((tg) => `<span class="dispatch-tag-pill is-static">#${escapeHtml(tg)}</span>`).join("")}</div>`
      : "";
  return `
    <article class="dispatch-card status-${escapeHtml(input.status)} priority-${escapeHtml(input.priority)}">
      <div class="dispatch-card-top">
        <div class="dispatch-card-title-wrap">
          <span class="dispatch-priority-dot is-${escapeHtml(input.priority)}" aria-hidden="true"></span>
          <h4 class="dispatch-card-title">${escapeHtml(input.title)}</h4>
        </div>
        <div class="dispatch-card-top-right">
          <span class="dispatch-status-badge is-${escapeHtml(input.status)}">${escapeHtml(input.status === "doing" ? "进行中" : input.status === "todo" ? "待派" : input.status === "done" ? "已完成" : input.status === "blocked" ? "阻塞" : "已发送")}</span>
        </div>
      </div>
      <p class="dispatch-card-content">${escapeHtml(input.content)}</p>
      <div class="dispatch-card-assignee">
        <span class="dispatch-avatar is-sm is-account ${escapeHtml(input.avatarClass)}">${escapeHtml(input.initials)}</span>
        <div class="dispatch-card-assignee-meta">
          <span class="dispatch-card-assignee-name">${escapeHtml(input.assignee)}</span>
          <span class="dispatch-provider-chip"><span>${escapeHtml(input.provider)}</span></span>
        </div>
        <span class="dispatch-channel-badge ${escapeHtml(input.channelClass)}">${escapeHtml(input.channel)}</span>
      </div>
      ${tagsHtml}
      <div class="dispatch-card-meta">
        <span class="dispatch-card-time">${escapeHtml(input.time)}</span>
        <span class="dispatch-fp-pill">#${escapeHtml(input.fp)}</span>
      </div>
      <div class="dispatch-card-primary-ops">
        <button class="dispatch-pill-btn ${input.primaryClass ?? "is-primary"}" type="button">${escapeHtml(input.primaryBtn)}</button>
      </div>
    </article>
  `;
}

function renderPreviewDispatchPage(): string {
  const lane = (id: string, title: string, dotClass: string, cards: string): string => `
    <section class="dispatch-lane is-lane-${escapeHtml(id)}">
      <header class="dispatch-lane-head">
        <div class="dispatch-lane-title-wrap">
          <span class="dispatch-lane-dot is-${escapeHtml(dotClass)}" aria-hidden="true"></span>
          <h3 class="dispatch-lane-title">${escapeHtml(title)}</h3>
        </div>
        <span class="dispatch-lane-count">${cards ? "1" : "0"}</span>
      </header>
      <div class="dispatch-col-cards">${cards || `<div class="dispatch-lane-empty">拖拽卡片到此处</div>`}</div>
    </section>
  `;

  return `
    <div class="dispatch-wrap sd-preview-dispatch" data-dispatch-root="1">
      <header class="dispatch-header">
        <div class="dispatch-header-left">
          <div class="dispatch-title-row">
            <h2 class="dispatch-page-title">派单防撞账本</h2>
            <span class="dispatch-version-pill">v1</span>
            <button class="dispatch-pill-btn is-ghost" type="button">防撞规则说明</button>
          </div>
          <p class="dispatch-page-sub">主控派单台账 · 自动指纹防重 · 协议已登录号支持直发（预览样例数据）</p>
        </div>
        <div class="dispatch-header-right">
          <div class="dispatch-stats-group">
            <div class="dispatch-stat-pill is-active"><span class="dispatch-stat-num">3</span><span class="dispatch-stat-label">进行中</span></div>
            <div class="dispatch-stat-pill is-done"><span class="dispatch-stat-num">7</span><span class="dispatch-stat-label">今日完成</span></div>
            <div class="dispatch-stat-pill is-blocked"><span class="dispatch-stat-num">1</span><span class="dispatch-stat-label">防撞拦截</span></div>
          </div>
          <div class="dispatch-toolbar-actions">
            <div class="dispatch-limit-stepper">
              <span class="dispatch-limit-label">单号并发上限</span>
              <button class="dispatch-step-btn" type="button" disabled>−</button>
              <span class="dispatch-limit-val">3</span>
              <button class="dispatch-step-btn" type="button">+</button>
            </div>
            <button class="dispatch-pill-btn is-subtle" type="button">导出 JSON</button>
          </div>
        </div>
      </header>
      <div class="dispatch-filter-bar">
        <div class="dispatch-search-wrap">
          <span class="dispatch-search-icon" aria-hidden="true">${ICON_SEARCH}</span>
          <input class="dispatch-search-input" type="text" placeholder="搜索任务标题、正文、标签…" value="" autocomplete="off" />
        </div>
        <select class="dispatch-select" aria-label="按指派人筛选">
          <option>全部指派人</option>
          <option selected>Codex · Codex · 主调度</option>
          <option>Muse · Muse · 创意规划</option>
        </select>
        <div class="dispatch-status-pills">
          <button class="dispatch-filter-chip active" type="button">全部</button>
          <button class="dispatch-filter-chip" type="button">待派</button>
          <button class="dispatch-filter-chip" type="button">进行中</button>
          <button class="dispatch-filter-chip" type="button">已完成</button>
        </div>
      </div>
      <div class="dispatch-main-grid">
        <section class="dispatch-board-col">
          <div class="dispatch-kanban">
            ${lane(
              "todo",
              "待派",
              "todo",
              renderPreviewDispatchCard({
                title: "派活 #27：浮窗与办公室像素场景截图",
                content: "在 preview-ui 补 floating/office 假数据页，沿用 tokens 变量与真实类名。",
                status: "todo",
                priority: "normal",
                assignee: "Muse · 创意规划",
                provider: "Muse",
                initials: "MS",
                avatarClass: "sd-av-muse",
                channel: "⚡ 可真发",
                channelClass: "is-real",
                time: "14:18",
                fp: "a8f2c1",
                tags: ["截图", "phase1"],
                primaryBtn: "⚡ 真发",
              })
            )}
            ${lane(
              "active",
              "进行中 / 已发送",
              "active",
              renderPreviewDispatchCard({
                title: "派活 #26：预览补其他页面假数据",
                content: "dispatch / proxy / notebook / matrix / settings 五页 mock，支持 ?page= 直达。",
                status: "doing",
                priority: "high",
                assignee: "Codex · 主调度",
                provider: "Codex",
                initials: "CX",
                avatarClass: "sd-av-codex",
                channel: "⚡ 可真发",
                channelClass: "is-real",
                time: "14:32",
                fp: "e31b90",
                tags: ["preview"],
                primaryBtn: "完成",
              })
            )}
            ${lane("blocked", "阻塞 / 失败", "blocked", "")}
            ${lane(
              "done",
              "已完成",
              "done",
              renderPreviewDispatchCard({
                title: "派活 #25：侧栏按钮星露谷木扣样式",
                content: "仅 CSS，木框 2px、按压下移 2px、鼠尾草选中态。",
                status: "done",
                priority: "low",
                assignee: "Grok · 审查主管",
                provider: "Grok",
                initials: "GK",
                avatarClass: "sd-av-grok",
                channel: "⚡ 可真发",
                channelClass: "is-real",
                time: "13:40",
                fp: "77ac10",
                primaryBtn: "重开",
                primaryClass: "is-primary",
              })
            )}
          </div>
        </section>
        <aside class="dispatch-form-col">
          <div class="dispatch-form-card">
            <div class="dispatch-form-head">
              <h3 class="dispatch-form-title">新建派单</h3>
              <div class="dispatch-mode-seg">
                <button class="dispatch-mode-btn active" type="button">单人派单</button>
                <button class="dispatch-mode-btn" type="button">批量派单</button>
              </div>
            </div>
            <div class="dispatch-form-body">
              <div class="dispatch-field">
                <label class="dispatch-label">任务标题 <span class="dispatch-req">*</span></label>
                <input class="dispatch-input" type="text" placeholder="例如：整理竞品功能对比表" value="派活 #28：顶栏胶囊木扣验收" />
              </div>
              <div class="dispatch-field">
                <label class="dispatch-label">正文 / Prompt</label>
                <textarea class="dispatch-textarea" rows="4" placeholder="详细说明与可复制 Prompt…">对照 SPEC-actions §15 核对顶栏 lg-topbar-chip 在暗色下的对比度与 2px 木框。</textarea>
              </div>
              <div class="dispatch-field">
                <label class="dispatch-label">优先级</label>
                <div class="dispatch-priority-seg">
                  <button class="dispatch-prio-btn" type="button">低</button>
                  <button class="dispatch-prio-btn active" type="button">普通</button>
                  <button class="dispatch-prio-btn" type="button">高</button>
                </div>
              </div>
              <button class="dispatch-pill-btn is-primary" type="button" style="margin-top:8px">加入账本并发送</button>
            </div>
          </div>
        </aside>
      </div>
    </div>
  `;
}

function renderPreviewMatrixCard(input: {
  alias: string;
  initials: string;
  avatarClass: string;
  provider: string;
  presence: string;
  presenceLabel: string;
  quotaPct: number;
  quotaTone: string;
  quotaText: string;
  proxy?: string;
  active?: boolean;
  unread?: number;
  providerId: string;
}): string {
  return `
    <button class="matrix-card state-${escapeHtml(input.presence)} ${input.active ? "is-active" : ""}" data-matrix-open-provider="${escapeHtml(input.providerId)}" type="button">
      <div class="matrix-card-head">
        <div class="matrix-avatar ${escapeHtml(input.avatarClass)} state-${escapeHtml(input.presence)}">
          <span class="matrix-avatar-fallback">${escapeHtml(input.initials)}</span>
          <span class="matrix-status-dot ${escapeHtml(input.presence)}" aria-hidden="true"></span>
          ${input.unread ? `<span class="matrix-unread-badge">${input.unread}</span>` : ""}
        </div>
        <div class="matrix-card-ident">
          <div class="matrix-card-name-row">
            <span class="matrix-card-name">${escapeHtml(input.alias)}</span>
            ${input.active ? `<span class="matrix-active-chip">当前</span>` : ""}
          </div>
          <div class="matrix-card-tags">
            <span class="matrix-provider-tag">${escapeHtml(input.provider)}</span>
            <span class="matrix-presence-tag state-${escapeHtml(input.presence)}">${escapeHtml(input.presenceLabel)}</span>
          </div>
        </div>
      </div>
      <div class="matrix-card-quota tone-${escapeHtml(input.quotaTone)}">
        <div class="matrix-quota-track"><div class="matrix-quota-fill tone-${escapeHtml(input.quotaTone)}" style="width:${input.quotaPct}%"></div></div>
        <div class="matrix-quota-meta"><span class="matrix-quota-text">${escapeHtml(input.quotaText)}</span><span class="matrix-quota-reset">3h后重置</span></div>
      </div>
      ${input.proxy ? `<div class="matrix-card-foot"><span class="matrix-proxy-chip">${SVG_MATRIX_PROXY}<span>${escapeHtml(input.proxy)}</span></span></div>` : ""}
    </button>
  `;
}

function renderPreviewMatrixPage(): string {
  return `
    <section class="matrix-wrap is-comfortable view-grid" aria-label="账号矩阵">
      <header class="matrix-header">
        <div class="matrix-header-top">
          <div class="matrix-title-group">
            <div class="matrix-title-icon">${SVG_MATRIX_MARK}</div>
            <div class="matrix-title-text">
              <h1 class="matrix-title">账号矩阵</h1>
              <p class="matrix-subtitle">共 8 个节点 · 5 个平台（预览样例）</p>
            </div>
          </div>
          <div class="matrix-header-actions">
            <button class="matrix-refresh-btn" type="button"><span class="matrix-refresh-icon">${SVG_MATRIX_REFRESH}</span><span>刷额度</span></button>
          </div>
        </div>
        <div class="matrix-stats-bar">
          <button class="matrix-stat-pill tone-total is-selected" type="button"><span class="matrix-stat-label">总数</span><strong class="matrix-stat-val">8</strong></button>
          <button class="matrix-stat-pill tone-online" type="button"><span class="matrix-stat-dot online"></span><span class="matrix-stat-label">可用</span><strong class="matrix-stat-val">5</strong></button>
          <button class="matrix-stat-pill tone-low has-count" type="button"><span class="matrix-stat-dot low"></span><span class="matrix-stat-label">偏低</span><strong class="matrix-stat-val">1</strong></button>
          <button class="matrix-stat-pill tone-limited" type="button"><span class="matrix-stat-dot limited"></span><span class="matrix-stat-label">已限额</span><strong class="matrix-stat-val">1</strong></button>
          <button class="matrix-stat-pill tone-offline has-count" type="button"><span class="matrix-stat-dot offline"></span><span class="matrix-stat-label">需重登</span><strong class="matrix-stat-val">1</strong></button>
          <button class="matrix-stat-pill tone-unread has-count" type="button"><span class="matrix-stat-dot unread"></span><span class="matrix-stat-label">未读合计</span><strong class="matrix-stat-val">7</strong></button>
        </div>
      </header>
      <div class="matrix-toolbar">
        <div class="matrix-toolbar-row">
          <div class="matrix-search-box">
            <span class="matrix-search-icon">${SVG_MATRIX_SEARCH}</span>
            <input class="matrix-search-input" type="text" placeholder="搜索别名、平台或代理…" value="" />
          </div>
          <div class="matrix-seg-group">
            <button class="matrix-seg-btn active" type="button">全部</button>
            <button class="matrix-seg-btn" type="button">可用</button>
            <button class="matrix-seg-btn" type="button">异常<span class="matrix-seg-count warn">3</span></button>
          </div>
        </div>
        <div class="matrix-platform-row">
          <div class="matrix-platform-pills">
            <button class="matrix-plat-pill active" type="button"><span class="matrix-plat-pill-label">全部</span><span class="matrix-plat-pill-count">8</span></button>
            <button class="matrix-plat-pill" type="button"><span class="matrix-plat-pill-label">Codex</span><span class="matrix-plat-pill-count">1</span></button>
            <button class="matrix-plat-pill" type="button"><span class="matrix-plat-pill-label">Muse</span><span class="matrix-plat-pill-count">2</span></button>
            <button class="matrix-plat-pill" type="button"><span class="matrix-plat-pill-label">Grok</span><span class="matrix-plat-pill-count">1</span></button>
          </div>
        </div>
      </div>
      <div class="matrix-body-slot">
        <div class="matrix-scroll-body">
          <section class="matrix-group">
            <div class="matrix-group-head">
              <div class="matrix-group-title-wrap">
                <span class="matrix-group-logo"><strong style="font-size:12px">CX</strong></span>
                <h2 class="matrix-group-name">Codex</h2>
                <span class="matrix-group-count">1 个账号</span>
              </div>
              <div class="matrix-group-badges"><span class="matrix-group-avail has-avail"><i class="matrix-group-avail-dot"></i>1 可用</span></div>
            </div>
            <div class="matrix-card-grid">
              ${renderPreviewMatrixCard({
                alias: "Codex · 主调度",
                initials: "CX",
                avatarClass: "sd-av-codex",
                provider: "Codex",
                presence: "online",
                presenceLabel: "在线 · 余 82%",
                quotaPct: 82,
                quotaTone: "normal",
                quotaText: "余 82% · Pro",
                proxy: "美西住宅池 · US-LA-03",
                active: true,
                providerId: "codex",
              })}
            </div>
          </section>
          <section class="matrix-group">
            <div class="matrix-group-head">
              <div class="matrix-group-title-wrap">
                <span class="matrix-group-logo"><strong style="font-size:12px">MS</strong></span>
                <h2 class="matrix-group-name">Muse</h2>
                <span class="matrix-group-count">2 个账号</span>
              </div>
            </div>
            <div class="matrix-card-grid">
              ${renderPreviewMatrixCard({
                alias: "Muse · 创意规划",
                initials: "MS",
                avatarClass: "sd-av-muse",
                provider: "Muse",
                presence: "online",
                presenceLabel: "在线 · 余 68%",
                quotaPct: 68,
                quotaTone: "normal",
                quotaText: "余 68% · Max",
                proxy: "东京 IEPL · JP-05",
                unread: 3,
                providerId: "muse",
              })}
              ${renderPreviewMatrixCard({
                alias: "Muse-07 · 备用工位",
                initials: "07",
                avatarClass: "sd-av-limited",
                provider: "Muse",
                presence: "limited",
                presenceLabel: "已限额 · 42m后重置",
                quotaPct: 100,
                quotaTone: "limited",
                quotaText: "已限额",
                providerId: "muse",
              })}
            </div>
          </section>
        </div>
      </div>
    </section>
  `;
}

function renderPreviewProxyMiddle(): string {
  return `
    <div class="wx-pools-col">
      <div class="wx-pools-head-card">
        <div>
          <div class="wx-pools-title">全局代理池</div>
          <div class="wx-pools-sub">共 2 个代理池 · 自动健康检查与轮询隔离</div>
        </div>
        <button class="wx-pill-btn primary" type="button">管理代理池</button>
      </div>
      <div class="wx-pool-list">
        <div class="wx-pool-card active">
          <div class="wx-pool-card-top">
            <span class="wx-pool-name">美西住宅池</span>
            <span class="wx-brand-tag">18 节点 · 含订阅</span>
          </div>
          <div class="wx-pool-meta">
            <span>时区: America/Los_Angeles</span>
            <span>已绑 3 账号</span>
          </div>
          <div class="wx-pool-accounts">
            <span class="wx-pool-acc-chip">Codex · 主调度</span>
            <span class="wx-pool-acc-chip">Grok · 审查</span>
            <span class="wx-pool-acc-chip">Hark-03</span>
          </div>
        </div>
        <div class="wx-pool-card">
          <div class="wx-pool-card-top">
            <span class="wx-pool-name">东京 IEPL 专线</span>
            <span class="wx-brand-tag">12 节点</span>
          </div>
          <div class="wx-pool-meta"><span>时区: Asia/Tokyo</span><span>已绑 2 账号</span></div>
        </div>
      </div>
    </div>
  `;
}

function renderPreviewProxyStage(): string {
  return `
    <div class="sd-preview-proxy-stage">
      <div class="modal-card proxy-pool-modal" style="max-width:100%;height:100%;display:flex;flex-direction:column;">
        <div class="proxy-pool-modal-head">
          <div class="modal-title">路由器代理池 · 美西住宅池</div>
        </div>
        <div class="pool-tabs-row">
          <button class="pool-tab-btn active" type="button">美西住宅池 <span>(18)</span></button>
          <button class="pool-tab-btn" type="button">东京 IEPL <span>(12)</span></button>
        </div>
        <div class="proxy-pool-grid" style="flex:1;min-height:0;overflow:auto;">
          <div class="proxy-pool-col">
            <label class="modal-desc">代理池名称</label>
            <input class="modal-input" value="美西住宅池" />
            <div class="pool-source-box">
              <div class="pool-source-header">
                <div class="pool-source-tabs">
                  <button class="pool-source-tab active" type="button">订阅节点 <span>(16)</span></button>
                  <button class="pool-source-tab" type="button">手动节点 <span>(2)</span></button>
                </div>
                <div class="pool-source-actions">
                  <button class="btn mini-test-btn" type="button">测速</button>
                </div>
              </div>
              <div class="pool-sub-list">
                <label class="pool-sub-item checked"><input type="checkbox" checked /><span class="pool-proto-tag">VLESS</span><span class="pool-sub-name">US-LA-03 · 洛杉矶住宅</span><span class="pool-sub-latency fast">118ms</span></label>
                <label class="pool-sub-item checked"><input type="checkbox" checked /><span class="pool-proto-tag">VLESS</span><span class="pool-sub-name">US-SJ-07 · 圣何塞 IEPL</span><span class="pool-sub-latency fast">142ms</span></label>
                <label class="pool-sub-item"><input type="checkbox" /><span class="pool-proto-tag">TROJAN</span><span class="pool-sub-name">US-SEA-02 · 西雅图</span><span class="pool-sub-latency medium">486ms</span></label>
                <label class="pool-sub-item checked"><input type="checkbox" checked /><span class="pool-proto-tag">HY2</span><span class="pool-sub-name">US-DEN-01 · 丹佛动态</span><span class="pool-sub-latency slow">1280ms</span></label>
                <label class="pool-sub-item"><input type="checkbox" /><span class="pool-proto-tag">SS</span><span class="pool-sub-name">US-NYC-11 · 纽约</span><span class="pool-sub-latency err" title="连接超时">超时</span></label>
              </div>
            </div>
          </div>
          <div class="proxy-pool-col">
            <div class="pool-label-row">
              <span class="modal-desc">批量绑定账号（已选 3 / 8）</span>
              <div class="pool-quick-actions">
                <button class="mini-link-btn" type="button">全选</button>
                <button class="mini-link-btn" type="button">仅未配代理</button>
              </div>
            </div>
            <div class="pool-account-list">
              <label class="pool-account-item checked"><input type="checkbox" checked /><span class="pool-acc-tag">Codex</span><span class="pool-acc-name">Codex · 主调度</span><span class="pool-acc-tag">固定:US-LA-03</span></label>
              <label class="pool-account-item checked"><input type="checkbox" checked /><span class="pool-acc-tag">Grok</span><span class="pool-acc-name">Grok · 审查主管</span></label>
              <label class="pool-account-item"><input type="checkbox" /><span class="pool-acc-tag">Muse</span><span class="pool-acc-name">Muse · 创意规划</span><span class="pool-acc-tag">池:东京 IEPL</span></label>
              <label class="pool-account-item checked"><input type="checkbox" checked /><span class="pool-acc-tag">Hark</span><span class="pool-acc-name">Hark-03 · 夜间值守</span></label>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderPreviewNotebookMiddle(): string {
  return `
    <div class="wx-pools-col">
      <div class="wx-pools-head-card">
        <div>
          <div class="wx-pools-title">全局笔记本</div>
          <div class="wx-pools-sub">共 4 篇笔记 · 支持随账号加密云同步</div>
        </div>
        <button class="wx-pill-btn primary" type="button">+ 新建笔记</button>
      </div>
      <label class="ai-note-toggle-row is-on">
        <span class="ai-note-toggle-text">
          <strong>允许 AI 读写笔记本</strong>
          <small>已开启：单聊 AI 可读取目录、新建/追加或申请改写笔记</small>
        </span>
        <input type="checkbox" class="setting-checkbox" checked />
      </label>
      <div class="wx-note-list">
        <div class="wx-note-card is-pinned active">
          <div class="wx-note-card-top">
            <span class="wx-note-title"><span class="wx-note-pin">★</span>暖阳木屋 Phase1 验收清单</span>
            <span class="wx-note-time">14:10</span>
          </div>
          <div class="wx-note-preview">tokens.css 语义变量、顶栏木胶囊、侧栏鼠尾草选中、聊天信笺输入区…</div>
          <div class="wx-note-meta"><span class="wx-note-tag">#验收</span><span class="wx-note-tag">#stardew</span><span class="wx-note-src">来自 Codex 回复</span></div>
        </div>
        <div class="wx-note-card">
          <div class="wx-note-card-top">
            <span class="wx-note-title">代理池节点命名规范</span>
            <span class="wx-note-time">昨天</span>
          </div>
          <div class="wx-note-preview">地区-城市-序号 · 协议标签大写 · RTT 三色：&lt;300 绿 / 300-1000 黄 / 慢红</div>
        </div>
        <div class="wx-note-card">
          <div class="wx-note-card-top">
            <span class="wx-note-title">派单防撞指纹备注</span>
            <span class="wx-note-time">周二</span>
          </div>
          <div class="wx-note-preview">标题+正文归一化 → fp_ 前缀；同账号同指纹强拦截…</div>
          <div class="wx-note-meta"><span class="wx-note-tag">#dispatch</span></div>
        </div>
      </div>
    </div>
  `;
}

function renderPreviewNotebookStage(): string {
  return `
    <div class="modal-card group-knowledge-modal-card note-editor-card" style="height:100%;max-width:720px;margin:0 auto;">
      <div class="ext-form-head">
        <div class="modal-title">暖阳木屋 Phase1 验收清单</div>
        <div class="note-editor-head-ops">
          <button class="mini-btn primary-text" type="button">★ 已置顶</button>
          <button class="mini-btn" type="button">Markdown 预览</button>
        </div>
      </div>
      <input class="modal-input" value="暖阳木屋 Phase1 验收清单" />
      <div class="sync-inline-row">
        <input class="modal-input" value="验收, stardew, phase1" placeholder="标签" />
        <span class="group-provider-tag">来自 Codex · 主调度</span>
      </div>
      <textarea class="modal-textarea note-content-textarea" rows="12">## 必过项
- [x] tokens.css 亮色/暗色双主题变量桥接
- [x] 顶栏 lg-topbar-chip 木扣与 dispatch-topbar-count
- [ ] 矩阵 / 派单 / 代理池预览截图 (?page=)

## 色板速记
奶油纸底 \`#F6EFE2\` · 鼠尾草主按钮 \`#6B8E70\` · 陶土告警 \`#C86D51\`</textarea>
      <div class="note-linkage-row">
        <button class="mini-btn" type="button">复制正文</button>
        <button class="mini-btn" type="button">导出 .md</button>
        <button class="mini-btn primary-text" type="button">发给当前对话</button>
      </div>
      <div class="modal-footer">
        <button class="btn" type="button">取消</button>
        <button class="btn primary" type="button">保存笔记</button>
      </div>
    </div>
  `;
}

interface PreviewMcpFtsState {
  mcpEnabled: boolean;
  mcpRunning: boolean;
  mcpPort: number;
  mcpRequireConfirm: boolean;
  mcpShowToken: boolean;
  ftsEnabled: boolean;
  ftsExists: boolean;
  ftsIndexedDocs: number;
  ftsSizeBytes: number;
}

function renderPreviewSettingsOverlay(
  tab: PreviewSettingsTab,
  mcpFts: PreviewMcpFtsState
): string {
  const tabs: { id: PreviewSettingsTab; label: string }[] = [
    { id: "general", label: "常规" },
    { id: "appearance", label: "外观" },
    { id: "automation", label: "自动化" },
    { id: "integrations", label: "扩展与通道" },
    { id: "network", label: "网络与代理" },
  ];
  const now = Date.now();
  const integrationsHtml = `
    ${renderSettingsLocalMcpCard({
      enabled: mcpFts.mcpEnabled,
      port: mcpFts.mcpPort,
      requireWriteConfirmation: mcpFts.mcpRequireConfirm,
      showToken: mcpFts.mcpShowToken,
      saving: false,
      status: {
        supported: true,
        enabled: mcpFts.mcpEnabled,
        running: mcpFts.mcpRunning,
        port: mcpFts.mcpPort,
        token: "rbw_mcp_8f42e1c9d0a74b6ea219f03c7e5b41d8",
        endpoint: `http://127.0.0.1:${mcpFts.mcpPort}/mcp`,
        requireWriteConfirmation: mcpFts.mcpRequireConfirm,
        pendingConfirmations: 0,
      },
      auditLog: [
        {
          id: "log-1",
          timestampMs: now - 120_000,
          toolName: "account_health",
          isWrite: false,
          outcome: "allowed",
          summary: "健康检查 6 个账号（5 健康 / 1 低额告警）",
        },
        {
          id: "log-2",
          timestampMs: now - 310_000,
          toolName: "get_quota",
          isWrite: false,
          outcome: "allowed",
          summary: "查询 6 个账号额度",
        },
        {
          id: "log-3",
          timestampMs: now - 540_000,
          toolName: "send_message",
          isWrite: true,
          outcome: "allowed",
          summary: "向 Muse · 创意规划 发送消息（用户已确认）",
        },
      ],
    })}
    ${renderSettingsSearchFtsCard({
      status: {
        ftsEnabled: mcpFts.ftsEnabled,
        indexExists: mcpFts.ftsExists,
        indexedDocs: mcpFts.ftsExists ? mcpFts.ftsIndexedDocs : 0,
        directDocs: mcpFts.ftsExists ? 892 : 0,
        groupDocs: mcpFts.ftsExists ? 348 : 0,
        noteDocs: mcpFts.ftsExists ? 44 : 0,
        indexSizeBytes: mcpFts.ftsExists ? mcpFts.ftsSizeBytes : 0,
        lastBuiltAtMs: mcpFts.ftsExists ? now - 240_000 : null,
        dirty: false,
      },
      ftsEnabledFallback: mcpFts.ftsEnabled,
      busy: false,
    })}
  `;

  const bodyByTab: Record<PreviewSettingsTab, string> = {
    general: `
      <label class="setting-row"><span class="setting-label">关闭主窗口时最小化到系统托盘</span><input class="setting-checkbox" type="checkbox" checked /></label>
      <label class="setting-row"><span class="setting-label">防止电脑休眠（运行期间保持系统唤醒）</span><input class="setting-checkbox" type="checkbox" /></label>
      <div class="setting-field">
        <label class="modal-desc">全局呼出 / 隐藏快捷键</label>
        <input class="modal-input" value="CommandOrControl+Shift+M" />
        <div class="modal-hint">在任意应用中按下快捷键即可显示或隐藏主窗口。</div>
      </div>
    `,
    appearance: `
      <div class="cu-settings-box">
        <div class="setting-field-head"><span class="modal-desc">主题模式</span></div>
        <div class="glass-seg-pill" role="group">
          <button class="glass-seg-btn active" type="button">暖阳木屋</button>
          <button class="glass-seg-btn" type="button">深夜灯火</button>
          <button class="glass-seg-btn" type="button">跟随系统</button>
        </div>
      </div>
      <label class="setting-row"><span class="setting-label">降低动效（省电 · 30 FPS 静音办公室）</span><input class="setting-checkbox" type="checkbox" /></label>
    `,
    automation: `
      <label class="setting-row"><span class="setting-label">自动审批权限请求（前台与后台保活账号）</span><input class="setting-checkbox" type="checkbox" checked /></label>
      <label class="setting-row"><span class="setting-label">允许 AI 读写全局笔记本（单聊）</span><input class="setting-checkbox" type="checkbox" checked /></label>
      <label class="setting-row"><span class="setting-label">同代理仅保活当前账号（防多号同 IP 限流）</span><input class="setting-checkbox" type="checkbox" checked /></label>
    `,
    integrations: integrationsHtml,
    network: `
      <button class="btn mini-test-btn" type="button">管理代理池 (2)</button>
      <label class="setting-row"><span class="setting-label">同 IP 多号风险告警</span><input class="setting-checkbox" type="checkbox" checked /></label>
      <label class="setting-row"><span class="setting-label">同步 / 导出时包含账号代理与代理池配置</span><input class="setting-checkbox" type="checkbox" /></label>
      <div class="relay-proxy-card">
        <div class="relay-proxy-head">
          <label class="relay-proxy-title-row"><input type="checkbox" checked /><span>全局前置线路代理（二级中转）</span></label>
        </div>
        <div class="relay-proxy-status">前置线路已保存 · 当前节点 RTT 142ms</div>
      </div>
    `,
  };
  const activeLabel = tabs.find((t) => t.id === tab)?.label ?? "常规";

  return `
    <div class="inline-modal sd-preview-settings-layer" role="dialog" aria-modal="true">
      <div class="modal-card settings-modal-card is-two-col">
        <div class="settings-shell">
          <aside class="settings-nav-col" role="tablist">
            <div class="settings-nav-title">设置</div>
            ${tabs
              .map(
                (tb) => `
              <button class="settings-nav-item${tab === tb.id ? " active" : ""}" type="button" data-preview-settings-tab="${tb.id}" role="tab" aria-selected="${tab === tb.id ? "true" : "false"}">
                <span class="settings-nav-dot" aria-hidden="true"></span>
                <span>${escapeHtml(tb.label)}</span>
              </button>
            `
              )
              .join("")}
          </aside>
          <div class="settings-content-col">
            <div class="settings-content-head"><span>${escapeHtml(activeLabel)}</span></div>
            <div class="settings-tab-body" role="tabpanel">${bodyByTab[tab]}</div>
            <div class="settings-content-footer">
              <span class="modal-hint">外观与主题即时生效；其余选项点「保存」应用</span>
              <div style="display:flex;gap:8px;">
                <button class="btn" type="button">关闭</button>
                <button class="btn primary" type="button">保存</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderPreviewCrossSearchOverlay(
  mcpFts: PreviewMcpFtsState,
  query: string,
  scope: "all" | "direct" | "group" | "note"
): string {
  const now = Date.now();
  const allHits = [
    {
      docId: "direct:muse:u1::m88",
      kind: "direct" as const,
      providerId: "muse",
      providerName: "Muse",
      accountUuid: "u1",
      accountAlias: "Muse · 创意规划",
      topicId: null,
      topicTitle: null,
      msgId: "m88",
      senderName: "Muse · 创意规划",
      role: "assistant",
      snippet: "已完成 6 个主力账号的配额核查，本地 MCP get_quota 汇总显示 Muse-07 已触顶冷却，其余 5 个账号配额健康。",
      tags: [],
      createdAtMs: now - 480_000,
      score: 4.8,
    },
    {
      docId: "group:g1:m204",
      kind: "group" as const,
      providerId: "group",
      providerName: "群聊",
      accountUuid: "g1",
      accountAlias: "多 AI 架构评审群",
      topicId: null,
      topicTitle: null,
      msgId: "m204",
      senderName: "Codex · 主调度",
      role: "assistant",
      snippet: "本地 MCP 服务端绑定 127.0.0.1 并启用 Bearer Token 鉴权，send_message 与 broadcast 写操作必须经由桌面端弹窗确认。",
      tags: [],
      createdAtMs: now - 1_900_000,
      score: 4.2,
    },
    {
      docId: "direct:hark:u3:t_old:m12",
      kind: "direct" as const,
      providerId: "hark",
      providerName: "Hark",
      accountUuid: "u3",
      accountAlias: "Hark-03 · 夜间值守",
      topicId: "t_old",
      topicTitle: "上周历史归档",
      msgId: "m12",
      senderName: "我",
      role: "user",
      snippet: "（SQLite 历史冷归档）对比各平台夜间高峰期的配额恢复周期，记录到全局笔记本供 MCP 巡检调用。",
      tags: [],
      createdAtMs: now - 86_400_000 * 3,
      score: 3.7,
    },
    {
      docId: "note:n1",
      kind: "note" as const,
      providerId: "note",
      providerName: "笔记本",
      accountUuid: "n1",
      accountAlias: "Rainbow 本地 MCP 与跨账号检索规范",
      topicId: null,
      topicTitle: null,
      msgId: "n1",
      senderName: "来自 Codex 回复",
      role: "note",
      snippet: "支持 list_accounts / get_quota / account_health / open_account / send_message / broadcast，FTS5 索引文件独立存储且可一键清除与关闭。",
      tags: ["MCP", "FTS5", "配额"],
      createdAtMs: now - 3_600_000,
      score: 3.5,
    },
  ];
  const filteredHits = scope === "all" ? allHits : allHits.filter((h) => h.kind === scope);
  return renderCrossAccountSearchModalHtml({
    query,
    scope,
    providerId: "",
    accountUuid: "",
    loading: false,
    ftsBusy: false,
    error: null,
    response: {
      query,
      engine: mcpFts.ftsEnabled ? "fts5" : "scan",
      ftsEnabled: mcpFts.ftsEnabled,
      totalHits: filteredHits.length,
      elapsedMs: mcpFts.ftsEnabled ? 3 : 19,
      counts: { all: 4, direct: 2, group: 1, note: 1 },
      hits: filteredHits,
      indexStatus: {
        ftsEnabled: mcpFts.ftsEnabled,
        indexExists: mcpFts.ftsExists,
        indexedDocs: mcpFts.ftsExists ? mcpFts.ftsIndexedDocs : 0,
        directDocs: mcpFts.ftsExists ? 892 : 0,
        groupDocs: mcpFts.ftsExists ? 348 : 0,
        noteDocs: mcpFts.ftsExists ? 44 : 0,
        indexSizeBytes: mcpFts.ftsExists ? mcpFts.ftsSizeBytes : 0,
        lastBuiltAtMs: mcpFts.ftsExists ? now - 240_000 : null,
        dirty: false,
      },
    },
    indexStatus: null,
    ftsEnabledFallback: mcpFts.ftsEnabled,
    providers: [
      { id: "muse", label: "Muse" },
      { id: "hark", label: "Hark" },
      { id: "cue", label: "Cue" },
      { id: "group", label: "群聊" },
      { id: "note", label: "笔记本" },
    ],
    accounts: [
      { providerId: "muse", uuid: "u1", label: "Muse · 创意规划" },
      { providerId: "hark", uuid: "u3", label: "Hark-03 · 夜间值守" },
    ],
  });
}

function renderPreviewMcpConfirmOverlay(): string {
  const now = Date.now();
  return renderMcpWriteConfirmationOverlay(
    [
      {
        confirmationId: "mcp_cfm_preview_001",
        toolName: "broadcast",
        riskLevel: "high_write",
        title: "一键群发至 4 个账号",
        summary: "外部 MCP 客户端请求通过 broadcast 向 4 个在线协议账号群发消息",
        targets: [
          "Codex · 主调度",
          "Muse · 创意规划",
          "Grok · 审查主管",
          "Hark-03 · 夜间值守",
        ],
        contentPreview:
          "请各位同步今天下午的发布检查进度：1) 本地 MCP Token 鉴权回归结果；2) FTS5 跨账号搜索中文短语命中率；3) 各主力账号剩余配额快照。",
        createdAtMs: now - 4000,
        expiresAtMs: now + 116_000,
      },
      {
        confirmationId: "mcp_cfm_preview_002",
        toolName: "open_account",
        riskLevel: "write",
        title: "打开账号「Muse · 创意规划」",
        summary: "外部 MCP 请求切换并打开 Muse 账号",
        targets: ["Muse · 创意规划"],
        contentPreview: null,
        createdAtMs: now - 1000,
        expiresAtMs: now + 119_000,
      },
    ],
    null,
    now
  );
}

export function mountPreviewUi(root?: HTMLElement | null, options: PreviewUiOptions = {}): void {
  const host = root ?? document.getElementById("app") ?? document.body;
  const params = new URLSearchParams(window.location.search);
  const urlTheme = params.get("theme");
  let currentTheme: PreviewTheme =
    options.theme ?? (urlTheme === "dark" ? "dark" : "light");

  const accounts = buildMockAccounts();
  const urlAcc = params.get("account");
  const urlPage = parsePreviewPage(params.get("page"));
  let currentPage: PreviewPage = options.initialPage ?? urlPage ?? "chat";
  const urlTab = params.get("tab") as PreviewSettingsTab | null;
  let settingsTab: PreviewSettingsTab =
    urlTab && ["general", "appearance", "automation", "integrations", "network"].includes(urlTab)
      ? urlTab
      : "general";
  const mcpFtsState: PreviewMcpFtsState = {
    mcpEnabled: params.get("mcp") === "on",
    mcpRunning: params.get("mcp") === "on",
    mcpPort: 19732,
    mcpRequireConfirm: true,
    mcpShowToken: false,
    ftsEnabled: params.get("fts") !== "off",
    ftsExists: params.get("fts") !== "cleared",
    ftsIndexedDocs: 1284,
    ftsSizeBytes: 428_646,
  };
  let csQuery = params.get("q") || "配额 MCP";
  let csScope: "all" | "direct" | "group" | "note" = "all";
  let activeAccountId =
    options.initialAccountId ??
    (urlAcc && accounts.some((a) => a.id === urlAcc) ? urlAcc : accounts[0].id);

  let currentFilter: PreviewFilter = "all";
  let searchQuery = "";
  let broadcastOn = false;
  let diyMode = false;
  let toastTimer: number | null = null;

  const applyTheme = (theme: PreviewTheme): void => {
    currentTheme = theme;
    document.documentElement.dataset.theme = theme;
  };

  const showToast = (msg: string, warn = false): void => {
    const toast = host.querySelector<HTMLElement>("#sd-preview-toast");
    if (!toast) return;
    toast.textContent = msg;
    toast.classList.toggle("is-warn", warn);
    toast.classList.add("is-visible");
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
    }
    toastTimer = window.setTimeout(() => {
      toast.classList.remove("is-visible");
      toastTimer = null;
    }, 2200);
  };

  const renderPresenceDot = (acc: MockAccount): string => {
    if (acc.presence === "limited") {
      return `<span class="wx-presence-dot limited" title="${escapeHtml(acc.presenceLabel)}">限</span>`;
    }
    if (acc.presence === "offline") {
      return `<span class="wx-presence-dot offline" title="${escapeHtml(acc.presenceLabel)}"></span>`;
    }
    if (acc.presence === "low") {
      return `<span class="wx-presence-dot low" title="${escapeHtml(acc.presenceLabel)}"></span>`;
    }
    return `<span class="wx-presence-dot online" title="${escapeHtml(acc.presenceLabel)}"></span>`;
  };

  const renderAccountCard = (acc: MockAccount): string => {
    const isActive = acc.id === activeAccountId;
    const isLimited = acc.presence === "limited";
    const avatarInner = acc.isGroup
      ? `<div class="wx-group-grid">
           <span class="wx-gg-cell sd-av-codex">C</span>
           <span class="wx-gg-cell sd-av-muse">M</span>
           <span class="wx-gg-cell sd-av-grok">G</span>
           <span class="wx-gg-cell sd-av-ag">A</span>
         </div>`
      : `<span>${escapeHtml(acc.initials)}</span>`;

    const quotaHtml =
      acc.quotaTone !== "none"
        ? `<div class="wx-quota-strip ${acc.quotaTone}">
             <span class="wx-quota-bar ${acc.quotaTone}"><i style="width:${acc.quotaPct}%"></i></span>
             <span class="wx-quota-text wx-quota-text-wide">${escapeHtml(acc.quotaText)}</span>
             ${acc.resetText ? `<span class="wx-quota-reset">${escapeHtml(acc.resetText)}</span>` : ""}
           </div>`
        : "";

    return `
      <div class="wx-chat-row ${isActive ? "active" : ""} ${acc.pinned ? "pinned" : ""} ${isLimited ? "is-limited" : ""}" data-preview-acc="${escapeHtml(acc.id)}" role="button" tabindex="0" aria-selected="${isActive ? "true" : "false"}">
        <div class="wx-chat-avatar ${acc.isGroup ? "wx-group-avatar-wrap" : acc.avatarTone}">
          ${avatarInner}
          ${renderPresenceDot(acc)}
          ${acc.unread > 0 ? `<span class="wx-unread-badge">${acc.unread}</span>` : ""}
        </div>
        <div class="wx-chat-body">
          <div class="wx-chat-top">
            <span class="wx-chat-name">${escapeHtml(acc.alias)}</span>
            ${acc.supervisor ? `<span class="sd-vip-plaque">主管</span>` : `<span class="wx-brand-tag ${acc.providerBadgeClass}">${escapeHtml(acc.providerShort)}</span>`}
            <span class="wx-chat-time">${escapeHtml(acc.timeText)}</span>
          </div>
          <div class="wx-chat-sub">
            <span class="wx-chat-preview ${isLimited ? "limited" : acc.presence === "offline" ? "warn" : ""}">${escapeHtml(acc.preview)}</span>
          </div>
          ${quotaHtml}
        </div>
      </div>
    `;
  };

  const render = (): void => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = accounts.filter((acc) => {
      if (currentFilter === "online" && acc.presence !== "online") return false;
      if (currentFilter === "alert" && acc.presence !== "low" && acc.presence !== "limited" && acc.presence !== "offline") {
        return false;
      }
      if (!q) return true;
      return (
        acc.alias.toLowerCase().includes(q) ||
        acc.providerShort.toLowerCase().includes(q) ||
        acc.preview.toLowerCase().includes(q)
      );
    });

    const activeAcc = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];
    const totalUnread = accounts.reduce((sum, a) => sum + a.unread, 0);
    const onlineCount = accounts.filter((a) => a.presence === "online").length;
    const alertCount = accounts.filter((a) => a.presence === "low" || a.presence === "limited" || a.presence === "offline").length;

    const messagesHtml = activeAcc.messages
      .map((msg) => {
        if (msg.role === "user") {
          return `
            <div class="group-msg user" data-msg-id="${escapeHtml(msg.id)}">
              <div class="group-msg-user-col">
                <div class="group-bubble user">
                  <div class="group-msg-text md-rendered">${msg.html}</div>
                </div>
                <div class="chat-msg-actions">
                  <span class="sd-msg-time">${escapeHtml(msg.time)}</span>
                  <button class="mini-link-btn" data-toast="已复制消息内容" type="button">复制</button>
                  <button class="mini-link-btn" data-toast="已保存到暖木笔记本" type="button">存笔记</button>
                </div>
              </div>
              <div class="sd-msg-avatar is-user">我</div>
            </div>
          `;
        }
        return `
          <div class="group-msg assistant" data-msg-id="${escapeHtml(msg.id)}">
            <div class="sd-msg-avatar ${activeAcc.avatarTone}">${escapeHtml(activeAcc.initials)}</div>
            <div class="group-msg-main">
              <div class="group-msg-meta">
                <span class="group-msg-name">${escapeHtml(msg.senderName ?? activeAcc.alias)}</span>
                ${msg.senderBadge ? `<span class="sd-vip-plaque">${escapeHtml(msg.senderBadge)}</span>` : ""}
                <span class="sd-msg-time">${escapeHtml(msg.time)}</span>
              </div>
              <div class="group-bubble assistant">
                <div class="group-msg-text md-rendered">${msg.html}</div>
              </div>
              <div class="chat-msg-actions">
                <button class="mini-link-btn" data-toast="已复制 AI 回复" type="button">复制</button>
                <button class="mini-link-btn" data-toast="已归档至手账笔记" type="button">存笔记</button>
                <button class="mini-link-btn" data-toast="已送上暖心咖啡赞 ☕" type="button">☕ 点赞</button>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    const pageShellClass = `is-page-${currentPage}`;
  const topChip = (page: PreviewPage | null, label: string, extra = ""): string => {
    const active = page ? currentPage === page : false;
      return `<button class="lg-topbar-chip ${active ? "active" : ""}" data-preview-page="${page ?? "chat"}" type="button">${label}${extra}</button>`;
  };

  const middleListHtml =
      currentPage === "proxy"
        ? `<div class="wx-list-scroll account-list">${renderPreviewProxyMiddle()}</div>`
        : currentPage === "notebook"
          ? `<div class="wx-list-scroll account-list">${renderPreviewNotebookMiddle()}</div>`
          : currentPage === "chat" || currentPage === "cross-search" || currentPage === "mcp-confirm"
            ? `
            <div class="sd-sidebar-filters" role="tablist" aria-label="账号筛选">
              <button class="sd-filter-chip ${currentFilter === "all" ? "active" : ""}" data-preview-filter="all" type="button">全部 <span class="sd-filter-count">${accounts.length}</span></button>
              <button class="sd-filter-chip ${currentFilter === "online" ? "active" : ""}" data-preview-filter="online" type="button">在线 <span class="sd-filter-count">${onlineCount}</span></button>
              <button class="sd-filter-chip ${currentFilter === "alert" ? "active" : ""}" data-preview-filter="alert" type="button">告警 <span class="sd-filter-count">${alertCount}</span></button>
            </div>
            <div class="wx-list-scroll account-list">
              <div class="wx-chat-list">
                ${filtered.map(renderAccountCard).join("")}
              </div>
            </div>
            <div class="sd-office-status-bar" data-toast="像素办公室运行中：4 在线 · 2 忙碌 · 30 FPS 静音" role="button" tabindex="0">
              <div class="sd-office-status-left">
                <span class="sd-pixel-dot" aria-hidden="true"></span>
                <span class="sd-office-status-text">办公室 · 4 在线 / 2 忙碌</span>
              </div>
              <span class="sd-office-status-meta">☕ 咖啡角</span>
            </div>`
            : "";

  const searchPlaceholder =
      currentPage === "proxy"
        ? "搜索代理池或节点…"
        : currentPage === "notebook"
          ? "搜索笔记标题、正文或标签…"
          : "搜索账号、主管或会话…";

  const mainPaneHtml =
      currentPage === "dispatch"
        ? renderPreviewDispatchPage()
        : currentPage === "matrix"
          ? renderPreviewMatrixPage()
          : currentPage === "settings"
            ? `<main class="wx-stage sd-preview-stage-fill" aria-hidden="true"></main>`
          : currentPage === "proxy"
            ? `<main class="wx-stage sd-preview-stage-fill">${renderPreviewProxyStage()}</main>`
            : currentPage === "notebook"
              ? `<main class="wx-stage sd-preview-stage-fill">${renderPreviewNotebookStage()}</main>`
              : `<main class="wx-stage" aria-label="聊天窗口样例">
            <div class="group-chat-stage cue-direct-stage sd-preview-chat">
              <header class="group-chat-header cue-direct-header">
                <div class="cue-direct-identity">
                  <div class="sd-chat-hdr-avatar ${activeAcc.avatarTone}">
                    <span>${escapeHtml(activeAcc.initials)}</span>
                    ${renderPresenceDot(activeAcc)}
                  </div>
                  <span class="cue-direct-name">${escapeHtml(activeAcc.alias)}</span>
                  ${activeAcc.supervisor ? `<span class="sd-vip-plaque">主管</span>` : `<span class="wx-brand-tag ${activeAcc.providerBadgeClass}">${escapeHtml(activeAcc.providerShort)}</span>`}
                  ${
                    activeAcc.quotaTone !== "none"
                      ? `<span class="sd-hdr-quota-pill ${activeAcc.quotaTone === "low" || activeAcc.quotaTone === "limited" ? "is-warn" : ""}">
                           <span class="sd-hdr-quota-dot" aria-hidden="true"></span>
                           <span>${escapeHtml(activeAcc.quotaText)}${activeAcc.resetText ? ` · ${escapeHtml(activeAcc.resetText)}` : ""}</span>
                         </span>`
                      : ""
                  }
                </div>
                <div class="group-header-actions cue-direct-actions">
                  <button class="sd-chat-hdr-btn" data-toast="已开启全新对话话题" type="button">新对话</button>
                  <button class="sd-chat-hdr-btn" data-toast="已导出 Markdown 对话记录" type="button">导出</button>
                  <button class="sd-chat-hdr-btn" data-toast="工位状态：直连协议 · RTT 118ms" type="button">详情</button>
                </div>
              </header>
              ${
                activeAcc.alertBanner
                  ? `<div class="sd-quota-alert-bar" role="status">
                       <span><strong>额度提示：</strong>${escapeHtml(activeAcc.alertBanner)}</span>
                       <button class="sd-quota-alert-cta" data-select-quick="codex" type="button">智能切号</button>
                     </div>`
                  : ""
              }
              <div class="group-messages">
                <div class="chat-time-divider"><span>今天 14:28 · 暖阳木屋预览样例</span></div>
                ${messagesHtml}
              </div>
              <div class="group-composer cue-direct-composer">
                <div class="sd-stationery-card">
                  <textarea id="sd-preview-composer" class="sd-stationery-input" rows="2" placeholder="给 ${escapeHtml(activeAcc.alias)} 写一封桌面信笺…（Enter 发送，Shift+Enter 换行）"></textarea>
                  <div class="sd-stationery-toolbar">
                    <div class="sd-stationery-tools">
                      <button class="sd-tool-wood-btn" data-toast="支持拖拽图片 / PDF / 代码文件（≤50MB）" type="button">+ 附件</button>
                      <button class="sd-tool-wood-btn" data-toast="已打开 Prompt 模板抽屉" type="button">模板</button>
                      <button class="sd-broadcast-toggle ${broadcastOn ? "is-on" : ""}" data-action="toggle-broadcast" type="button" aria-pressed="${broadcastOn ? "true" : "false"}">
                        <span class="sd-switch-track" aria-hidden="true"></span>
                        <span>群发开关</span>
                      </button>
                    </div>
                    <div class="sd-stationery-right">
                      <span class="sd-send-hint">${broadcastOn ? "群发至 4 位在线主管" : "Enter 发送"}</span>
                      <button id="sd-preview-send-btn" class="sd-send-wood-btn" type="button">
                        <span>发送</span>
                        ${ICON_SEND}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </main>`;

  const settingsOverlayHtml =
    currentPage === "settings"
      ? renderPreviewSettingsOverlay(settingsTab, mcpFtsState)
      : currentPage === "cross-search"
        ? renderPreviewCrossSearchOverlay(mcpFtsState, csQuery, csScope)
        : currentPage === "mcp-confirm"
          ? renderPreviewMcpConfirmOverlay()
          : "";

  const showMiddleCol =
    currentPage === "chat" ||
    currentPage === "cross-search" ||
    currentPage === "mcp-confirm" ||
    currentPage === "proxy" ||
    currentPage === "notebook";

    host.innerHTML = `
      <div class="desktop-shell wx-desktop sd-preview-shell ${pageShellClass}">
        <header class="glass-topbar">
          <div class="glass-topbar-left">
            <div class="sd-brand-wrap">
              ${APP_LOGO_SVG}
              <span class="glass-topbar-title">Rainbow</span>
            </div>
            <div class="lg-topbar-nav-chips">
              <button class="lg-topbar-chip ${currentPage === "chat" ? "active sd-sage-btn" : ""}" data-preview-page="chat" type="button">
                <span class="sd-px-icon">${ICON_CABIN}</span>
                <span>办公室</span>
              </button>
              ${topChip("dispatch", `派单<span class="dispatch-topbar-count">3</span>`)}
              ${topChip("matrix", "矩阵")}
              <button class="lg-topbar-chip" data-toast="通讯录分组视图（预览未接入）" type="button">通讯录</button>
              ${topChip("proxy", "代理池")}
              ${topChip("notebook", "笔记本")}
            </div>
          </div>
          <div class="glass-topbar-right">
            <button class="lg-topbar-chip ${currentPage === "cross-search" ? "active sd-sage-btn" : "sd-wood-btn"}" data-preview-page="cross-search" type="button">
              <span class="sd-px-icon">${ICON_SEARCH}</span>
              <span>跨号搜索</span>
            </button>
            <button class="lg-topbar-chip sd-terracotta-btn" data-action="quick-broadcast" type="button">
              <span class="sd-px-icon">${ICON_BROADCAST}</span>
              <span>一键群发</span>
            </button>
            <button class="lg-topbar-chip ${diyMode ? "sd-sage-btn" : "sd-wood-btn"}" data-action="toggle-diy" type="button">
              <span class="sd-px-icon">${ICON_HAMMER}</span>
              <span>${diyMode ? "装修中 · 60FPS" : "装修模式"}</span>
            </button>
            <div class="glass-seg-pill" role="group" aria-label="主题切换">
              <button class="glass-seg-btn ${currentTheme === "light" ? "active" : ""}" data-preview-theme="light" title="暖阳木屋（亮色默认）" type="button">${ICON_SUN}<span>暖阳</span></button>
              <button class="glass-seg-btn ${currentTheme === "dark" ? "active" : ""}" data-preview-theme="dark" title="深夜灯火（暗色主题）" type="button">${ICON_MOON}<span>深夜</span></button>
            </div>
            <button class="glass-account-pill is-logged-in" data-toast="指挥官 · 暖阳木屋主题预览中" type="button">
              <span class="glass-account-avatar">指</span>
              <span class="glass-account-name">指挥官</span>
              <span class="account-pro-badge">PRO</span>
            </button>
          </div>
        </header>

        <div class="wx-workspace-body">
          <aside class="wx-rail wx-left-rail lg-dock-rail" aria-label="平台侧栏">
            <nav class="wx-rail-nav">
              <button class="wx-rail-btn active" data-toast="全部会话 (${accounts.length})" title="全部会话" type="button">
                <span class="wx-rail-icon">
                  ${ICON_CHAT}
                  ${totalUnread > 0 ? `<span class="wx-badge-dot">${totalUnread}</span>` : ""}
                </span>
              </button>
              <button class="wx-rail-btn" data-select-quick="group" title="多 AI 协同群聊" type="button">
                <span class="wx-rail-icon">
                  ${ICON_GROUP}
                  <span class="lg-dock-dot unread" aria-hidden="true"></span>
                </span>
              </button>
              <button class="wx-rail-btn" data-select-quick="codex" title="Codex 主管" type="button">
                <span class="wx-rail-icon">
                  <span class="lg-dock-app-tile ai-prov"><strong style="font-size:11px;color:var(--text-primary)">CX</strong></span>
                </span>
              </button>
              <button class="wx-rail-btn" data-select-quick="muse" title="Muse 平台 (3 条未读)" type="button">
                <span class="wx-rail-icon">
                  <span class="lg-dock-app-tile ai-prov"><strong style="font-size:11px;color:var(--text-primary)">MS</strong></span>
                  <span class="lg-dock-dot unread" aria-hidden="true"></span>
                </span>
              </button>
              <button class="wx-rail-btn" data-select-quick="grok" title="Grok 审查 (低额提醒)" type="button">
                <span class="wx-rail-icon">
                  <span class="lg-dock-app-tile ai-prov"><strong style="font-size:11px;color:var(--text-primary)">GK</strong></span>
                  <span class="lg-dock-dot alert" aria-hidden="true"></span>
                </span>
              </button>
              <button class="wx-rail-btn" data-select-quick="ag" title="Anti-Gravity 编排" type="button">
                <span class="wx-rail-icon">
                  <span class="lg-dock-app-tile ai-prov"><strong style="font-size:11px;color:var(--text-primary)">AG</strong></span>
                </span>
              </button>
            </nav>
            <div class="wx-rail-footer">
              <button class="wx-rail-util-btn" data-toast="内置大脑在线 · 协议直连" title="内置大脑" type="button">
                <span class="wx-rail-icon">
                  ${ICON_BRAIN}
                  <span class="brain-rail-dot" aria-hidden="true"></span>
                </span>
              </button>
              <button class="wx-rail-util-btn" data-toast="自定义平台分类排序" title="自定义分类" type="button">
                ${ICON_SLIDERS}
              </button>
              <button class="wx-rail-util-btn ${currentPage === "settings" ? "active" : ""}" data-preview-page="settings" title="设置与外观" type="button">
                ${ICON_SETTINGS}
              </button>
            </div>
          </aside>

          ${
            showMiddleCol
              ? `
          <section class="middle-column wx-middle-col" aria-label="列表栏">
            <div class="wx-search-bar">
              <div class="wx-search-box">
                <span class="wx-search-icon">${ICON_SEARCH}</span>
                <input id="sd-preview-search" class="wx-search-input" type="text" placeholder="${escapeHtml(searchPlaceholder)}" value="${escapeHtml(searchQuery)}" autocomplete="off" />
                ${searchQuery ? `<button id="sd-search-clear" class="wx-search-clear" type="button" title="清除搜索">×</button>` : ""}
              </div>
              ${currentPage === "chat" ? `<button class="wx-plus-btn wx-sort-toggle-btn active" data-toast="当前排序：置顶主管 + 最新活动" title="排序方式" type="button">${ICON_SORT}</button>` : ""}
              <button class="wx-plus-btn" data-toast="快速新建（预览）" title="新建" type="button">${ICON_PLUS}</button>
            </div>
            ${middleListHtml}
          </section>`
              : ""
          }

          ${mainPaneHtml}
        </div>

        ${settingsOverlayHtml}
        <div id="sd-preview-toast" class="sd-toast" role="status" aria-live="polite"></div>
      </div>
    `;

    bindEvents();
  };

  const handleSend = (): void => {
    const textarea = host.querySelector<HTMLTextAreaElement>("#sd-preview-composer");
    if (!textarea) return;
    const text = textarea.value.trim();
    if (!text) {
      showToast("请输入消息内容后再发送", true);
      textarea.focus();
      return;
    }
    const target = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    target.messages.push({
      id: `user-${Date.now()}`,
      role: "user",
      time: `${hh}:${mm}`,
      html: `<p>${escapeHtml(text)}</p>`,
    });
    target.preview = `我: ${text}`;
    target.timeText = `${hh}:${mm}`;
    render();
    showToast(broadcastOn ? "已按群发模式同步至 4 位在线主管" : `已发送给 ${target.alias}`);
    const msgsEl = host.querySelector<HTMLElement>(".group-messages");
    if (msgsEl) msgsEl.scrollTop = msgsEl.scrollHeight;
  };

  const bindEvents = (): void => {
    host.querySelectorAll<HTMLElement>("[data-preview-theme]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.dataset.previewTheme === "dark" ? "dark" : "light";
        if (next === currentTheme) return;
        applyTheme(next);
        render();
        showToast(next === "dark" ? "已切换暗色主题「深夜灯火」" : "已切换亮色主题「暖阳木屋」");
      });
    });

    host.querySelectorAll<HTMLElement>("[data-preview-acc]").forEach((card) => {
      const activate = () => {
        const id = card.dataset.previewAcc;
        if (!id) return;
        const found = accounts.find((a) => a.id === id);
        if (found) found.unread = 0;
        activeAccountId = id;
        render();
      };
      card.addEventListener("click", activate);
      card.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          activate();
        }
      });
    });

    host.querySelectorAll<HTMLElement>("[data-select-quick]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.selectQuick;
        if (!id) return;
        activeAccountId = id;
        const found = accounts.find((a) => a.id === id);
        if (found) found.unread = 0;
        render();
        if (found) showToast(`已切换至 ${found.alias}`);
      });
    });

    host.querySelectorAll<HTMLElement>("[data-preview-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const f = btn.dataset.previewFilter as PreviewFilter | undefined;
        if (!f) return;
        currentFilter = f;
        render();
      });
    });

    const searchInput = host.querySelector<HTMLInputElement>("#sd-preview-search");
    if (searchInput) {
      searchInput.addEventListener("input", () => {
        const caret = searchInput.selectionStart ?? searchInput.value.length;
        searchQuery = searchInput.value;
        render();
        const nextInput = host.querySelector<HTMLInputElement>("#sd-preview-search");
        if (nextInput) {
          nextInput.focus();
          nextInput.setSelectionRange(caret, caret);
        }
      });
    }

    host.querySelector<HTMLElement>("#sd-search-clear")?.addEventListener("click", () => {
      searchQuery = "";
      render();
    });

    host.querySelector<HTMLElement>('[data-action="toggle-broadcast"]')?.addEventListener("click", () => {
      broadcastOn = !broadcastOn;
      render();
      showToast(broadcastOn ? "已开启一键群发模式" : "已关闭一键群发模式");
    });

    host.querySelector<HTMLElement>('[data-action="quick-broadcast"]')?.addEventListener("click", () => {
      broadcastOn = !broadcastOn;
      render();
      showToast(broadcastOn ? "顶栏一键群发已就绪（4 位在线主管）" : "已切回单账号对话");
    });

    host.querySelector<HTMLElement>('[data-action="toggle-diy"]')?.addEventListener("click", () => {
      diyMode = !diyMode;
      render();
      showToast(diyMode ? "已进入办公室 DIY 装修模式（60 FPS）" : "已保存布局并恢复 30 FPS 静音模式");
    });

    host.querySelectorAll<HTMLElement>("[data-copy-sample]").forEach((btn) => {
      btn.addEventListener("click", () => {
        showToast("已复制 src/tokens.css 色板代码");
      });
    });

    host.querySelectorAll<HTMLElement>("[data-preview-page]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const pg = btn.dataset.previewPage as PreviewPage | undefined;
        if (!pg || pg === currentPage) return;
        currentPage = pg;
        render();
        const labels: Record<PreviewPage, string> = {
          chat: "办公室 / 会话",
          dispatch: "派单账本",
          proxy: "代理池",
          notebook: "笔记本",
          matrix: "账号矩阵",
          settings: "设置",
          "cross-search": "跨账号本地搜索",
          "mcp-confirm": "本地 MCP 写操作确认",
        };
        showToast(`已切换：${labels[pg]}`);
      });
    });

    host.querySelector<HTMLInputElement>("#settings-mcp-enabled")?.addEventListener("change", (ev) => {
      mcpFtsState.mcpEnabled = (ev.currentTarget as HTMLInputElement).checked;
      mcpFtsState.mcpRunning = mcpFtsState.mcpEnabled;
      render();
      showToast(mcpFtsState.mcpEnabled ? "本地 MCP 服务端已启动（127.0.0.1:19732）" : "本地 MCP 服务端已关闭");
    });
    host.querySelector<HTMLInputElement>("#settings-mcp-confirm-write")?.addEventListener("change", (ev) => {
      mcpFtsState.mcpRequireConfirm = (ev.currentTarget as HTMLInputElement).checked;
      render();
    });
    host.querySelector("#settings-mcp-toggle-token-btn")?.addEventListener("click", () => {
      mcpFtsState.mcpShowToken = !mcpFtsState.mcpShowToken;
      render();
    });
    host.querySelector<HTMLInputElement>("#settings-fts-enabled")?.addEventListener("change", (ev) => {
      mcpFtsState.ftsEnabled = (ev.currentTarget as HTMLInputElement).checked;
      render();
      showToast(mcpFtsState.ftsEnabled ? "FTS5 全文索引已开启" : "FTS5 索引已关闭，切换为实时扫描");
    });
    host.querySelector("#settings-fts-clear-btn")?.addEventListener("click", () => {
      mcpFtsState.ftsExists = false;
      render();
      showToast("已清除本地 FTS5 索引");
    });
    host.querySelector("#settings-fts-rebuild-btn")?.addEventListener("click", () => {
      mcpFtsState.ftsExists = true;
      render();
      showToast("已完成 FTS5 索引重建（1,284 条）");
    });
    host.querySelector("#settings-open-cross-search-btn")?.addEventListener("click", () => {
      currentPage = "cross-search";
      render();
    });
    host.querySelector("#cs-close-btn")?.addEventListener("click", () => {
      currentPage = "chat";
      render();
    });
    host.querySelectorAll<HTMLButtonElement>("[data-cs-scope]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sc = btn.dataset.csScope as "all" | "direct" | "group" | "note" | undefined;
        if (sc) {
          csScope = sc;
          render();
        }
      });
    });
    host.querySelector<HTMLInputElement>("#cs-fts-toggle-checkbox")?.addEventListener("change", (ev) => {
      mcpFtsState.ftsEnabled = (ev.currentTarget as HTMLInputElement).checked;
      render();
    });
    host.querySelector("#cs-fts-clear-btn")?.addEventListener("click", () => {
      mcpFtsState.ftsExists = false;
      render();
    });
    host.querySelector("#cs-fts-rebuild-btn")?.addEventListener("click", () => {
      mcpFtsState.ftsExists = true;
      render();
    });
    host.querySelector("#mcp-confirm-allow-btn")?.addEventListener("click", () => {
      currentPage = "chat";
      render();
      showToast("已允许执行 MCP broadcast（4 个账号）");
    });
    host.querySelector("#mcp-confirm-deny-btn")?.addEventListener("click", () => {
      currentPage = "chat";
      render();
      showToast("已拒绝本地 MCP 写操作", true);
    });

    host.querySelectorAll<HTMLElement>("[data-preview-settings-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.previewSettingsTab as PreviewSettingsTab | undefined;
        if (!tab || tab === settingsTab) return;
        settingsTab = tab;
        render();
      });
    });

    host.querySelectorAll<HTMLElement>("[data-toast]").forEach((el) => {
      el.addEventListener("click", () => {
        const msg = el.dataset.toast;
        if (msg) showToast(msg);
      });
    });

    host.querySelector<HTMLElement>("#sd-preview-send-btn")?.addEventListener("click", handleSend);

    host.querySelector<HTMLTextAreaElement>("#sd-preview-composer")?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        handleSend();
      }
    });
  };

  applyTheme(currentTheme);
  render();
}

// Auto-mount when loaded directly via preview-ui.html
if (typeof document !== "undefined" && document.getElementById("sd-preview-ui-root")) {
  mountPreviewUi(document.getElementById("sd-preview-ui-root"));
}
