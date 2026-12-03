import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import * as path from "node:path";
import * as readline from "node:readline";

import type { RpcOutboundMessage } from "./rpc-messages";

interface AppServerSpawnSpec {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

export interface AppServerLaunchOptions {
  codexPath: string;
  cwd: string;
  readLaunchVariables?: ((inherited: NodeJS.ProcessEnv) => NodeJS.ProcessEnv | undefined) | undefined;
}

export interface AppServerTransport {
  start(): void;
  send(message: RpcOutboundMessage): void;
  stop(): void;
  isRunning(): boolean;
}

export interface AppServerTransportHandlers {
  onLine: (line: string) => void;
  onLog: (message: string) => void;
  onExit: (code: number | null, signal: NodeJS.Signals | null) => void;
  onError: (error: Error) => void;
}

function createAppServerSpawnSpec(codexPath: string): AppServerSpawnSpec {
  if (process.platform !== "win32" || !isWindowsCommandScript(codexPath)) {
    return { command: codexPath, args: ["app-server"] };
  }

  const comSpec = process.env["ComSpec"]?.trim() || process.env["COMSPEC"]?.trim() || "cmd.exe";
  return {
    command: comSpec,
    args: ["/d", "/s", "/c", `"${quoteWindowsCmdArgument(codexPath)} app-server"`],
    windowsVerbatimArguments: true,
  };
}

function isWindowsCommandScript(path: string): boolean {
  return /\.(?:bat|cmd)$/i.test(path);
}

function quoteWindowsCmdArgument(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function createAppServerEnvironment({ codexPath, readLaunchVariables }: AppServerLaunchOptions): NodeJS.ProcessEnv {
  let inherited = process.env;
  if (process.platform !== "win32" && path.isAbsolute(codexPath)) {
    const directory = path.dirname(codexPath);
    const previous = inherited["PATH"];
    inherited = { ...inherited, PATH: previous ? `${directory}${path.delimiter}${previous}` : directory };
  }
  const additions = readLaunchVariables?.(inherited);
  return additions ? { ...inherited, ...additions } : inherited;
}

export class StdioAppServerTransport implements AppServerTransport {
  private running: {
    process: ChildProcessWithoutNullStreams;
    reader: readline.Interface;
  } | null = null;
  private stderrBuffer = "";

  constructor(
    private readonly launch: AppServerLaunchOptions,
    private readonly handlers: AppServerTransportHandlers,
    private readonly spawnProcess: typeof spawn = spawn,
  ) {}

  start(): void {
    if (this.running) {
      throw new Error("Codex app-server is already running.");
    }

    const launch = createAppServerSpawnSpec(this.launch.codexPath);
    const child = this.spawnProcess(launch.command, launch.args, {
      cwd: this.launch.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      windowsVerbatimArguments: launch.windowsVerbatimArguments,
      env: createAppServerEnvironment(this.launch),
    });

    child.once("error", (error) => {
      this.releaseProcess();
      this.handlers.onError(error);
    });

    child.once("exit", (code, signal) => {
      this.releaseProcess();
      this.handlers.onExit(code, signal);
    });

    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      this.handleStderr(text);
    });
    child.stdin.on("error", (error) => {
      this.handlers.onError(error);
    });

    const reader = readline.createInterface({ input: child.stdout });
    this.running = { process: child, reader };
    reader.on("line", (line) => {
      this.handlers.onLine(line);
    });
  }

  send(message: RpcOutboundMessage): void {
    const child = this.running?.process;
    if (!child || child.killed || child.stdin.destroyed || !child.stdin.writable) {
      throw new Error("Codex app-server is not running.");
    }
    child.stdin.write(`${JSON.stringify(message)}\n`, (error) => {
      if (error) this.handlers.onError(error);
    });
  }

  stop(): void {
    const child = this.releaseProcess()?.process;
    if (child && !child.killed) {
      if (process.platform === "win32" && typeof child.pid === "number") {
        killWindowsProcessTree(child.pid, this.spawnProcess);
      } else {
        child.stdin.end();
        child.kill();
      }
    }
  }

  isRunning(): boolean {
    return this.running !== null && !this.running.process.killed;
  }

  private releaseProcess(): typeof this.running {
    this.flushStderr();
    const running = this.running;
    running?.reader.close();
    this.running = null;
    return running;
  }

  private handleStderr(text: string): void {
    this.stderrBuffer += text;
    const lines = this.stderrBuffer.split(/\r?\n/);
    this.stderrBuffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.length > 0) this.handlers.onLog(trimmed);
    }
  }

  private flushStderr(): void {
    const trimmed = this.stderrBuffer.trim();
    this.stderrBuffer = "";
    if (trimmed.length > 0) this.handlers.onLog(trimmed);
  }
}

function killWindowsProcessTree(pid: number, spawnProcess: typeof spawn): void {
  const killer = spawnProcess("taskkill", ["/pid", String(pid), "/t", "/f"], {
    stdio: "ignore",
    windowsHide: true,
  });
  killer.on("error", () => undefined);
}
