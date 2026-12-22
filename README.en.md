# Multi-Agent Account Manager (Diehao) · Modified Edition

[简体中文](README.md) | **English**

[![Platforms](https://img.shields.io/badge/Platforms-macOS%20%7C%20Windows%20%7C%20Android%20%7C%20iOS-2ea44f?style=flat-square)](#build--installation)
[![License](https://img.shields.io/badge/License-Apache--2.0-blue?style=flat-square)](LICENSE)
[![Original](https://img.shields.io/badge/Original-ldjx7%2Fmulti--agent--account--manager-1556e8?style=flat-square)](https://github.com/ldjx7/multi-agent-account-manager)

> **About this edition**: This repository is a modified edition of the open-source [ldjx7/multi-agent-account-manager](https://github.com/ldjx7/multi-agent-account-manager) (Apache-2.0). The multi-AI group-chat collaboration features have been removed; this edition focuses on **direct chats + one-click broadcast** across accounts. It is not affiliated with the original author, ships no official release packages, and must be built from source as described below. The original project's releases, community channels, and sponsorship links do not belong to this edition. See [NOTICE.md](NOTICE.md) for changes and attribution, and [LICENSE](LICENSE) for the license.

[Quick Start](#3-minute-quick-start) · [Features](#key-features) · [Screenshots](#screenshots) · [Build](#build--installation) · [Development](#local-development)

---

**Diehao** is a cross-platform AI multi-account workbench built with Tauri 2 (macOS / Windows / Android / iOS). Keep multiple accounts strictly isolated in one app: chat with each account directly, broadcast one prompt to all signed-in accounts when needed, bind per-account IPs, and sync across desktop and mobile.

## 3-Minute Quick Start

1. **Build & launch**: This edition has no official installer — build it from source (see [Local Development](#local-development): `npm ci`, then `npm run tauri -- build`). On macOS, drag to `/Applications` and run `xattr -rd com.apple.quarantine /Applications/叠号.app` if blocked; on Windows, click **More info → Run anyway**.
2. **Add your first account**: Pick a platform on the left → click **+ Add** to sign in. If Google sign-in is blocked, export cookies from Chrome and paste them in.
3. **Explore as needed**: Use **Proxy Pool** for separate exit IPs, **QR Sync** for mobile, or **One-Click Broadcast** to send one prompt to every signed-in account.

> Step-by-step illustrated walkthroughs (Cookie import, broadcast, proxy pool, sync, MCP) live in this repo's **[visual guide](website/guide.html)**.

## Supported Platforms

| Platform | Highlights |
| --- | --- |
| **Muse · Meta** | Native isolation, direct Noise/Protobuf protocol, rich media & quota sync |
| **Hark** | Native isolation, direct protocol, browser OAuth, daily/monthly quota sync |
| **Cue · Manus** | Streaming protocol, multi-roles (official cloud Agents + isolated local personas), credit sync |
| **Xiaodou · Doubao** | Direct protocol via SMS code, QR scan, or Cookie |
| **ChatGPT · Dot** | Official OAuth login, native protocol, 5h / weekly / Credits quotas |
| **Gemini · Google** | Cookie import supported |
| **Custom Sites / API / CLI** | Presets for ChatGPT, Claude, Gemini, DeepSeek, Kimi & Grok, plus any web app or OpenAI-compatible API |

## Key Features

- **Account Isolation & Live Quotas**: OS-native isolated containers (`v0.8+` SQLite storage), compact quota tracking (2s hover details on desktop), and one-click lightweight ↔ WebView switching.
- **Direct Chat & Media**: Each account chats independently with isolated context; chunked drag-and-drop video upload (500MB), PDF / DOCX / XLSX text extraction, inline PDF preview, and cross-platform video downloads (saved to Photos on mobile).
- **Creative Studio / Infinite Canvas**: Multi-reference image-to-video, custom durations (up to 30s+), and AI-driven canvas workflow creation directly from direct chats.
- **One-Click Broadcast (Desktop & Mobile)**: Dedicated **Broadcast** tab in Settings (direct entry in Mobile "Me" tab) that hides unlogged channels and concurrently sends a preset or custom prompt to all logged-in accounts in selected channels.
- **4-Platform Proxy Pool (sing-box)**: Built into macOS, Windows, iOS, and Android with subscription import, target-platform probes (Muse / Hark / Cue) with warm-connection RTT, bypass-TUN, Resin IP rotation, 2-hop pre-proxy, and Clash Verge support.
- **Zero-Knowledge Encrypted Sync**: One-time LAN QR transfer, optional Cloudflare relay, Docker / CF Workers WebSocket realtime sync, WebDAV, and `.maam` snapshots with full Meta subdomain cookie sync (add-only merge).
- **Local MCP Server & Computer Use**: Built-in `127.0.0.1` Bearer-authenticated MCP server (never exposes cookies) letting external agents list/call accounts and studio workflows; 10 desktop tools, tiered approvals, `Cmd/Ctrl+Shift+Esc` kill switch, and E2EE mobile remote control.
- **Companion, IM & Cross-Platform Polish**: Auto-updating Chrome/Edge sidebar extension, WeChat iLink / QQ Bot bridges, shared Markdown notebook, dark theme + Liquid Glass UI across all 4 platforms, built-in free translation, Android 16KB page alignment, and Simplified Chinese iOS prompts.

## Screenshots

<p align="center">
  <img src="docs/screenshots/desktop-v05-overview.png" alt="Desktop Overview" width="90%" />
</p>

<p align="center">
  <img src="docs/screenshots/desktop-v05-proxy-pool.png" alt="Built-in Proxy Pool" width="90%" />
</p>

<p align="center">
  <img src="docs/screenshots/android-muse-accounts.png" alt="Mobile Accounts" width="210" />
  <img src="docs/screenshots/android-muse-chat.png" alt="Mobile Isolated Chat" width="210" />
  <img src="docs/screenshots/desktop-v05-cue-roles.png" alt="Cue Multi-Roles" width="380" />
</p>

## Build & Installation

This edition **ships no official release packages** and does not impersonate the original project's releases; build it from this repository's source (commands under [Local Development](#local-development)). Build outputs and install notes:

| Platform | Output | Notes |
| --- | --- | --- |
| macOS | `.dmg` / `.app` | Apple Silicon & Intel (macOS 14+); drag to `/Applications`, run `xattr -rd com.apple.quarantine /Applications/叠号.app` if warned |
| Windows | x64 installer | Win 10 / 11; SmartScreen → More info → Run anyway; WebView2 required |
| Android | `.apk` | Android 7.0+ (16KB page-aligned for Android 15/16); allow unknown apps |
| iOS | Unsigned `.ipa` | iOS 17.0+; self-sign via Sideloadly / SideStore / AltStore (`bash scripts/build-ios-ipa.sh`) |
| Browser Extension | `browser-extension/` folder | Load unpacked in Chrome / Edge Developer Mode |

> Self-hosted realtime sync: deploy from this repo's [`sync-server/`](sync-server) (Docker) or [`sync-server-cf/`](sync-server-cf) (Cloudflare Workers) source.

## Local Development

Requirements: Node.js 22+, Rust 1.85+, Go 1.25+ (mobile sing-box), Android SDK/NDK 26+, macOS + Xcode (iOS).

```bash
npm ci
npm run tauri -- dev
npm run tauri -- build
bash scripts/build-ios-ipa.sh
cd sync-server && docker compose up -d
cd sync-server-cf && npx wrangler deploy
```

## Credits & License

- Original project: [ldjx7/multi-agent-account-manager](https://github.com/ldjx7/multi-agent-account-manager) — thanks to ldjx7 for the open-source work; changes and attribution for this edition are in [NOTICE.md](NOTICE.md).
- References: [qybaihe/botark](https://github.com/qybaihe/botark), [Resinat/Resin](https://github.com/Resinat/Resin).
- Licensed under [Apache-2.0](LICENSE) (original LICENSE kept verbatim). Thanks to the [LINUX DO](https://linux.do/) community. This repo is a build-it-yourself modified edition and includes neither the original project's official release packages nor any closed-source extensions.
