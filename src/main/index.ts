import { app, BrowserWindow, clipboard, ipcMain, IpcMainInvokeEvent, session, shell } from "electron";
import log from "electron-log";
import { PythonBridge } from "./python-bridge";
import { appIconPath, createAppTray } from "./tray";
import { createAppWindow, AppWindow } from "./window";
import { initAutoUpdater, checkForUpdates, downloadUpdate, quitAndInstall, setUpdateWindow } from "./updater";
import {
  checkPortableUpdates,
  downloadPortableUpdate,
  initPortableUpdater,
  isPortableBuild,
  quitAndInstallPortable,
} from "./portableUpdate";
import { registerCardScheme, handleCardProtocol, listAnimatedCards, animatedCardDir } from "./playercards";
import { createProfileShortcut, launchProfileFromArgv } from "./shortcuts";
import { closeAfterLaunchEnabled, createCloseAfterLaunch, isCompletedLaunch } from "./launchClose";

// Bound the on-disk log. electron-log rotates the current file to `<name>.old.log`
// once it passes this size, so a long-running install cannot grow it forever.
log.transports.file.maxSize = 5 * 1024 * 1024;

let python: PythonBridge | null = null;
let appWindow: AppWindow | null = null;
// Set from `--profile`, which a desktop shortcut passes on start-up. Held until
// the backend reports it is ready, then sent once.
let pendingProfileLaunch = launchProfileFromArgv(process.argv);

// CloseAfterLaunch: the app exits once the backend's product watchdog no longer
// needs the process. It never hides to the tray; the switch means quit.
const closeAfterLaunch = createCloseAfterLaunch({
  // Deferred: the reply to `launch_profile` must reach the renderer before the
  // app starts tearing itself down.
  quit: () => setImmediate(() => app.quit()),
});

// Without a handler a rejection (e.g. a failed window load) is swallowed and
// the app sits invisible with no trace of why. Log it instead.
process.on("unhandledRejection", (reason) => {
  log.error("Unhandled rejection:", reason);
});

registerCardScheme();

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  setup();
}

function launchProfile(name: string): void {
  const profile = name.trim();
  if (!profile || !python) return;
  closeAfterLaunch.reset();
  void python
    .call("launch_profile", { name: profile })
    .then(maybeCloseAfterLaunch)
    .catch((err) => {
      console.error(`[launcher] could not launch '${profile}':`, err);
    });
}

async function maybeCloseAfterLaunch(result: unknown): Promise<void> {
  if (!isCompletedLaunch(result)) return;
  try {
    if (closeAfterLaunchEnabled(await python?.call("get_config"))) closeAfterLaunch.arm();
  } catch (err) {
    // A settings read must never break a launch; the window just stays open.
    log.warn("[launcher] could not read CloseAfterLaunch:", err);
  }
}

function setup(): void {
  app.on("second-instance", (_event, argv) => {
    if (appWindow) {
      appWindow.win.show();
      appWindow.win.focus();
    } else {
      // Start-up did not finish (no appWindow yet). Still surface whatever
      // window exists so a second click is never a silent no-op.
      const existing = BrowserWindow.getAllWindows().find((win) => !win.isDestroyed());
      existing?.show();
      existing?.focus();
    }
    // A shortcut clicked while the app is already open reuses this instance.
    const profile = launchProfileFromArgv(argv);
    if (profile) launchProfile(profile);
  });

  app
    .whenReady()
    .then(async () => {
      // Keep the Windows taskbar button on the RiotSwitcher identity instead of
      // inheriting Electron's default icon/AppUserModelID.
      if (process.platform === "win32") app.setAppUserModelId("com.riotswitcher.app");
      // The app needs no browser permission (camera, microphone, notifications,
      // clipboard read...). Deny every request from the renderer, so a bug or a
      // compromised renderer cannot turn an Electron default into a capability.
      session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      session.defaultSession.setPermissionCheckHandler(() => false);
      python = new PythonBridge();
      // Register before start(): backend_ready can arrive on the first stdout
      // chunk, and the pending profile must not be dropped.
      python.onEvent((event) => {
        if (event !== "backend_ready" || !pendingProfileLaunch) return;
        const profile = pendingProfileLaunch;
        pendingProfileLaunch = "";
        launchProfile(profile);
      });
      // The product watchdog has let go of the launch; CloseAfterLaunch may exit.
      python.onEvent((event) => {
        if (event === "launch_armed") closeAfterLaunch.launchArmed();
      });
      python.start();

      handleCardProtocol();
      // One line so a support report can answer "are the cards even in the
      // build?" without guessing: the packaged exe ships them under resources.
      log.info(`Animated cards: ${listAnimatedCards().length} in ${animatedCardDir()}`);
      setupIpc();

      appWindow = await createAppWindow(python, {
        onCloseToTray: () => {
          /* window stays alive; user opens from tray */
        },
      });

      setUpdateWindow(appWindow.win);
      if (isPortableBuild()) {
        // A portable copy runs from a temporary extraction and has no installer
        // to hand the update to, so it replaces its own exe instead.
        initPortableUpdater(appWindow.win);
      } else {
        initAutoUpdater();
      }

      createAppTray(appIconPath(), {
        onShow: () => {
          if (appWindow) {
            appWindow.win.show();
            appWindow.win.focus();
          }
        },
        onQuit: () => {
          // The window's close handler intercepts "close to tray"; clear that
          // first or app.quit() is cancelled and the process stays alive with no
          // window (the "exiting null" bug).
          appWindow?.permitClose();
          app.quit();
        },
      });

      app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          createAppWindow(python!, { onCloseToTray: () => undefined })
            .then((w) => (appWindow = w))
            .catch((err) => log.error("Failed to recreate the app window:", err));
        }
      });
    })
    .catch((err) => log.error("Startup failed:", err));

  app.on("window-all-closed", () => {
    python?.stop();
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", () => {
    // Covers every quit path (tray, OS shutdown, installer) not just the tray
    // item, so a close-to-tray window can never block the exit.
    closeAfterLaunch.cancel();
    appWindow?.permitClose();
    python?.stop();
  });
}

