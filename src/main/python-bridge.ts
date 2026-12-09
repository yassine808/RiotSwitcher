import { ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { app } from "electron";
import log from "electron-log";
import { animatedCardDir } from "./playercards";
import { sealedEnv } from "./env-secret";
/**
 * Spawns the Python backend as a child process and communicates via
 * JSON-line protocol over stdin/stdout.
 *
 * Request:  {"id":1,"method":"get_profiles","params":{}}\n
 * Response: {"id":1,"result":{...}}\n
 * Event:    {"event":"valorant_data_updated","params":{...}}\n
 */

/**
 * API key for the Python backend, in priority order:
 *   1. an unsealed .env next to the app (dev builds, and users who bring their own key),
 *   2. the .env sealed into the build by build/embed-env.mjs.
 * The key is only ever passed through the child process environment.
 */
function loadEnvKey(): string {
  try {
    const envPath = join(app.isPackaged ? process.resourcesPath : app.getAppPath(), ".env");
    const content = readFileSync(envPath, "utf-8");
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      if (trimmed.startsWith("HENRIKDEV_API_KEY=")) {
        return trimmed
          .slice("HENRIKDEV_API_KEY=".length)
          .trim()
          .replace(/^["']|["']$/g, "");
      }
    }
  } catch {
    // .env not found — fall through to the key sealed into the build
  }
  return sealedEnv().HENRIKDEV_API_KEY?.trim() ?? "";
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

let nextId = 1;

export class PythonBridge extends EventEmitter {
  private process: ChildProcess | null = null;
  private buffer = "";
  private readonly pending = new Map<number, PendingCall>();
  private readonly callTimeout = 30_000;

  start(): void {
    // In dev, the source backend lives at <projectRoot>/src/backend/main.py and
    // runs via the system Python with the --dev flag (project-local data dir).
    // In a packaged app, spawn the PyInstaller-bundled executable from the
    // resources/python folder (no --dev flag => C:\ProgramData\RiotSwitcher).
    let command: string;
    let args: string[];

    if (app.isPackaged) {
      command = join(process.resourcesPath, "python", "main.exe");
      args = [];
    } else {
      const appPath = app.getAppPath();
      const candidate = join(appPath, "src/backend/main.py");
      const scriptPath = process.env.RIOTSWITCHER_BACKEND ? process.env.RIOTSWITCHER_BACKEND : candidate;

      command = "python";
      args = [scriptPath];
      if (!process.env.RIOTSWITCHER_BACKEND) {
        // Passing --dev tells the backend to use the project-local data dir.
        args.push("--dev");
      }
    }

    this.process = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      // The backend is a console-subsystem exe; without this Windows opens a
      // short-lived console window on top of the app at every start.
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONUTF8: "1",
        HENRIKDEV_API_KEY: loadEnvKey(),
        // Lets the backend seed a new profile with a random animated card.
        RIOTSWITCHER_ANIMATED_CARDS_DIR: animatedCardDir(),
      },
    });

    this.process.stdout?.on("data", (chunk: Buffer) => {
      this.processBuffer(chunk.toString());
    });

    this.process.stderr?.on("data", (chunk: Buffer) => {
      const msg = chunk.toString().trim();
      // The backend uses stderr for diagnostics (the launch watchdog's attempts
      // in particular). Keep them in main.log: in a packaged build the console
      // is not visible, and a silent no-op is exactly what made the last
      // "app only opens Riot Client" report unverifiable.
      if (msg) log.info(`[python] ${msg}`);
    });

    this.process.on("exit", (code) => {
      console.log(`[python] exited with code ${code}`);
      this.process = null;
      for (const [, pending] of this.pending) {
        clearTimeout(pending.timeout);
        pending.reject(new Error(`Python backend exited with code ${code}`));
      }
      this.pending.clear();
    });

    this.process.on("error", (err) => {
      console.error("[python] spawn error:", err.message);
    });
  }

  stop(): void {
    if (this.process) {
      this.process.kill();
      this.process = null;
    }
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timeout);
      pending.reject(new Error("Python backend stopped"));
    }
    this.pending.clear();
  }

  onEvent(callback: (event: string, params: unknown) => void): void {
    this.on("event", callback);
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    return new Promise((resolve, reject) => {
      // Defence in depth for the contextIsolation boundary. Today the reachable
      // set is already narrowed by the hardcoded preload surface, but if that
      // boundary is ever bypassed the renderer must not be able to name an
      // arbitrary property. Validating the *shape* rather than enumerating the
      // handlers means a newly added backend method keeps working.
      if (!/^[a-z][a-z0-9_]{0,63}$/.test(method)) {
        reject(new Error(`Rejected malformed backend method '${method}'`));
        return;
      }
      if (!this.process?.stdin) {
        reject(new Error("Python backend not running"));
        return;
      }

      const id = nextId++;
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Call '${method}' timed out after ${this.callTimeout}ms`));
      }, this.callTimeout);

      this.pending.set(id, { resolve, reject, timeout });

      const message = JSON.stringify({ id, method, params }) + "\n";
      try {
        this.process.stdin.write(message);
      } catch (err) {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(new Error(`Failed to send '${method}': ${err}`));
        return;
      }
    });
  }

  private processBuffer(chunk: string): void {
    // Complete lines are consumed on every call, so the buffer never holds a
    // newline between calls: only the new chunk can add one. Scanning just the
    // chunk keeps a large JSON payload linear instead of rescanning the partial
    // line from the start on every data event.
    const chunkStart = this.buffer.length;
    this.buffer += chunk;
    const newlineInChunk = chunk.lastIndexOf("\n");
    if (newlineInChunk === -1) return;

    const lineEnd = chunkStart + newlineInChunk;
    const complete = this.buffer.slice(0, lineEnd);
    this.buffer = this.buffer.slice(lineEnd + 1);

    for (const line of complete.split("\n")) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);

        if ("id" in parsed && this.pending.has(parsed.id)) {
          const pending = this.pending.get(parsed.id)!;
          this.pending.delete(parsed.id);
          clearTimeout(pending.timeout);

          if (parsed.error) {
            pending.reject(new Error(parsed.error));
          } else {
            pending.resolve(parsed.result);
          }
        } else if ("event" in parsed) {
          this.emit("event", parsed.event, parsed.params);
        }
      } catch {
        console.warn("[python] unparseable line:", line);
      }
    }
  }
}
