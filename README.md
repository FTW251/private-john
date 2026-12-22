# 叠号（Multi-Agent Account Manager）· 修改版

**简体中文** | [English](README.en.md)

[![Platforms](https://img.shields.io/badge/Platforms-macOS%20%7C%20Windows%20%7C%20Android%20%7C%20iOS-2ea44f?style=flat-square)](#构建与安装)
[![License](https://img.shields.io/badge/License-Apache--2.0-blue?style=flat-square)](LICENSE)
[![Original](https://img.shields.io/badge/Original-ldjx7%2Fmulti--agent--account--manager-1556e8?style=flat-square)](https://github.com/ldjx7/multi-agent-account-manager)

> **修改版说明**：本仓库是基于开源项目 [ldjx7/multi-agent-account-manager](https://github.com/ldjx7/multi-agent-account-manager)（Apache-2.0）的修改版，移除了多 AI 群聊协同功能，定位为**单聊 + 一键群发**的多账号工作台。本修改版与原作者无隶属关系，不提供官方发布包，需按下方说明自行构建；原项目的发布、社群与赞助渠道均不属于本修改版。修改说明与署名见 [NOTICE.md](NOTICE.md)，许可见 [LICENSE](LICENSE)。

[快速开始](#3-分钟快速开始) · [核心功能](#核心功能) · [界面预览](#界面预览) · [构建与安装](#构建与安装) · [本地开发](#本地开发)

---

**叠号**是一款基于 Tauri 2 构建的跨平台 AI 多账号工作台（macOS / Windows / Android / iOS）。把多个平台的 AI 账号装进同一个应用，各自独立登录、互不串号；平时逐个单聊，需要时一键群发到全部已登录账号，还能独立分 IP、同步到手机。

## 3 分钟快速开始

1. **构建并打开**：本修改版没有官方安装包，按 [本地开发](#本地开发) 自行构建（`npm ci` 后 `npm run tauri -- build`）。macOS 若提示“已损坏”，拖进「应用程序」后执行 `xattr -rd com.apple.quarantine /Applications/叠号.app`；Windows 弹窗点「更多信息 → 仍要运行」。
2. **添加第一个号**：左侧选平台 → 点右上角 **「+ 新增」** 登录。若 Google 登录被拦，在 Chrome 登录好后导出 Cookie 粘贴导入即可。
3. **按需再开进阶**：号多怕串 IP → 用内置 **代理池**；想在手机上用 → **扫码同步**；想把同一句话发给所有号 → **一键群发**。

> 完整图文步骤（含 Cookie 导入、一键群发、代理池、Clash Verge 脚本、自建同步、控电脑与 MCP）见本仓库 **[图文教程](website/guide.html)**。

## 支持平台

| 平台 | 说明 |
| --- | --- |
| **Muse · Meta** | 独立隔离、原生协议直连、富媒体回传、额度与邮箱同步 |
| **Hark** | 独立隔离、原生协议直连、浏览器 OAuth 登录、每日/每月额度同步 |
| **Cue · Manus** | 原生流式协议、多角色（官方 Agent 同步 + 自定义角色不串聊）、积分同步 |
| **小豆 · 豆包** | 纯协议直连（手机号验证码 / 扫码 / Cookie） |
| **ChatGPT · Dot** | 官方 OAuth 登录、原生通道、5 小时 / 周限额与 Credits 同步 |
| **Gemini · Google** | 支持 Cookie 导入接入 |
| **自定义站点 / API / CLI** | 内置 ChatGPT、Claude、Gemini、DeepSeek、Kimi、Grok 预设，也支持任意 AI 网站与 OpenAI 兼容 API |

## 核心功能

- **多账号隔离 & 实时额度**：系统原生隔离容器，升级保留登录态（`v0.8+` SQLite 本地存储）；紧凑展示剩余额度与重置时间（桌面端悬浮 2 秒展开详情），支持轻量聊天 ↔ 网页窗口一键切换。
- **单聊 & 媒体解析**：每个账号独立单聊、上下文互不串扰；支持大视频拖拽上传（500MB 分片）、PDF / Word / Excel 文本提取与内联预览、跨端视频一键下载（移动端直存系统相册）。
- **创作工作台 / 无限画布**：支持多参考图生视频、自定义视频时长（最高 30s+），也可在单聊中直接让 AI 生成并驱动画布工作流。
- **一键群发（桌面 + 移动端）**：设置页独立「一键群发」Tab（移动端「我」页直达），自动隐藏未登录渠道，支持预置/自定义提示词向所选渠道全部已登录账号并发发送。
- **四端代理池（内置 sing-box）**：macOS / Windows / iOS / Android 均支持订阅解析、按 Muse / Hark / Cue 等目标平台连通性直测与热连接真实 RTT、绕过系统 TUN、Resin 动态换 IP 与二级中转；桌面端兼容 Clash Verge 多端口。
- **端到端加密同步**：支持局域网扫码直传（3 分钟失效）、可选 Cloudflare 加密中转、Docker / CF Workers 自建 WebSocket 实时同步、WebDAV 与 `.maam` 加密备份，完整同步 Meta 子域 Cookie（只增不删合并）。
- **本地 MCP 服务 & 控电脑**：桌面端内置 `127.0.0.1` Bearer 鉴权 MCP 服务（不暴露 Cookie），外部 Agent 可查询/调用各登录账号及画布工作流；支持 10 项桌面工具、高危审批、`Cmd/Ctrl+Shift+Esc` 急停与手机远程控电脑。
- **扩展 · 消息通道 · 跨端体验**：Chrome / Edge 侧栏伴侣扩展（自动热更新）、微信 iLink / QQ 机器人、Markdown 全局笔记本；四端暗色主题与 Liquid Glass 外观、免费翻译、Android 16KB 页对齐与 iOS 中文系统弹窗。

## 界面预览

<p align="center">
  <img src="docs/screenshots/desktop-v05-overview.png" alt="桌面端主界面" width="90%" />
</p>

<p align="center">
  <img src="docs/screenshots/desktop-v05-proxy-pool.png" alt="内置路由器代理池" width="90%" />
</p>

<p align="center">
  <img src="docs/screenshots/android-muse-accounts.png" alt="移动端账号与额度" width="210" />
  <img src="docs/screenshots/android-muse-chat.png" alt="移动端独立对话" width="210" />
  <img src="docs/screenshots/desktop-v05-cue-roles.png" alt="Cue 多角色" width="380" />
</p>

## 构建与安装

本修改版**不提供官方发布包**，也不冒充原项目发布；请从本仓库源码自行构建（命令见 [本地开发](#本地开发)）。构建产物与安装提示：

| 平台 | 构建产物 | 说明 |
| --- | --- | --- |
| macOS | `.dmg` / `.app` | Apple Silicon & Intel（macOS 14+）；先拖进 `/Applications`，遇拦截执行 `xattr -rd com.apple.quarantine /Applications/叠号.app` |
| Windows | x64 安装程序 | Win 10 / 11；遇 SmartScreen 点「更多信息 → 仍要运行」，Win10 精简版需装 WebView2 |
| Android | `.apk` | Android 7.0+（16KB 页对齐，兼容 Android 15/16）；允许未知来源安装 |
| iOS | 未签名 `.ipa` | iOS 17.0+，需用 Sideloadly / SideStore / AltStore 自签（`bash scripts/build-ios-ipa.sh`） |
| 浏览器扩展 | `browser-extension/` 目录 | Chrome / Edge 开启开发者模式后加载该目录 |

> 自建实时同步：使用本仓库 [`sync-server/`](sync-server)（Docker）或 [`sync-server-cf/`](sync-server-cf)（Cloudflare Workers）源码自行部署。

## 本地开发

环境：Node.js 22+、Rust 1.85+、Go 1.25+（移动端 sing-box）、Android SDK/NDK 26+（Android）、macOS + Xcode（iOS）。

```bash
npm ci
npm run tauri -- dev
npm run tauri -- build
bash scripts/build-ios-ipa.sh
cd sync-server && docker compose up -d
cd sync-server-cf && npx wrangler deploy
```

## 参考与许可

- 原项目：[ldjx7/multi-agent-account-manager](https://github.com/ldjx7/multi-agent-account-manager)，感谢原作者 ldjx7 的开源工作；本修改版的改动与署名见 [NOTICE.md](NOTICE.md)。
- 参考项目：[qybaihe/botark](https://github.com/qybaihe/botark)（原生协议思路）、[Resinat/Resin](https://github.com/Resinat/Resin)（粘性代理路由）。
- 基于 [Apache-2.0](LICENSE) 开源（原 LICENSE 原样保留），感谢 [LINUX DO](https://linux.do/) 社区。本仓库为可独立构建的修改版，不附带原项目的官方发布包或闭源扩展模块。
