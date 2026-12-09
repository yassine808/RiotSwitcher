import { BrowserWindow } from "electron";
import { join } from "node:path";
import log from "electron-log";
import { PythonBridge } from "./python-bridge";

interface WindowCallbacks {
  onCloseToTray: (type: "close" | "minimize") => void;
}

export interface AppWindow {
  win: BrowserWindow;
  requestClose: () => void;
  /** Let an app-level quit through the close-to-tray interceptor. */
  permitClose: () => void;
  /** Apply a tray setting without restarting the app. */
  updateTrayBehavior: (key: "CloseToTray" | "MinimizeToTray", value: boolean) => void;
}

// The lobby card stack is fixed-size in CSS: title bar 40 + page top 16 +
// toolbar 32 + divider 13 (12 padding + 1 border) + gap 16 + slot top 4 +
// card 552.24 (472 × --lobby-k 1.17) + button margin 16 + button 56 +
// bottom padding 40 ≈ 785. That is the full height of one row of cards, so a
// window at the minimum shows one row without scrolling and never crops START;
// a second row is what brings the scrollbar back.
const MIN_WINDOW_HEIGHT = 788;

// Four cards at the default 1.17 scale need 4 × 217.62 + 3 × 32 + 72 ≈ 1038px
// of content. The Windows resize border adds ~16px, so this minimum keeps four
// profiles on one row instead of wrapping the fourth to a second row. The
// width above this floor is free: widening only adds empty space/reflows.
const MIN_WINDOW_WIDTH = 1060;

// A stalled page load (slow GPU init, blocked renderer) can keep the window
// hidden forever, because neither `ready-to-show` nor the post-load show runs.
// The app would then look like it never launched while still holding the
// single-instance lock. Force it visible after this long.
const SHOW_FALLBACK_MS = 5000;

async function readTrayConfig(python: PythonBridge): Promise<{ closeToTray: boolean; minimizeToTray: boolean }> {
  try {
    const cfg = (await python.call("get_config")) as Record<string, unknown> | null;
    return {
      closeToTray: Boolean(cfg?.CloseToTray ?? true),
      minimizeToTray: Boolean(cfg?.MinimizeToTray ?? false),
    };
  } catch {
    return { closeToTray: true, minimizeToTray: false };
  }
}

export async function createAppWindow(python: PythonBridge, callbacks: WindowCallbacks): Promise<AppWindow> {
  const win = new BrowserWindow({
    width: 1100,
    height: 790,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    icon: join(__dirname, "../../build/icon.png"),
    frame: false,
    backgroundColor: "#0f0f12",
    show: false,
    webPreferences: {
      preload: join(__dirname, "../preload/preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      // No editable text in the app; skipping the spellchecker avoids loading
      // the dictionary into the renderer process.
      spellcheck: false,
    },
  });

  // The renderer is a local app shell. It must never navigate away from its own
  // page or open a second Electron window because of remote content.
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-attach-webview", (event) => event.preventDefault());
  win.webContents.on("will-navigate", (event, target) => {
    const current = win.webContents.getURL();
    const devUrl = process.env.ELECTRON_RENDERER_URL;
    let devOrigin = "";
    let targetOrigin = "";
    try {
      devOrigin = devUrl ? new URL(devUrl).origin : "";
      targetOrigin = new URL(target).origin;
    } catch {
      // A malformed target cannot match an allowed origin.
    }
    if (target === current || (devOrigin !== "" && targetOrigin === devOrigin)) return;
    event.preventDefault();
    log.warn("Blocked renderer navigation to", target);
  });

  // Attach before loading: with a warm renderer the event can fire before an
  // `await loadURL` resolves, and a late listener would keep the window hidden.
  const reveal = (): void => {
    if (!win.isDestroyed() && !win.isVisible()) win.show();
  };
  const showFallback = setTimeout(reveal, SHOW_FALLBACK_MS);
  showFallback.unref?.();
  win.once("ready-to-show", () => {
    clearTimeout(showFallback);
    reveal();
  });

  // Tray behaviour defaults match `readTrayConfig`'s fallback. The listeners are
  // attached before the config read on purpose: the backend can take seconds to
  // answer `get_config`, and an X pressed in that gap used to fall through to the
  // default close and quit the app instead of hiding it.
  const trayConfig = { closeToTray: true, minimizeToTray: false };
  let allowClose = false;

  // Intercept window close: hide to tray if enabled.
  win.on("close", (event) => {
    if (allowClose) return;
    if (trayConfig.closeToTray) {
      // Keep the process alive but actually take the window off screen. The
      // old code only preventDefault()ed, so the X button looked dead.
      event.preventDefault();
      win.hide();
      callbacks.onCloseToTray("close");
    }
  });

  // Intercept minimize: hide to tray if enabled.
  win.on("minimize", () => {
    if (trayConfig.minimizeToTray) {
      win.hide();
      callbacks.onCloseToTray("minimize");
    }
  });

  win.on("closed", () => {
    allowClose = true;
  });

  const requestClose = () => {
    allowClose = true;
    win.close();
  };

  // Tray "Exit" / app.quit() also fires the window's close event. Without this
  // the close-to-tray handler would preventDefault() and swallow the quit, so
  // the app stayed alive with no window and no way back.
  const permitClose = () => {
    allowClose = true;
  };

  // Settings are saved through the Python backend, but the close handlers run
  // in the main process. Without this the new value only took effect after a
  // restart, so turning "Close to Tray" off still made the X button hide.
  const updateTrayBehavior = (key: "CloseToTray" | "MinimizeToTray", value: boolean) => {
    if (key === "CloseToTray") trayConfig.closeToTray = value;
    else trayConfig.minimizeToTray = value;
  };

  // Ask the backend now so this round trip runs alongside the page load
  // instead of after it. The answer is still applied at the same point below,
  // after the close/minimize listeners exist and the window is revealed.
  const trayConfigPromise = readTrayConfig(python);

  // A rejected load must not abort the rest of start-up: the window is already
  // created, so show it and let the renderer report the failure in its own UI.
  try {
    if (process.env.ELECTRON_RENDERER_URL) {
      await win.loadURL(process.env.ELECTRON_RENDERER_URL);
    } else {
      await win.loadFile(join(__dirname, "../renderer/index.html"));
    }
  } catch (err) {
    log.error("Renderer failed to load:", err);
  }

  clearTimeout(showFallback);
  reveal();

  const storedTrayConfig = await trayConfigPromise;
  trayConfig.closeToTray = storedTrayConfig.closeToTray;
  trayConfig.minimizeToTray = storedTrayConfig.minimizeToTray;

  return { win, requestClose, permitClose, updateTrayBehavior };
}
