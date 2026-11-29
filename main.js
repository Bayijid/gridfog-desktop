const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  Notification,
  screen,
  shell,
  session,
  globalShortcut
} = require('electron');
const path = require('path');
const fs = require('fs');

// 0. High-reliability Chromium background & audio switches
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Ensure single instance
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

// Windows App User Model ID for native notifications
const APP_ID = 'com.gridfog.desktop';
app.setAppUserModelId(APP_ID);

const DEFAULT_URL = 'https://chat.gridfog.com/';
const SESSION_PARTITION = 'persist:gridfog';

let mainWindow = null;
let popupWindow = null;
let tray = null;
let changeUrlWindow = null;
let lastBalloonChatInfo = null;

// Config path
const configPath = path.join(app.getPath('userData'), 'gridfog-config.json');

// Default config
let config = {
  url: DEFAULT_URL,
  soundEnabled: true,
  popupEnabled: true,
  nativeToastEnabled: true,
  minimizeToTray: true
};

// Load config
try {
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, 'utf8');
    config = { ...config, ...JSON.parse(raw) };
  }
} catch (e) {
  console.error('Error loading config:', e);
}

function saveConfig() {
  try {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  } catch (e) {
    console.error('Error saving config:', e);
  }
}

// Calculate bottom-right corner position dynamically based on active display
function getCornerPosition(width = 390, height = 118) {
  try {
    const cursorPoint = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursorPoint) || screen.getPrimaryDisplay();
    const { workArea } = display;
    const x = workArea.x + workArea.width - width - 20;
    const y = workArea.y + workArea.height - height - 20;
    return { x, y };
  } catch (e) {
    return { x: 50, y: 50 };
  }
}

// Fail-safe Toast Window Manager: auto-recovers if crashed or destroyed
function ensurePopupWindow(callback) {
  if (
    popupWindow &&
    !popupWindow.isDestroyed() &&
    !popupWindow.webContents.isCrashed()
  ) {
    if (popupWindow.webContents.isLoading()) {
      popupWindow.webContents.once('did-finish-load', () => {
        if (popupWindow && !popupWindow.isDestroyed()) callback(popupWindow);
      });
    } else {
      callback(popupWindow);
    }
    return;
  }

  if (popupWindow) {
    try {
      popupWindow.destroy();
    } catch (e) {}
    popupWindow = null;
  }

  const { x, y } = getCornerPosition(390, 118);

  popupWindow = new BrowserWindow({
    width: 390,
    height: 118,
    x,
    y,
    frame: false,
    transparent: true,
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    show: false,
    focusable: true,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required'
    }
  });

  popupWindow.setAlwaysOnTop(true, 'screen-saver');

  popupWindow.webContents.on('render-process-gone', (event, details) => {
    console.error('[Popup] Renderer process terminated:', details);
    try {
      popupWindow.destroy();
    } catch (e) {}
    popupWindow = null;
  });

  popupWindow.webContents.on('crashed', () => {
    console.error('[Popup] Renderer crashed');
    try {
      popupWindow.destroy();
    } catch (e) {}
    popupWindow = null;
  });

  popupWindow.on('closed', () => {
    popupWindow = null;
  });

  popupWindow
    .loadFile(path.join(__dirname, 'popup.html'))
    .then(() => {
      if (popupWindow && !popupWindow.isDestroyed()) {
        callback(popupWindow);
      }
    })
    .catch((err) => {
      console.error('[Popup] Failed to load popup.html:', err);
    });
}

function showPopupToast({ title, body, icon, isTeammate, isAssigned, isBotChat, brandName, chatInfo }) {
  if (!config.popupEnabled) return;

  ensurePopupWindow((win) => {
    try {
      const { x, y } = getCornerPosition(390, 118);
      win.setPosition(x, y);
      win.setAlwaysOnTop(true, 'screen-saver');
      win.moveTop();

      win.webContents.send('show-toast', {
        title,
        body,
        icon,
        isTeammate: !!isTeammate,
        isAssigned: !!isAssigned,
        isBotChat: !!isBotChat,
        brandName: brandName || '',
        chatInfo: chatInfo || null,
        playSound: config.soundEnabled
      });

      win.showInactive();
      win.moveTop();
    } catch (e) {
      console.error('[Popup] Error displaying toast:', e);
    }
  });
}

function isSameAppHost(targetUrl) {
  try {
    const parsedTarget = new URL(targetUrl);
    const parsedConfig = new URL(config.url);
    return (
      parsedTarget.hostname === parsedConfig.hostname ||
      parsedTarget.hostname === 'chat.gridfog.com' ||
      parsedTarget.hostname.endsWith('.gridfog.com')
    );
  } catch (e) {
    return false;
  }
}

