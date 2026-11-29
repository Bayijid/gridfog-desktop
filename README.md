# Gridfog Desktop

A dedicated Windows desktop client for **Gridfog Live Chat** (`https://chat.gridfog.com/`) built with Electron 35. Engineered for customer support agents who need reliable background monitoring, persistent login sessions, always-on-top corner notifications, custom audio chimes, smart own-message filtering, and one-click conversation focusing.

---

## Features

- **Authorized Operator Sign-In**: Opens directly into Gridfog's authenticated email & password portal (`https://chat.gridfog.com/login`) using an isolated, persistent Chromium session (`persist:gridfog`), keeping operators signed in across restarts with 1-click **Sign Out / Switch Account**.
- **Laravel Reverb / Pusher WebSocket Inspection**: Passively hooks WebSocket frames (`message.created`, `conversation.updated`) alongside Sanctum session APIs (`/api/auth/me`, `/api/agents`, `/api/brands`, `/api/conversations`) to extract customer names, brand labels, teammates, and assignment targets.
- **Smart Own-Message Suppression**:
  - Automatically suppresses notifications for replies and internal notes sent by the signed-in operator (`agent_id === currentAgentId`, matching `client_message_id`, or recent outgoing text cache).
  - Ignores automated AI response echoes (`sender_type === 'bot'`) and system logs while ensuring **customer messages inside AI/bot-driven chats (`handler === 'bot'`)** alert immediately.
  - Alerts on teammate replies, teammate notes, assignments (`📌 Assigned`), and AI-to-human handovers (`🙋 Needs Human`).
- **Always-On-Top Floating Corner Popup & Audio Chime**:
  - Frameless glassmorphic toast pinned via `screen-saver` Z-order so alerts stay visible over full-screen windows.
  - Auto-recovers renderer state and reuses a shared `AudioContext` + `assets/chime.wav`.
  - Hovering pauses auto-dismiss countdown.
- **Click-to-Open Conversation**: Clicking a corner toast or native Windows notification bypasses Windows foreground focus restrictions and navigates Gridfog directly to that specific `/inbox/:conversationId` thread across any active view or filter tab (`All`, `Unassigned`, `AI`, `Closed`).
- **24/7 Background Reliability**: Disables Chromium timer throttling (`backgroundThrottling: false`) and minimizes cleanly to the Windows System Tray.

---

## Downloads & Installation

Ready-to-run executables are published in **GitHub Releases**:

### Windows 10 / 11 (64-bit, Electron 35) — [v1.0.0](https://github.com/Bayijid/gridfog-desktop/releases/tag/v1.0.0)
1. **Portable Edition** (`Gridfog-Portable.exe`): Run directly with zero installation steps.
2. **Installer Edition** (`Gridfog-Setup.exe`): Assisted Windows installer with custom folder choice, shortcuts, and uninstaller.

### Windows 7 SP1+ (32-bit & 64-bit, Electron 22) — [v1.0.0-win7](https://github.com/Bayijid/gridfog-desktop/releases/tag/v1.0.0-win7)
1. **Windows 7 Portable** (`Gridfog-Win7-Portable.exe`): Single universal x86/x64 binary built specifically for Windows 7 (`win7` branch).
2. **Windows 7 Installer** (`Gridfog-Win7-Setup.exe`): Assisted Windows 7 installer supporting both 32-bit and 64-bit systems with full Add/Remove Programs uninstall support.

---

## Keyboard Shortcuts

| Shortcut | Scope | Action |
| :--- | :--- | :--- |
| `Ctrl + T` | App Focus | Trigger a local test notification popup & chime |
| `Ctrl + Shift + T` | **Global** (Windows-wide) | Test notification & audio chime even while minimized |
| `Ctrl + U` | App Focus | Change Gridfog target Web URL (for custom domains) |
| `Ctrl + R` | App Focus | Reload Gridfog workspace |
| `Ctrl + Q` | App Focus | Fully quit background process & system tray |

---

## Build From Source

```bash
# 1. Install dependencies
npm install

# 2. Generate chime audio and desktop icons (if assets need rebuilding)
node assets/generate-chime.js

# 3. Run in development mode
npm start

# 4. Build Portable & NSIS Installer into dist/
npm run build
```

---

## Project Structure

```text
gridfog-desktop/
├── main.js                # Electron main process, tray, menus, popup manager & single-instance lock
├── preload.js             # Pusher/Reverb WebSocket + fetch interceptor, own-message filter & router bridge
├── popup.html             # Always-on-top corner notification card + shared Web Audio chime
├── change-url.html        # Custom instance URL dialog
├── package.json           # Electron 35 + electron-builder config (Portable & NSIS x64)
├── LICENSE                # MIT License
└── assets/
    ├── favicon.svg        # Official Gridfog vector icon
    ├── icon.ico           # Windows multi-resolution executable icon
    ├── icon.png           # Application icon (256x256 PNG)
    ├── tray.png           # System tray & popup badge icon (32x32 PNG)
    ├── chime.wav          # Synthesized dual-tone alert audio
    └── generate-chime.js  # Node generator for chime.wav
```

---

## License

Licensed under the [MIT License](LICENSE) — Copyright © 2026 Bayijid.

---

## More Works

- [AnyChat Desktop](https://github.com/Dsx7/AnyChatDesktop) — Windows desktop client for AnyChat with real-time WebSocket notifications, audio chimes, and sender filtering.
