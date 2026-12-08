import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import compatibility from "../../src/app-server/compatibility.json";
import { AppServerClient } from "../../src/app-server/connection/client";
import { codexPanelAppServerInitializeParams } from "../../src/app-server/connection/client-profile";
import { StdioAppServerTransport } from "../../src/app-server/connection/transport";

const windows = process.platform === "win32";
it.each(windows ? ["exe", "cmd", "bat"] : ["native"])("starts and stops the %s launch", async (kind) => {
  const source = process.env["PANEL_CODEX_BINARY"];
  if (!source) throw new Error("Set PANEL_CODEX_BINARY to the supported native Codex executable.");
  const directory = realpathSync.native(await mkdtemp(join(tmpdir(), "Panel smoke ")));
  const binary = join(directory, basename(source));
  const command = kind === "cmd" || kind === "bat" ? join(directory, `launch.${kind}`) : binary;
  const home = join(directory, "profile");
  const launch = { codexPath: command, cwd: directory, readLaunchVariables: () => ({ CODEX_HOME: home }) };
  let client: AppServerClient | undefined;
  let launcher: ChildProcess | undefined;
  let launcherExited = false;
  onTestFinished(() => rm(directory, { recursive: true, force: true, maxRetries: 5 }));
  onTestFinished(() => {
    vi.unstubAllEnvs();
    client?.disconnect();
    if (launcher && !launcherExited) launcher.kill();
    for (const pid of findServers(binary)) process.kill(pid, "SIGKILL");
  });
  await mkdir(home);
  await copyFile(resolve(source), binary);
  expect(execFileSync(binary, ["--version"], { encoding: "utf8", env: { ...process.env, CODEX_HOME: home } }).trim()).toBe(
    `codex-cli ${compatibility.codexAppServer.testedCliVersion}`,
  );
  if (kind === "bat") {
    for (const key of Object.keys(process.env)) {
      if (key.toLowerCase() === "comspec") vi.stubEnv(key, " ");
    }
  }
  if (command !== binary) await writeFile(command, `@echo off\r\n"%~dp0${basename(binary)}" %*\r\n`);
  const spawnProcess = new Proxy(spawn, {
    apply(target, _receiver, args: Parameters<typeof spawn>) {
      const child = target(...args);
      // start() spawns the launcher first. stop() later spawns taskkill.
      if (!launcher) {
        launcher = child;
        child.once("exit", () => {
          launcherExited = true;
        });
      }
      return child;
    },
  });
  client = new AppServerClient({
    ...launch,
    initializeParams: codexPanelAppServerInitializeParams(),
    handlers: { onNotification() {}, onExit() {}, onLog() {}, onServerRequest() {} },
    requestTimeoutMs: 8000,
    ...(command !== binary && {
      transportFactory: (handlers) => new StdioAppServerTransport(launch, handlers, spawnProcess),
    }),
  });
  const initialized = await client.connect();
  expect(realpathSync.native(initialized.codexHome)).toBe(realpathSync.native(home));
  expect(findServers(binary)).toHaveLength(1);
  client.disconnect();
  await expect.poll(() => findServers(binary), { timeout: 8000 }).toEqual([]);
  if (command !== binary) {
    // eslint-disable-next-line vitest/no-conditional-expect -- Only Windows script launches have a separate wrapper process.
    await expect
      .poll(() => launcherExited, { timeout: 8000, message: `Waiting for ${command} launcher PID ${launcher?.pid} to exit` })
      .toBe(true);
  }
});

async function startupFixture() {
  const source = process.env["PANEL_CODEX_BINARY"];
  if (!source) throw new Error("Set PANEL_CODEX_BINARY to the supported native Codex executable.");
  const cwd = await mkdtemp(join(tmpdir(), "panel-startup-"));
  const home = join(cwd, "profile");
  onTestFinished(() => rm(cwd, { force: true, recursive: true, maxRetries: 5 }));
  await mkdir(home);
  return {
    binary: resolve(source),
    cwd,
    home,
    client(codexPath: string) {
      const client = new AppServerClient({
        codexPath,
        cwd,
        readLaunchVariables: () => ({ CODEX_HOME: home }),
        initializeParams: codexPanelAppServerInitializeParams(),
        handlers: { onNotification() {}, onExit() {}, onLog() {}, onServerRequest() {} },
      });
      onTestFinished(() => client.disconnect());
      return client;
    },
  };
}

it.skipIf(process.platform === "win32")("recovers after the configured executable is missing or cannot be run", async () => {
  const fixture = await startupFixture();
  const directory = join(fixture.cwd, "bin");
  const command = join(directory, "codex");
  const client = fixture.client(command);
  await writeFile(directory, "not a directory");
  await expect(client.connect()).rejects.toThrow(/absolute path/i);

  await unlink(directory);
  await mkdir(directory);
  await expect(client.connect()).rejects.toThrow(/absolute path/i);

  await writeFile(command, "", { mode: 0o600 });
  await expect(client.connect()).rejects.toThrow(/permission to run/i);

  await unlink(command);
  await symlink(fixture.binary, command);
  expect(await realpath((await client.connect()).codexHome)).toBe(await realpath(fixture.home));
});

it("shows the CLI startup setting that needs fixing and reconnects when it is corrected", async () => {
  const fixture = await startupFixture();
  const config = join(fixture.home, "config.toml");
  const client = fixture.client(fixture.binary);
  await writeFile(config, 'approval_policy = "untrusted"\n');
  await expect(client.connect()).rejects.toThrow(/check the approval policy/i);

  await unlink(config);
  expect(await realpath((await client.connect()).codexHome)).toBe(await realpath(fixture.home));
});

function findServers(binary: string): number[] {
  if (windows) {
    const ids = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$ErrorActionPreference = 'Stop'
$name = [IO.Path]::GetFileNameWithoutExtension($env:PANEL_SMOKE_EXE)
[Diagnostics.Process]::GetProcessesByName($name) | Where-Object Path -eq $env:PANEL_SMOKE_EXE | Select-Object -ExpandProperty Id`,
      ],
      { encoding: "utf8", timeout: 8000, env: { ...process.env, PANEL_SMOKE_EXE: binary } },
    ).trim();
    return ids ? ids.split(/\s+/).map(Number) : [];
  }
  return execFileSync("ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8" })
    .split("\n")
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(.+)$/.exec(line);
      return match?.[2] === `${binary} app-server` ? [Number(match[1])] : [];
    });
}