async function signOutAndResetSession() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.webContents.send('trigger-logout');
    } catch (e) {}
  }
  try {
    const ses = session.fromPartition(SESSION_PARTITION);
    await ses.clearStorageData();
  } catch (e) {
    console.error('Error clearing session storage:', e);
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    const base = new URL(config.url);
    base.pathname = '/login';
    base.search = '';
    mainWindow.loadURL(base.toString()).catch(() => {
      mainWindow.loadURL(config.url);
    });
    restoreMainWindow();
  }
}

function createMainWindow() {
  const iconPath = path.join(__dirname, 'assets', 'icon.png');

  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 820,
    minHeight: 600,
    title: 'Gridfog Desktop',
    backgroundColor: '#fcf9f6',
    icon: iconPath,
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
      backgroundThrottling: false,
      partition: SESSION_PARTITION
    }
  });

  const userAgent =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36';
  mainWindow.webContents.setUserAgent(userAgent);

  // Polyfill Tailwind v4 CSS rules that lack color-mix() in Chromium 108 (Windows 7)
  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow.webContents
      .insertCSS(
        '@supports not (color: color-mix(in lab, red, red)) { ' +
          '.formatted-text code { background: rgba(27, 14, 8, 0.12) !important; padding: 0.1em 0.35em; } ' +
          '.formatted-text hr { border-top-color: rgba(27, 14, 8, 0.25) !important; } ' +
          '}'
      )
      .catch(() => {});
  });

  const ses = session.fromPartition(SESSION_PARTITION);
  ses.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(true);
  });
  ses.setPermissionCheckHandler(() => true);

  mainWindow.loadURL(config.url).catch((err) => {
    console.error('Failed to load URL:', err);
  });

  mainWindow.on('focus', () => {
    mainWindow.flashFrame(false);
  });

  mainWindow.on('close', (event) => {
    if (config.minimizeToTray && !app.isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  // Open external links in the user's browser; keep Gridfog app routes inside
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSameAppHost(url)) {
      return { action: 'allow' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  buildAppMenu();
}

function buildAppMenu() {
  const template = [
    {
      label: '&File',
      submenu: [
        {
          label: 'Change Web Address / URL...',
          accelerator: 'CmdOrCtrl+U',
          click: () => openChangeUrlDialog()
        },
        {
          label: 'Sign Out / Switch Account',
          click: () => signOutAndResetSession()
        },
        { type: 'separator' },
        {
          label: 'E&xit Gridfog',
          accelerator: 'CmdOrCtrl+Q',
          click: () => {
            app.isQuitting = true;
            app.quit();
          }
        }
      ]
    },
    {
      label: '&Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: '&Notifications',
      submenu: [
        {
          label: 'Test Notification & Chime',
          accelerator: 'CmdOrCtrl+T',
          click: () => {
            triggerIncomingNotification({
              title: 'Gridfog Notification Test',
              body: 'Popups, Windows toasts, taskbar alerts, and audio chimes are active!',
              brandName: 'Gridfog'
            });
          }
        },
        {
          label: 'Test Customer Message',
          click: () => {
            triggerIncomingNotification({
              title: 'Daniel Okafor',
              body: 'Hi, my website has been down since I changed nameservers this morning.',
              brandName: 'Pro Cloudify',
              isTeammate: false
            });
          }
        },
        {
          label: 'Test AI / Bot-Driven Chat',
          click: () => {
            triggerIncomingNotification({
              title: 'Priya Nair',
              body: 'Where is my order #EC-20417? Need tracking details.',
              brandName: 'Ecomstore',
              isBotChat: true
            });
          }
        },
        {
          label: 'Test Chat Assignment Update',
          click: () => {
            triggerIncomingNotification({
              title: 'Assigned: Ayesha Siddiqua',
              body: 'Chat assigned to Nadia Islam',
              brandName: 'PageJar',
              isAssigned: true
            });
          }
        },
        {
          label: 'Test Teammate Reply',
          click: () => {
            triggerIncomingNotification({
              title: 'Rafi Ahmed -> Marco Bianchi',
              body: 'Rolled back the incompatible payment plugin for checkout.',
              brandName: 'WPHance',
              isTeammate: true
            });
          }
        },
        { type: 'separator' },
        {
          label: 'Floating Corner Popup (Always-On-Top)',
          type: 'checkbox',
          checked: config.popupEnabled,
          click: (item) => {
            config.popupEnabled = item.checked;
            saveConfig();
          }
        },
        {
          label: 'Notification Sound (Chime)',
          type: 'checkbox',
          checked: config.soundEnabled,
          click: (item) => {
            config.soundEnabled = item.checked;
            saveConfig();
          }
        },
        {
          label: 'Windows Native Toast Notification',
          type: 'checkbox',
          checked: config.nativeToastEnabled,
          click: (item) => {
            config.nativeToastEnabled = item.checked;
            saveConfig();
          }
        },
        {
          label: 'Minimize to System Tray on Close',
          type: 'checkbox',
          checked: config.minimizeToTray,
          click: (item) => {
            config.minimizeToTray = item.checked;
            saveConfig();
          }
        }
      ]
    },
    {
      label: '&View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: '&Help',
      submenu: [
        {
          label: 'API Documentation',
          click: () => {
            shell.openExternal('https://chat.gridfog.com/docs/');
          }
        },
        { type: 'separator' },
        {
          label: 'About Gridfog Desktop',
          click: () => {
            const { dialog } = require('electron');
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'About Gridfog Desktop',
              message: 'Gridfog Desktop Client v1.0.0 (Windows 7 Edition)',
              detail:
                'Smart Filter & Realtime Rules:\n' +
                '• Built on Electron 22 (Chromium 108) for Windows 7 SP1+ (x86/x64)\n' +
                '• Authorized user email & password login with persistent session\n' +
                '• Your own outgoing replies are suppressed automatically\n' +
                '• Customer messages (queue, assigned & AI bot chats) trigger alerts\n' +
                '• Teammate replies, notes & assignments trigger alerts\n' +
                '• Background throttling disabled for 24/7 Laravel Reverb reliability\n\n' +
                'Target URL: ' +
                config.url
            });
          }
        }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

function createTray() {
  const trayIcon = path.join(__dirname, 'assets', 'tray.png');
  tray = new Tray(trayIcon);
  tray.setToolTip('Gridfog Desktop (Monitoring Live Chats)');

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Open Gridfog Window',
      click: () => restoreMainWindow()
    },
    { type: 'separator' },
    {
      label: 'Test Notification & Chime',
      click: () => {
        triggerIncomingNotification({
          title: 'Gridfog Test Alert',
          body: 'Corner popup and audio chime are functioning normally!',
          brandName: 'Gridfog'
        });
      }
    },
    {
      label: 'Test Customer Message',
      click: () => {
        triggerIncomingNotification({
          title: 'Daniel Okafor',
          body: 'Hi, my website is down since I changed nameservers this morning.',
          brandName: 'Pro Cloudify',
          isTeammate: false
        });
      }
    },
    {
      label: 'Test AI / Bot-Driven Chat',
      click: () => {
        triggerIncomingNotification({
          title: 'Priya Nair',
          body: 'Where is my order #EC-20417?',
          brandName: 'Ecomstore',
          isBotChat: true
        });
      }
    },
    {
      label: 'Test Chat Assignment',
      click: () => {
        triggerIncomingNotification({
          title: 'Assigned: Ayesha Siddiqua',
          body: 'Chat assigned to Nadia Islam',
          brandName: 'PageJar',
          isAssigned: true
        });
      }
    },
    {
      label: 'Test Teammate Reply',
      click: () => {
        triggerIncomingNotification({
          title: 'Rafi Ahmed -> Marco Bianchi',
          body: 'Checkout rollback complete. Verified.',
          brandName: 'WPHance',
          isTeammate: true
        });
      }
    },
    { type: 'separator' },
    {
      label: 'Sign Out / Switch Account',
      click: () => signOutAndResetSession()
    },
    {
      label: 'Change URL...',
      click: () => openChangeUrlDialog()
    },
    {
      label: 'Reload App',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.reload();
      }
    },
    { type: 'separator' },
    {
      label: 'Quit Gridfog',
      click: () => {
        app.isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);

  tray.on('double-click', () => {
    restoreMainWindow();
  });

  tray.on('balloon-click', () => {
    if (lastBalloonChatInfo) {
      openAndSelectChat(lastBalloonChatInfo);
    } else {
      restoreMainWindow();
    }
  });
}

function restoreMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  try {
    app.focus({ steal: true });
  } catch (e) {}

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }

  // Windows Foreground Lockout Bypass: lift Z-order briefly so OS grants focus
  mainWindow.setAlwaysOnTop(true);
  mainWindow.moveTop();
  mainWindow.focus();

  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setAlwaysOnTop(false);
      mainWindow.focus();
    }
  }, 250);

  mainWindow.flashFrame(false);
}

