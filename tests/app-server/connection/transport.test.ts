import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type AppServerLaunchOptions,
  type AppServerTransportHandlers,
  StdioAppServerTransport,
} from "../../../src/app-server/connection/transport";

const spawnMock = vi.fn();

describe("StdioAppServerTransport", () => {
  beforeEach(() => {
    spawnMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("starts once, forwards stdout lines, and reports its running state", () => {
    const child = fakeChildProcess();
    spawnMock.mockReturnValue(child);
    const { handlers, instance } = transportInstance();

    instance.start();
    child.stdout.write("one line\n");

    expect(instance.isRunning()).toBe(true);
    expect(handlers.onLine).toHaveBeenCalledWith("one line");
    expect(() => instance.start()).toThrow("Codex app-server is already running.");
    expect(spawnMock).toHaveBeenCalledOnce();
  });

  it.each(["darwin", "linux"] as const)("exposes an absolute %s executable's directory to its runtime dependencies", (platform) => {
    vi.spyOn(process, "platform", "get").mockReturnValue(platform);
    vi.stubEnv("PATH", "/usr/bin:/bin");
    vi.stubEnv("CODEX_PANEL_TEST_ENV", "preserved");
    const child = fakeChildProcess();
    const codexPath = "/opt/homebrew/bin/codex";
    spawnMock.mockReturnValue(child);

    transportInstance(codexPath).instance.start();

    expect(spawnMock).toHaveBeenCalledWith(
      codexPath,
      ["app-server"],
      expect.objectContaining({
        cwd: "/vault",
        env: expect.objectContaining({
          CODEX_PANEL_TEST_ENV: "preserved",
          PATH: "/opt/homebrew/bin:/usr/bin:/bin",
        }),
      }),
    );
  });

  it("resolves the environment at each launch and leaves the running child unchanged", () => {
    let value = "first";
    const { instance } = transportInstance("codex", () => ({ PANEL_TEST_SECRET: value }));
    spawnMock.mockImplementation(fakeChildProcess);
    instance.start();
    value = "second";
    expect(spawnMock.mock.calls[0]?.[2].env.PANEL_TEST_SECRET).toBe("first");
    instance.stop();
    instance.start();
    expect(spawnMock.mock.calls.at(-1)?.[2].env.PANEL_TEST_SECRET).toBe("second");
    expect(spawnMock.mock.calls.at(-1)?.[1]).toEqual(["app-server"]);
    expect(process.env["PANEL_TEST_SECRET"]).toBeUndefined();
    instance.stop();
  });

  it("serializes outbound messages and reports asynchronous write failures", () => {
    const child = fakeChildProcess();
    spawnMock.mockReturnValue(child);
    const { handlers, instance } = transportInstance();
    instance.start();

    instance.send({ method: "initialized" });
    const [line, callback] = child.stdin.write.mock.calls[0] ?? [];
    expect(line).toBe('{"method":"initialized"}\n');

    const error = new Error("write failed");
    callback(error);
    expect(handlers.onError).toHaveBeenCalledWith(error);
  });

  it.each([
    ["before start", (child: FakeChildProcess) => void child],
    ["after kill", (child: FakeChildProcess) => Object.assign(child, { killed: true })],
    ["with destroyed stdin", (child: FakeChildProcess) => Object.assign(child.stdin, { destroyed: true })],
    ["with non-writable stdin", (child: FakeChildProcess) => Object.assign(child.stdin, { writable: false })],
  ])("rejects sends %s", (_label, arrange) => {
    const child = fakeChildProcess();
    spawnMock.mockReturnValue(child);
    const { instance } = transportInstance();
    if (_label !== "before start") {
      instance.start();
      arrange(child);
    }

    expect(() => instance.send({ method: "initialized" })).toThrow("Codex app-server is not running.");
  });

  it.each([
    { event: "error", handler: "onError", args: [new Error("spawn failed")] },
    { event: "exit", handler: "onExit", args: [7, "SIGTERM"] },
  ] as const)("flushes pending stderr and ignores later stdout after process $event", ({ event, handler, args }) => {
    const child = fakeChildProcess();
    spawnMock.mockReturnValue(child);
    const { handlers, instance } = transportInstance();
    instance.start();
    child.stderr.write("partial log");
    child.emit(event, ...args);
    expect(handlers[handler]).toHaveBeenCalledWith(...args);
    child.stdout.write("late output\n");
    expect(handlers.onLog).toHaveBeenCalledWith("partial log");
    expect(instance.isRunning()).toBe(false);
    expect(handlers.onLine).not.toHaveBeenCalled();
  });

  it("reports stdin stream errors", () => {
    const child = fakeChildProcess();
    spawnMock.mockReturnValue(child);
    const { handlers, instance } = transportInstance();
    instance.start();

    const error = new Error("stdin failed");
    child.stdin.emit("error", error);

    expect(handlers.onError).toHaveBeenCalledWith(error);
  });

  it("stops a running process once and becomes safe to stop again", () => {
    const child = fakeChildProcess();
    spawnMock.mockReturnValue(child);
    const { handlers, instance } = transportInstance();
    instance.start();

    instance.stop();
    instance.stop();
    child.stdout.write("after stop\n");

    expect(child.kill).toHaveBeenCalledOnce();
    expect(instance.isRunning()).toBe(false);
    expect(handlers.onLine).not.toHaveBeenCalled();
  });

  it("does not kill a process already marked as killed", () => {
    const child = fakeChildProcess();
    spawnMock.mockReturnValue(child);
    const { instance } = transportInstance();
    instance.start();
    child.killed = true;

    instance.stop();

    expect(child.kill).not.toHaveBeenCalled();
    expect(instance.isRunning()).toBe(false);
  });

  it("emits complete stderr lines and flushes the final partial line", () => {
    const child = fakeChildProcess();
    spawnMock.mockReturnValue(child);
    const { handlers, instance } = transportInstance();
    instance.start();

    const bytes = Buffer.from("日本語\npartial");
    child.stderr.write(bytes.subarray(0, 2));
    child.stderr.write(bytes.subarray(2));

    expect(handlers.onLog).toHaveBeenCalledWith("日本語");
    expect(handlers.onLog).not.toHaveBeenCalledWith("partial");

    instance.stop();

    expect(handlers.onLog).toHaveBeenCalledWith("partial");
  });

  it("ignores whitespace-only stderr fragments when flushing", () => {
    const child = fakeChildProcess();
    spawnMock.mockReturnValue(child);
    const { handlers, instance } = transportInstance();
    instance.start();

    child.stderr.write("   ");
    child.emit("exit", 0, null);

    expect(handlers.onLog).not.toHaveBeenCalled();
  });
});

function transportInstance(codexPath = "codex", readLaunchVariables?: AppServerLaunchOptions["readLaunchVariables"]) {
  const handlers: AppServerTransportHandlers = {
    onLine: vi.fn(),
    onLog: vi.fn(),
    onExit: vi.fn(),
    onError: vi.fn(),
  };
  return {
    handlers,
    instance: new StdioAppServerTransport({ codexPath, cwd: "/vault", readLaunchVariables }, handlers, spawnMock),
  };
}

type FakeChildProcess = ReturnType<typeof fakeChildProcess>;

function fakeChildProcess() {
  const stdin = Object.assign(new EventEmitter(), {
    end: () => undefined,
    destroyed: false,
    writable: true,
    write: vi.fn(),
  });
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin,
    killed: false,
    kill: vi.fn(),
    pid: 123,
  });
}
