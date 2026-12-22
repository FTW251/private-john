(() => {
  const SHOWCASE_DATA = {
    broadcast: {
      image: "./assets/guide/android-muse-chat.png",
      tag: "ONE-CLICK BROADCAST",
      zh: {
        alt: "移动端独立单聊界面预览",
        title: "一句话，群发到全部已登录账号",
        desc: "在设置页的「一键群发」里写好预置或自定义提示词，选好渠道，一次并发发给所选渠道的全部已登录账号；未登录渠道自动隐藏。单聊附带多页 PDF 在线渲染与富媒体预览。",
        points: [
          "自动隐藏未登录渠道，只发给已登录账号",
          "预置/自定义提示词，桌面与移动端都能群发",
          "每个账号独立单聊，上下文互不串扰",
        ],
      },
      en: {
        alt: "Mobile isolated direct-chat preview",
        title: "One prompt, broadcast to every signed-in account",
        desc: "Write a preset or custom prompt in the Broadcast tab, pick channels, and send concurrently to all signed-in accounts in those channels; signed-out channels are hidden automatically. Direct chats include inline PDF and media previews.",
        points: [
          "Signed-out channels are hidden automatically",
          "Preset or custom prompts on desktop and mobile",
          "Every account chats directly with isolated context",
        ],
      },
    },
    overview: {
      image: "./assets/desktop-v05-overview.png",
      tag: "ISOLATED ACCOUNTS & QUOTA",
      zh: {
        alt: "账号总览与额度监控界面预览",
        title: "多账号原生隔离，额度状态一眼看清",
        desc: "每个账号绑定系统级独立存储容器，支持一键协议登录、会话保活与实时额度监控。当主号额度耗尽或限流时自动切到次高额度账号，工作流永不中断。",
        points: [
          "支持协议直连与内嵌 WebView 自由切换，兼顾轻量与完整网页能力",
          "实时查看各账号剩余额度与登录态，支持手动/定时自动刷新",
          "支持导入导出会话与自定义文件下载目录",
        ],
      },
      en: {
        alt: "Accounts overview and quota dashboard preview",
        title: "Native per-account isolation with live quota visibility",
        desc: "Every account runs in its own OS-native storage container with one-click login, session keep-alive, and live quota monitoring. Automatically switches to the next healthy account on exhaustion.",
        points: [
          "Switch seamlessly between lightweight protocol messaging and embedded WebView",
          "Track live remaining quotas and login health with scheduled refresh",
          "Session export/import and custom download directory support",
        ],
      },
    },
    proxy: {
      image: "./assets/desktop-v05-proxy-pool.png",
      tag: "CROSS-PLATFORM PROXY POOL",
      zh: {
        alt: "四端代理池与单账号独立 IP 界面预览",
        title: "macOS / Windows / iOS / Android 全端代理池",
        desc: "四端均内置原生 sing-box 核心，支持机场订阅导入、手动 HTTP / HTTPS / SOCKS5 节点、全局前置线路链式代理与 IPv6 开关，轻松做到每个账号独立出口 IP。",
        points: [
          "支持 Resin {account}/{session}/{rand} 模板，触发风控一键换 IP",
          "桌面端支持绕过系统 TUN，避免与全局代理工具冲突",
          "代理池配置支持端到端加密云同步，多设备统一网络策略",
        ],
      },
      en: {
        alt: "Cross-platform proxy pool preview",
        title: "Embedded sing-box proxy pool across desktop and mobile",
        desc: "Native sing-box on macOS, Windows, iOS, and Android. Import Clash/Base64 subscriptions, add HTTP/HTTPS/SOCKS5 nodes, chain global pre-proxies, and toggle IPv6 per account.",
        points: [
          "Resin {account}/{session}/{rand} templates with one-click IP rotation",
          "Desktop bypass-TUN option to avoid conflicts with system VPN tools",
          "Sync proxy pools across devices via end-to-end encrypted sync",
        ],
      },
    },
    roles: {
      image: "./assets/desktop-v05-cue-roles.png",
      tag: "MULTI-ROLE ISOLATION",
      zh: {
        alt: "Cue 多角色与独立会话界面预览",
        title: "单账号多角色分工，技能与知识按需装配",
        desc: "为同一服务下的不同助手配置独立人设、专用技能（Skills）与隔离上下文，每个角色单独专注对话、互不串线。",
        points: [
          "独立历史会话与媒体文件持久化，随时追溯生成产物",
          "支持对接外部 MCP 工具与本地电脑操控能力",
          "内置 AI 可读写 Markdown 全局笔记本，跨会话沉淀长期记忆",
        ],
      },
      en: {
        alt: "Cue multi-role isolation preview",
        title: "Dedicated roles, Skills, and isolated memory per assistant",
        desc: "Assign distinct personas, Skills, and isolated contexts to assistants under the same provider, each chatting 1-on-1 without mixing threads.",
        points: [
          "Persistent conversation history and generated media files",
          "Attach external MCP servers and local Computer Use tools",
          "Built-in AI-accessible Markdown notebook for long-term memory",
        ],
      },
    },
  };

  const I18N = {
    zh: {
      skip: "跳到主要内容",
      brand: "叠号",
      nav_showcase: "实景",
      nav_capabilities: "能力",
      nav_guide: "教程",
      nav_security: "安全",
      nav_download: "构建",
      nav_faq: "致谢",
      hero_badge: "Tauri 2 四端原生 · Apache-2.0 开源修改版",
      hero_title_1: "多号隔离，一键群发",
      hero_title_2: "一窗掌控。",
      hero_desc:
        "系统级容器隔离每个 AI 账号，实时洞察额度；平时逐个单聊，需要时一键群发到全部已登录账号，更内置大脑、本地/远程电脑操控、双向 MCP 桥接与零知识多端实时同步。",
      hero_cta_primary: "构建与安装",
      hero_cta_guide: "图文教程",
      hero_cta_source: "查看原项目源码 →",
      metric_platforms: "macOS · Win · 移动端",
      metric_tools: "本地 / 远程电脑操控",
      metric_crypto: "零知识端到端同步",
      hero_social_group: "原项目 · ldjx7 致谢",
      hero_social_notice: "修改版说明",
      hero_window_tag: "账号隔离 · 单聊与群发",
      float_1_title: "协议直连加速",
      float_1_desc: "轻量直连 · 可切 WebView",
      float_2_title: "本地 / 远程控电脑",
      services_title: "内置支持与生态",
      service_ext: "内置大脑 / API / CLI / 自定义站点",
      showcase_kicker: "一窗多境 · 实景预览",
      showcase_title: "登录态、额度、单聊群发与代理，一屏尽览",
      tab_group: "一键群发",
      tab_overview: "账号总览与额度",
      tab_proxy: "四端代理池",
      tab_roles: "Cue 多角色隔离",
      cap_kicker: "修改版核心能力矩阵",
      cap_title: "不止是多开切号，更是一套智能体底座",
      b1_badge: "内置大脑 & Computer Use",
      b1_title: "本地与跨设备远程电脑操控",
      b1_desc:
        "配置 Magpie / OpenAI / OpenRouter / Gemini / DeepSeek / Ollama 作为内置大脑，或直接让 Muse / Hark / Cue 驱动桌面自动化。支持手机经自建实时同步端到端加密远程控电脑并回传文件。",
      b2_badge: "双向 MCP 桥接",
      b2_title: "打通 Claude Code 与外部 MCP",
      b2_desc:
        "对外在 127.0.0.1 启动带 Bearer Token 鉴权的本地 HTTP MCP Server，一键复制配置供编码代理调用；对内支持 Stdio / HTTP 接入 Playwright、文件系统等外部 MCP 服务。",
      b3_badge: "四端代理池",
      b3_title: "全端代理池与动态换 IP",
      b3_desc:
        "桌面与 iOS / Android 均内置原生 sing-box，支持 Clash/Base64 订阅、IPv6、绕过系统 TUN、Resin {account}/{session}/{rand} 动态换 IP 与前置线路二级链式代理。",
      b3_chip: "一键换 IP",
      b4_badge: "生态扩展 & 零知识同步",
      b4_title: "伴侣扩展、外部通道与实时同步",
      b4_desc:
        "内置 Chrome / Edge 侧栏伴侣扩展（自动热更新与网页自动化）；支持微信 iLink 扫码与 QQ 机器人随时远程对话；提供局域网扫码、Docker / Cloudflare Workers 一键自建实时同步、WebDAV 与 AI 可读写 Markdown 全局笔记本。",
      b4_c1: "Chrome / Edge 扩展",
      b4_c2: "微信 iLink / QQ 机器人",
      b4_c3: "Docker / CF Workers 同步",
      b4_c4: "AI 全局笔记本",
      guide_kicker: "功能介绍与图文使用教程",
      guide_title: "3 分钟上手 + 6 章白话图文教程",
      guide_open_page: "打开完整图文教程 →",
      gt_accounts: "账号登录与 Cookie",
      gt_group: "单聊、一键群发与 Cue 角色",
      gt_proxy: "四端代理池与独立 IP",
      gt_sync: "多端同步与移动端",
      gt_brain: "大脑 · 控电脑 · MCP",
      gt_ecosystem: "伴侣扩展 · 通道 · 笔记",
      hub_c1_desc: "系统容器隔离、ChatGPT Dot OAuth / 小豆直连、单双域 Cookie 导入与常规设置。",
      hub_c2_desc: "一键群发到全部已登录账号、单聊媒体解析、多页 PDF 与 Cue 角色绑定。",
      hub_c3_desc: "四端内置 sing-box 订阅池、二级前置中转、Resin 动态换 IP 与 Clash Verge 分流脚本。",
      hub_c4_desc: "局域网扫码直传、CF 加密中转、Docker / CF 自建实时同步、WebDAV 与 .maam 快照。",
      hub_c5_desc: "6 大模型预设、10 项桌面操控工具与急停、手机远程控电脑、双向 MCP 桥接配置。",
      hub_c6_desc: "Chrome / Edge 伴侣扩展配对与热更新、微信 iLink / QQ 机器人、AI 全局笔记本。",
      sec_kicker: "安全与隐私架构",
      sec_title: "你的账号凭据，始终只留在本地掌控",
      sec_1_t: "系统原生容器隔离",
      sec_1_d:
        "macOS / iOS 使用独立 UUID WKWebsiteDataStore，Windows 使用独立 WebView2 目录，Android 使用 MULTI_PROFILE，彻底隔离 Cookie 与存储。",
      sec_2_t: "零知识 AES-256-GCM",
      sec_2_d:
        "局域网直传、可选中转与自建同步服务全程本地端到端加密，密钥仅存在于二维码片段或你的口令中，服务端只存密文。",
      sec_3_t: "分级审批与一键急停",
      sec_3_d:
        "电脑操控与浏览器自动化内置安全黑名单，涉及 Shell、写文件、付款与删除等高危操作强制人工确认，按 Cmd/Ctrl+Shift+Esc 即刻急停。",
      sec_4_t: "开源可审计与自行构建",
      sec_4_d:
        "基于 Apache-2.0 协议开源（原 LICENSE 原样保留），源码可审计，修改版由使用者自行构建，不附带官方发布包。",
      dl_kicker: "自行构建",
      dl_title: "修改版：自行构建与安装",
      dl_sub: "本修改版不提供官方安装包，也不冒充原项目发布。请从源码构建：npm ci 后运行 npm run tauri -- build（iOS 见仓库脚本），覆盖安装保留已有账号与登录态。",
      dl_releases: "原项目仓库（致谢）→",
      dl_rec: "你的设备",
      dl_macos_req: "macOS 14+ · Apple Silicon & Intel 通用包",
      dl_macos_btn: "查看安装说明",
      dl_win_req: "Windows 10 / 11 · x64 安装程序",
      dl_win_btn: "查看安装说明",
      dl_android_req: "Android 7.0+ · 通用 ABI（内置 sing-box）",
      dl_android_btn: "查看安装说明",
      dl_ios_req: "iOS 17+ · 未签名 IPA（需自签，内置 sing-box）",
      dl_ios_btn: "查看安装说明",
      dl_ext_title: "Chrome / Edge 浏览器伴侣扩展",
      dl_ext_desc: "侧边栏多账号问答与网页自动化，客户端内也可一键准备扩展目录并自动热更新。",
      dl_ext_btn: "查看扩展说明",
      dl_cf_btn: "自建 CF 同步说明",
      tip_mac_q: "macOS 提示「已损坏」或「无法验证开发者」怎么办？",
      tip_mac_a: "请先将「叠号.app」拖入 /Applications 文件夹。因未购买 Apple 付费公证证书，移除隔离属性即可正常打开：",
      tip_win_q: "Windows SmartScreen 拦截或 iOS 自签说明",
      tip_win_a:
        "Windows 首次安装弹出 SmartScreen 时点击「更多信息 → 仍要运行」（需 WebView2 运行时，Win11 自带）；iOS 可用 Sideloadly / SideStore / AltStore 自签并在「设置 → 通用 → VPN 与设备管理」信任证书。",
      copy: "复制",
      copied: "已复制",
      faq_kicker: "常见问题与原项目致谢",
      faq_title: "常见问题与原项目致谢",
      faq_1_q: "叠号使用什么账号？收费吗？",
      faq_1_a:
        "本修改版基于 Apache-2.0 开源项目改版、免费使用且需自行构建；你在叠号中登录自己的各平台 AI 服务账号或配置自有 API Key，订阅与额度由对应服务提供。",
      faq_2_q: "不配置「内置大脑」也能用电脑操控吗？",
      faq_2_a:
        "可以。开启电脑控制后，Muse、Hark、Cue 等协议/网页 AI 助手同样可以直接调用桌面操控工具，不强制要求配置第三方大模型 API。",
      faq_3_q: "手机端也能给不同账号配独立代理吗？",
      faq_3_a:
        "支持。iOS 与 Android 均已内置原生 sing-box 引擎，可导入机场订阅、单账号绑定独立节点或配置 HTTP / HTTPS / SOCKS5 代理。",
      faq_4_q: "如何自建零知识跨端实时同步？",
      faq_4_a:
        "用仓库里的 sync-server（Docker）或 sync-server-cf（Cloudflare Workers）源码自行部署；也支持局域网扫码直传与 WebDAV。",
      faq_5_q: "遇到 Bug 怎么反馈？",
      faq_5_a: "修改版的问题请在本仓库反馈并附系统信息与复现步骤；原项目本身的问题请到原项目仓库反馈，本修改版与原作者无隶属关系。",
      comm_title: "原项目致谢",
      comm_desc:
        "本修改版基于 ldjx7 的开源项目 multi-agent-account-manager 改版，移除了群聊协同功能，改为单聊 + 一键群发；与原作者无隶属关系，原项目的发布、社群与赞助渠道均不属于本修改版。原 LICENSE 原样保留，改动与署名见仓库 NOTICE.md。",
      comm_original: "原项目仓库",
      footer_sub: "Multi-Agent Account Manager",
      footer_releases: "构建与安装",
      footer_issues: "修改版说明",
      footer_original: "原项目 GitHub",
    },
    en: {
      skip: "Skip to content",
      brand: "Diehao",
      nav_showcase: "Preview",
      nav_capabilities: "Features",
      nav_guide: "Guide",
      nav_security: "Security",
      nav_download: "Build",
      nav_faq: "Credits",
      hero_badge: "Tauri 2 Native · Apache-2.0 Modified Edition",
      hero_title_1: "Isolated Accounts, One-Click Broadcast,",
      hero_title_2: "All in One Window.",
      hero_desc:
        "OS-native container isolation for every AI account with live quotas: chat directly with each account, or broadcast one prompt to all signed-in accounts. Plus built-in brain, local & remote Computer Use, bidirectional MCP bridge, and zero-knowledge sync.",
      hero_cta_primary: "Build & Install",
      hero_cta_guide: "Visual Guide",
      hero_cta_source: "Original Source →",
      metric_platforms: "macOS · Win · Mobile",
      metric_tools: "Local / Remote Control",
      metric_crypto: "Zero-Knowledge Sync",
      hero_social_group: "Original project · thanks ldjx7",
      hero_social_notice: "About this edition",
      hero_window_tag: "Isolation · Direct Chat & Broadcast",
      float_1_title: "Direct Protocol Engine",
      float_1_desc: "Lightweight · Switchable WebView",
      float_2_title: "Local & Remote Control",
      services_title: "Built-In Providers",
      service_ext: "Built-in Brain / API / CLI / Custom Sites",
      showcase_kicker: "Live Interface Preview",
      showcase_title: "Sessions, quotas, broadcast & proxies in one screen",
      tab_group: "One-Click Broadcast",
      tab_overview: "Accounts & Quotas",
      tab_proxy: "Proxy Pool",
      tab_roles: "Cue Multi-Roles",
      cap_kicker: "Modified Edition Capabilities",
      cap_title: "More than an account switcher — an agent workbench",
      b1_badge: "Built-in Brain & Computer Use",
      b1_title: "Local & Cross-Device Computer Control",
      b1_desc:
        "Configure Magpie, OpenAI, OpenRouter, Gemini, DeepSeek, or Ollama as the built-in brain — or let Muse, Hark, and Cue drive desktop tools directly. Control desktops remotely from mobile with E2EE.",
      b2_badge: "Bidirectional MCP Bridge",
      b2_title: "Connect Claude Code & External MCP",
      b2_desc:
        "Expose a loopback HTTP MCP Server with Bearer Token auth for Claude Code and Codex, while connecting external Stdio / HTTP MCP servers like Playwright and Filesystem.",
      b3_badge: "Cross-Platform Proxy Pool",
      b3_title: "Embedded sing-box & IP Rotation",
      b3_desc:
        "Native sing-box built into macOS, Windows, iOS, and Android. Supports Clash/Base64 subscriptions, IPv6, bypass-TUN, Resin dynamic IP rotation, and global pre-proxy chaining.",
      b3_chip: "1-Click Rotate IP",
      b4_badge: "Companion & Zero-Knowledge Sync",
      b4_title: "Browser Extension, IM Channels & Realtime Sync",
      b4_desc:
        "Chrome/Edge sidebar companion with hot-update & page automation, WeChat iLink & QQ Bot remote messaging, LAN QR, Docker / Cloudflare Workers self-hosted sync, WebDAV, and AI Markdown notebook.",
      b4_c1: "Chrome / Edge Extension",
      b4_c2: "WeChat iLink & QQ Bot",
      b4_c3: "Docker / CF Workers Sync",
      b4_c4: "AI Global Notebook",
      guide_kicker: "Features & Illustrated Guide",
      guide_title: "3-Min Quick Start + 6 Visual Chapters",
      guide_open_page: "Open Full Illustrated Guide →",
      gt_accounts: "Accounts & Cookies",
      gt_group: "Direct Chat, Broadcast & Cue Roles",
      gt_proxy: "Proxy Pool & Exit IPs",
      gt_sync: "Multi-Device & Mobile",
      gt_brain: "Brain · Control · MCP",
      gt_ecosystem: "Extension · IM · Notebook",
      hub_c1_desc: "Native isolation, ChatGPT Dot OAuth / Xiaodou direct protocol, Cookie import & settings.",
      hub_c2_desc: "Broadcast to all signed-in accounts, direct-chat media parsing, inline PDF previews & Cue roles.",
      hub_c3_desc: "Embedded sing-box across 4 OSes, 2-hop pre-proxy, Resin IP rotation & Clash Verge script.",
      hub_c4_desc: "LAN QR transfer, encrypted relay, Docker / CF Workers realtime sync, WebDAV & .maam.",
      hub_c5_desc: "6 LLM presets, 10 desktop tools + kill switch, E2EE remote control & bidirectional MCP.",
      hub_c6_desc: "Chrome/Edge sidebar companion with hot-updates, WeChat/QQ channels & AI Markdown notebook.",
      sec_kicker: "Security & Privacy",
      sec_title: "Your credentials stay strictly under local control",
      sec_1_t: "OS-Native Isolation",
      sec_1_d:
        "Dedicated UUID WKWebsiteDataStore on macOS/iOS, isolated WebView2 profiles on Windows, and MULTI_PROFILE on Android keep every account strictly separated.",
      sec_2_t: "Zero-Knowledge AES-256-GCM",
      sec_2_d:
        "LAN QR, relay, and self-hosted sync encrypt payloads locally before transit. Encryption keys never reach servers.",
      sec_3_t: "Approvals & Emergency Stop",
      sec_3_d:
        "Built-in blocklists and tiered approval policies protect shell, file writes, payments, and deletions. Press Cmd/Ctrl+Shift+Esc to halt immediately.",
      sec_4_t: "Open Source & Build It Yourself",
      sec_4_d:
        "Apache-2.0 licensed with the original LICENSE kept verbatim; auditable source that you build yourself — no official release packages included.",
      dl_kicker: "Build It Yourself",
      dl_title: "Modified edition: build & install",
      dl_sub: "This edition ships no official installers and does not impersonate the original releases. Build from source: npm ci, then npm run tauri -- build (see repo scripts for iOS). In-place installs preserve accounts and sessions.",
      dl_releases: "Original repo (credits) →",
      dl_rec: "Your device",
      dl_macos_req: "macOS 14+ · Apple Silicon & Intel Universal",
      dl_macos_btn: "Install notes",
      dl_win_req: "Windows 10 / 11 · x64 Installer",
      dl_win_btn: "Install notes",
      dl_android_req: "Android 7.0+ · Universal APK (sing-box inside)",
      dl_android_btn: "Install notes",
      dl_ios_req: "iOS 17+ · Unsigned IPA (sideload, sing-box inside)",
      dl_ios_btn: "Install notes",
      dl_ext_title: "Chrome / Edge Browser Companion",
      dl_ext_desc: "Sidebar multi-account chat & page automation with automatic hot-updates from the desktop app.",
      dl_ext_btn: "Extension notes",
      dl_cf_btn: "Self-host CF sync",
      tip_mac_q: "macOS says the app is damaged or unverified?",
      tip_mac_a: "Move Diehao.app into /Applications first, then clear the quarantine attribute since builds are not Apple-notarized:",
      tip_win_q: "Windows SmartScreen or iOS sideloading notes",
      tip_win_a:
        "On Windows SmartScreen click More info → Run anyway (WebView2 runtime required, built into Win11). On iOS sideload via Sideloadly / SideStore / AltStore and trust the profile in Settings.",
      copy: "Copy",
      copied: "Copied",
      faq_kicker: "FAQ & Credits",
      faq_title: "Questions & Original-Project Credits",
      faq_1_q: "What accounts does Diehao use? Is it free?",
      faq_1_a:
        "This modified edition is free under Apache-2.0 and built from source by you. Sign in with your own AI service accounts or API keys; quotas come from your providers.",
      faq_2_q: "Can I use Computer Use without configuring Built-in Brain?",
      faq_2_a:
        "Yes. Once enabled, Muse, Hark, and Cue can invoke desktop automation tools directly without requiring an external LLM API key.",
      faq_3_q: "Does mobile support per-account proxies too?",
      faq_3_a:
        "Yes. Both iOS and Android embed native sing-box for Clash/Base64 subscriptions, per-account nodes, and HTTP / HTTPS / SOCKS5 proxies.",
      faq_4_q: "How do I self-host zero-knowledge realtime sync?",
      faq_4_a:
        "Deploy from this repo's sync-server (Docker) or sync-server-cf (Cloudflare Workers) source. LAN QR and WebDAV are also built in.",
      faq_5_q: "Where can I report bugs?",
      faq_5_a: "Report issues with this edition in this repository with your OS and repro steps; issues with the original project belong in the original repo. This edition is not affiliated with the original author.",
      comm_title: "Original-Project Credits",
      comm_desc:
        "This edition is modified from ldjx7's open-source multi-agent-account-manager: group-chat collaboration was removed in favor of direct chats + one-click broadcast. It is not affiliated with the original author, and the original releases, community, and sponsorship channels do not belong to this edition. The original LICENSE is kept verbatim; see NOTICE.md in the repo.",
      comm_original: "Original repository",
      footer_sub: "Multi-Agent Account Manager",
      footer_releases: "Build & Install",
      footer_issues: "About this edition",
      footer_original: "Original GitHub",
    },
  };

  let currentLang = "zh";
  let activeTab = "broadcast";
  let detectedOs = detectOs();


  function detectOs() {
    const ua = navigator.userAgent || "";
    const platform = navigator.platform || "";
    if (/Android/i.test(ua)) return "android";
    if (/iPhone|iPad|iPod/i.test(ua) || (platform === "MacIntel" && navigator.maxTouchPoints > 1)) {
      return "ios";
    }
    if (/Win/i.test(platform) || /Windows/i.test(ua)) return "windows";
    if (/Mac/i.test(platform) || /Mac OS/i.test(ua)) return "macos";
    return null;
  }

  function safeStorageGet(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function safeStorageSet(key, val) {
    try {
      localStorage.setItem(key, val);
    } catch {
      // ignore
    }
  }

  function applyTheme(theme) {
    if (theme === "dark" || theme === "light") {
      document.documentElement.setAttribute("data-theme", theme);
      safeStorageSet("diehao-theme", theme);
    }
  }

  function getResolvedTheme() {
    const explicit = document.documentElement.getAttribute("data-theme");
    if (explicit === "dark" || explicit === "light") return explicit;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function positionShowcaseSlider() {
    const slider = document.getElementById("showcase-slider");
    const activeBtn = document.querySelector('[data-tab-group="showcase"] .tab-btn.is-active');
    if (!slider || !activeBtn) return;
    slider.style.width = `${activeBtn.offsetWidth}px`;
    slider.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
  }

  function renderShowcase(tabKey, animate = true) {
    const entry = SHOWCASE_DATA[tabKey] || SHOWCASE_DATA.broadcast;
    const copy = entry[currentLang];
    const img = document.getElementById("showcase-image");
    const badge = document.getElementById("showcase-badge");
    const heading = document.getElementById("showcase-heading");
    const desc = document.getElementById("showcase-copy");
    const pointsEl = document.getElementById("showcase-points");

    if (badge) badge.textContent = entry.tag;
    if (heading) heading.textContent = copy.title;
    if (desc) desc.textContent = copy.desc;

    if (pointsEl) {
      pointsEl.innerHTML = "";
      copy.points.forEach((text) => {
        const li = document.createElement("li");
        li.textContent = text;
        pointsEl.appendChild(li);
      });
    }

    if (img) {
      const applyImg = () => {
        img.src = entry.image;
        img.alt = copy.alt;
        img.classList.remove("is-switching");
      };
      if (animate && img.getAttribute("src") !== entry.image) {
        img.classList.add("is-switching");
        window.setTimeout(applyImg, 130);
      } else {
        applyImg();
      }
    }

    document.querySelectorAll('[data-tab-group="showcase"] .tab-btn').forEach((btn) => {
      const isCurrent = btn.dataset.tab === tabKey;
      btn.classList.toggle("is-active", isCurrent);
      btn.setAttribute("aria-selected", String(isCurrent));
    });

    positionShowcaseSlider();
  }

  function updateOsRecommendation() {
    const heroBtn = document.getElementById("hero-download-btn");
    const heroLabel = document.getElementById("hero-download-label");
    document.querySelectorAll(".dl-card").forEach((card) => {
      card.classList.toggle("is-recommended", card.dataset.os === detectedOs);
    });
    if (heroBtn && heroLabel) {
      heroBtn.setAttribute("href", "#download");
      heroLabel.textContent = I18N[currentLang].hero_cta_primary;
    }
  }

  function applyLanguage(lang) {
    currentLang = lang === "en" ? "en" : "zh";
    safeStorageSet("diehao-lang", currentLang);
    document.documentElement.lang = currentLang === "en" ? "en" : "zh-CN";
    document.title =
      currentLang === "en"
        ? "Diehao Modified Edition · Direct Chat & Broadcast"
        : "叠号修改版 · AI 多账号单聊与一键群发工作台";

    const dict = I18N[currentLang];
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.getAttribute("data-i18n");
      if (key && dict[key]) el.textContent = dict[key];
    });

    const langBtn = document.getElementById("lang-toggle");
    if (langBtn) langBtn.textContent = currentLang === "en" ? "中文" : "EN";

    updateOsRecommendation();
    renderShowcase(activeTab, false);
  }

  function setupSheenCards() {
    if (window.matchMedia("(pointer: coarse)").matches) return;
    document.querySelectorAll(".sheen-card").forEach((card) => {
      card.addEventListener("pointermove", (e) => {
        const rect = card.getBoundingClientRect();
        card.style.setProperty("--mx", `${e.clientX - rect.left}px`);
        card.style.setProperty("--my", `${e.clientY - rect.top}px`);
      });
    });
  }

  function setupReveal() {
    const items = document.querySelectorAll(".reveal");
    if (!("IntersectionObserver" in window) || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      items.forEach((el) => el.classList.add("is-visible"));
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.1, rootMargin: "0px 0px -32px 0px" }
    );
    items.forEach((el) => observer.observe(el));
  }

  function setupCopyButtons() {
    document.querySelectorAll("[data-copy-target], [data-copy-text]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const targetId = btn.getAttribute("data-copy-target");
        const directText = btn.getAttribute("data-copy-text");
        const text = targetId ? document.getElementById(targetId)?.textContent?.trim() : directText;
        if (!text) return;

        try {
          await navigator.clipboard.writeText(text);
          const original = btn.textContent;
          btn.textContent = I18N[currentLang].copied;
          window.setTimeout(() => {
            btn.textContent = original;
          }, 1500);
        } catch {
          // ignore
        }
      });
    });
  }

  function init() {
    const savedTheme = safeStorageGet("diehao-theme");
    if (savedTheme) applyTheme(savedTheme);

    const savedLang = safeStorageGet("diehao-lang");
    if (savedLang) {
      currentLang = savedLang === "en" ? "en" : "zh";
    } else if (navigator.language && !navigator.language.toLowerCase().startsWith("zh")) {
      currentLang = "en";
    }

    document.getElementById("theme-toggle")?.addEventListener("click", () => {
      applyTheme(getResolvedTheme() === "dark" ? "light" : "dark");
    });

    document.getElementById("lang-toggle")?.addEventListener("click", () => {
      applyLanguage(currentLang === "zh" ? "en" : "zh");
    });

    document.querySelectorAll('[data-tab-group="showcase"] .tab-btn').forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tab;
        if (!tab || tab === activeTab) return;
        activeTab = tab;
        renderShowcase(tab, true);
      });
    });


    window.addEventListener("resize", positionShowcaseSlider);

    applyLanguage(currentLang);
    setupSheenCards();
    setupReveal();
    setupCopyButtons();

    requestAnimationFrame(positionShowcaseSlider);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(positionShowcaseSlider);
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