function setupIpc(): void {
  // Window controls must act on whichever window sent them — the settings and
  // agent-map windows share this title bar but are not `appWindow`.
  const senderWindow = (event: IpcMainInvokeEvent) =>
    BrowserWindow.fromWebContents(event.sender) ?? appWindow?.win ?? null;

  // The tray behaviour lives in the window's close handlers, but the setting
  // itself is written through the backend. Mirror those writes immediately so
  // the X button follows a toggle without an app restart.
  const syncTrayBehavior = (method: string, params: Record<string, unknown>): void => {
    if (!appWindow) return;
    const apply = (key: unknown, value: unknown) => {
      if (key === "CloseToTray" || key === "MinimizeToTray") {
        appWindow?.updateTrayBehavior(key, Boolean(value));
      }
    };
    if (method === "set_config") {
      apply(params.key, params.value);
    } else if (method === "set_config_many" && params.items && typeof params.items === "object") {
      for (const [key, value] of Object.entries(params.items as Record<string, unknown>)) apply(key, value);
    }
  };

  ipcMain.handle("window:minimize", (event) => senderWindow(event)?.minimize());
  ipcMain.handle("window:close", (event) => senderWindow(event)?.close());
  ipcMain.handle("window:toggleMaximize", (event) => {
    const win = senderWindow(event);
    if (!win) return;
    if (win.isMaximized()) {
      win.unmaximize();
    } else {
      win.maximize();
    }
  });

  ipcMain.handle("app:version", () => app.getVersion());
  // Both updaters emit the same update:status events, so the renderer does not
  // need to know which build it is talking to.
  ipcMain.handle("update:check", () => (isPortableBuild() ? checkPortableUpdates() : checkForUpdates()));
  ipcMain.handle("update:download", () => (isPortableBuild() ? downloadPortableUpdate() : downloadUpdate()));
  ipcMain.handle("update:install", () => (isPortableBuild() ? quitAndInstallPortable() : quitAndInstall()));

  ipcMain.handle("profile:createShortcut", (_event, name: unknown) =>
    createProfileShortcut(typeof name === "string" ? name : ""),
  );

  // "Support the project" opens the project's sponsorship page in the user's
  // real browser. Only the project's own GitHub pages are accepted, so a
  // compromised renderer cannot use this as a generic https launcher.
  ipcMain.handle("shell:openExternal", async (_event, url: unknown) => {
    const target = typeof url === "string" ? url : "";
    let parsed: URL;
    try {
      parsed = new URL(target);
    } catch {
      throw new Error("Invalid URL");
    }
    const path = parsed.pathname.endsWith("/") ? parsed.pathname.slice(0, -1) : parsed.pathname;
    const onProjectGithub =
      parsed.protocol === "https:" &&
      parsed.hostname === "github.com" &&
      (path === "/sponsors/yassine808" || path.startsWith("/yassine808/"));
    if (!onProjectGithub) {
      throw new Error("Only the project's GitHub pages can be opened");
    }
    await shell.openExternal(parsed.toString());
  });

  // Animated player cards live on disk, next to the app.
  ipcMain.handle("cards:animated", () => listAnimatedCards());

  // Copying a username goes through the main process on purpose: every web
  // permission is denied above, which also rejects navigator.clipboard.writeText
  // ("Write permission denied"), so the renderer button could never copy.
  ipcMain.handle("clipboard:writeText", async (_event, text: unknown) => {
    if (typeof text !== "string" || text.length === 0) {
      throw new Error("Nothing to copy");
    }
    await clipboard.writeText(text);
  });

  ipcMain.handle("python:call", async (_event, method: string, params: Record<string, unknown> = {}) => {
    if (!python) throw new Error("Python backend not running");
    if (method === "launch_profile") closeAfterLaunch.reset();
    const result = await python.call(method, params);
    syncTrayBehavior(method, params);
    if (method === "launch_profile") void maybeCloseAfterLaunch(result);
    return result;
  });

  python?.onEvent((event: string, params: unknown) => {
    BrowserWindow.getAllWindows().forEach((win) => win.webContents.send("python:event", { event, params }));
  });
}
