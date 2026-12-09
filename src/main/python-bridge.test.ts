// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The backend speaks JSON lines over stdout, and stdout arrives in arbitrary
 * chunks: a single response can be split across reads, and several responses
 * can arrive in one read. `processBuffer` now scans only the new chunk for the
 * last newline instead of re-splitting the whole accumulated buffer, so these
 * tests pin the observable behaviour of that optimization.
 */

type Handler = (arg: unknown) => void;

const h = vi.hoisted(() => {
  const handlers = new Map<string, Handler[]>();
  const add = (key: string, cb: Handler) => {
    const list = handlers.get(key) ?? [];
    list.push(cb);
    handlers.set(key, list);
  };
  const fake = {
    stdout: { on: (event: string, cb: Handler) => add(`stdout:${event}`, cb) },
    stderr: { on: (event: string, cb: Handler) => add(`stderr:${event}`, cb) },
    stdin: { write: vi.fn() },
    on: (event: string, cb: Handler) => add(`proc:${event}`, cb),
    kill: vi.fn(),
  };
  return { handlers, fake, spawnMock: vi.fn(() => fake) };
});

const { handlers, spawnMock } = h;

vi.mock("electron", () => ({ app: { isPackaged: false, getAppPath: () => "C:/app" } }));
vi.mock("electron-log", () => ({ default: { info: vi.fn(), error: vi.fn() } }));
vi.mock("node:child_process", () => ({ spawn: h.spawnMock }));
vi.mock("./playercards", () => ({ animatedCardDir: () => "C:/cards" }));
vi.mock("./env-secret", () => ({ sealedEnv: () => ({ HENRIKDEV_API_KEY: "test" }) }));

import { PythonBridge } from "./python-bridge";

function emit(channel: string, text: string): void {
  for (const cb of handlers.get(channel) ?? []) cb(Buffer.from(text));
}

describe("PythonBridge stdout parsing", () => {
  let bridge: PythonBridge;

  beforeEach(() => {
    handlers.clear();
    spawnMock.mockClear();
    bridge = new PythonBridge();
    bridge.start();
  });

  afterEach(() => {
    bridge.stop();
  });

  it("parses a JSON event split across two stdout chunks", () => {
    const events: Array<[string, unknown]> = [];
    bridge.onEvent((event, params) => events.push([event, params]));

    emit("stdout:data", '{"event":"backend_ready","para');
    expect(events).toEqual([]);

    emit("stdout:data", 'ms":{"ok":true}}\n');
    expect(events).toEqual([["backend_ready", { ok: true }]]);
  });

  it("parses several lines from one chunk and ignores blank lines", () => {
    const events: Array<[string, unknown]> = [];
    bridge.onEvent((event, params) => events.push([event, params]));

    emit("stdout:data", '\n{"event":"a","params":1}\n{"event":"b","params":2}\n');

    expect(events).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
  });

  it("keeps a partial line buffered without warning until its newline arrives", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const events: Array<[string, unknown]> = [];
    bridge.onEvent((event, params) => events.push([event, params]));

    emit("stdout:data", '{"event":"one","params":1}');
    expect(events).toEqual([]);
    expect(warn).not.toHaveBeenCalled();

    emit("stdout:data", "\n");
    expect(events).toEqual([["one", 1]]);
    warn.mockRestore();
  });

  it("warns on an unparseable line without dropping the next one", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const events: Array<[string, unknown]> = [];
    bridge.onEvent((event, params) => events.push([event, params]));

    emit("stdout:data", "not json\n");
    emit("stdout:data", '{"event":"ok","params":3}\n');

    expect(warn).toHaveBeenCalled();
    expect(events).toEqual([["ok", 3]]);
    warn.mockRestore();
  });
});