function openAndSelectChat(chatInfo) {
  restoreMainWindow();
  if (mainWindow && !mainWindow.isDestroyed() && chatInfo) {
    mainWindow.webContents.send('open-selected-chat', chatInfo);
  }
}

function openChangeUrlDialog() {
  if (changeUrlWindow && !changeUrlWindow.isDestroyed()) {
    changeUrlWindow.focus();
    return;
  }

  changeUrlWindow = new BrowserWindow({
    width: 480,
    height: 265,
    title: 'Change Gridfog Web Address',
    backgroundColor: '#120805',
    parent: mainWindow,
    modal: true,
    resizable: false,
    minimizable: false,
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });

  changeUrlWindow.loadFile(path.join(__dirname, 'change-url.html'));
  changeUrlWindow.webContents.on('did-finish-load', () => {
    changeUrlWindow.webContents.send('init-url', config.url);
  });
}

function triggerIncomingNotification({
  title,
  body,
  icon,
  source,
  isTeammate,
  isAssigned,
  isBotChat,
  brandName,
  chatInfo
}) {
  console.log(
    `[Notification] [${source || 'Manual'}] [${
      isAssigned ? 'Assigned' : isTeammate ? 'Teammate' : isBotChat ? 'BotChat' : 'Customer'
    }] ${title}: ${body}`
  );

  const notifTitle = title || 'Customer';
  const notifBody = body || 'New message received';
  const notifIcon = icon || path.join(__dirname, 'assets', 'icon.png');

  // 1. Taskbar Flash
  try {
    if (mainWindow && !mainWindow.isFocused()) {
      mainWindow.flashFrame(true);
    }
  } catch (e) {}

  // 2. Always-on-top Floating Corner Popup
  try {
    showPopupToast({
      title: notifTitle,
      body: notifBody,
      icon: notifIcon,
      isTeammate,
      isAssigned,
      isBotChat,
      brandName,
      chatInfo
    });
  } catch (e) {
    console.error('Error showing popup toast:', e);
  }

  // 3. Windows Native Toast Notification (or Windows 7 Tray Balloon fallback when popup disabled)
  if (config.nativeToastEnabled) {
    if (Notification.isSupported()) {
      try {
        const nativeNotif = new Notification({
          title: brandName ? `${notifTitle} • ${brandName}` : notifTitle,
          body: notifBody,
          icon: path.join(__dirname, 'assets', 'icon.png'),
          silent: !config.soundEnabled
        });

        nativeNotif.on('click', () => {
          openAndSelectChat(chatInfo);
        });

        nativeNotif.show();
      } catch (e) {
        console.error('Error showing native notification:', e);
      }
    } else if (!config.popupEnabled && tray) {
      try {
        lastBalloonChatInfo = chatInfo || null;
        tray.displayBalloon({
          icon: path.join(__dirname, 'assets', 'icon.png'),
          title: brandName ? `${notifTitle} • ${brandName}` : notifTitle,
          content: notifBody,
          noSound: !config.soundEnabled
        });
      } catch (e) {
        console.error('Error showing Win7 tray balloon:', e);
      }
    }
  }
}

