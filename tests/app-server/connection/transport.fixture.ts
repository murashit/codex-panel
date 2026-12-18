import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { vi } from "vitest";
import {
  type AppServerLaunchOptions,
  type AppServerTransportHandlers,
  StdioAppServerTransport,
} from "../../../src/app-server/connection/transport";

export function transportInstance(codexPath = "codex", readLaunchVariables?: AppServerLaunchOptions["readLaunchVariables"]) {
  const child = fakeChildProcess();
  const spawnMock = vi.fn().mockReturnValue(child);
  const handlers: AppServerTransportHandlers = {
    onLine: vi.fn(),
    onLog: vi.fn(),
    onExit: vi.fn(),
    onError: vi.fn(),
  };
  return {
    child,
    spawnMock,
    handlers,
    instance: new StdioAppServerTransport({ codexPath, cwd: "/vault", readLaunchVariables }, handlers, spawnMock),
  };
}

export function fakeChildProcess() {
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