// IPC Handlers
ipcMain.on('incoming-notification', (event, data) => {
  triggerIncomingNotification(data);
});

ipcMain.on('open-chat', (event, chatInfo) => {
  openAndSelectChat(chatInfo);
  if (popupWindow && !popupWindow.isDestroyed()) {
    popupWindow.hide();
  }
});

ipcMain.on('open-app', () => {
  restoreMainWindow();
  if (popupWindow && !popupWindow.isDestroyed()) {
    popupWindow.hide();
  }
});

ipcMain.on('dismiss-popup', () => {
  if (popupWindow && !popupWindow.isDestroyed()) {
    popupWindow.hide();
  }
});

ipcMain.on('save-new-url', (event, newUrl) => {
  if (newUrl && newUrl !== config.url) {
    config.url = newUrl;
    saveConfig();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.loadURL(newUrl);
    }
  }
});

ipcMain.on('page-log', (event, msg) => {
  console.log('[Page Log]:', msg);
});

app.whenReady().then(() => {
  createMainWindow();
  ensurePopupWindow(() => {});
  createTray();

  try {
    globalShortcut.register('CommandOrControl+Shift+T', () => {
      triggerIncomingNotification({
        title: 'Gridfog Global Test',
        body: 'Global shortcut triggered! Popups and sound are functional.',
        brandName: 'Gridfog'
      });
    });
  } catch (e) {
    console.error('Could not register global shortcut:', e);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    } else {
      restoreMainWindow();
    }
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('second-instance', () => {
  restoreMainWindow();
});

app.on('before-quit', () => {
  app.isQuitting = true;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !config.minimizeToTray) {
    app.quit();
  }
});
