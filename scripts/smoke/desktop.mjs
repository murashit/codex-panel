import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

export const targets = async () => (await fetch(`${process.env.PANEL_CDP}/json/list`)).json();
export async function until(check) {
  for (let i = 0; i < 150; i++) {
    const value = await check();
    if (value) return value;
    await sleep(200);
  }
  throw Error(`Timed out: ${check}`);
}
export async function connect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let seq = 0;
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const reply = JSON.parse(data);
    const id = reply?.id;
    if (!Number.isSafeInteger(id) || id <= 0) return;
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    request.resolve(reply);
  };
  async function call(method, params) {
    const id = ++seq;
    const request = Promise.withResolvers();
    pending.set(id, request);
    socket.send(JSON.stringify({ id, method, params }));
    const result = await request.promise;
    if (result.error) throw Error(JSON.stringify(result.error));
    return result.result;
  }
  async function evaluate(expression) {
    const res = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
    return res.result.value;
  }
  async function click(point) {
    const [x, y] = point;
    await call("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await call("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }
  return { call, evaluate, click, close: () => socket.close() };
}
export async function openPanelVault() {
  const page = await until(async () => (await targets()).find((t) => t.type === "page" && t.url.startsWith("app://obsidian.md/")));
  const source = await connect(page);
  await until(() => source.evaluate("window.app?.workspace?.layoutReady"));
  assert.equal(await source.evaluate("app.vault.adapter.getBasePath()"), process.env.PANEL_VAULT);
  await until(() =>
    source.evaluate(`(() => {
    if (app.commands.commands["codex-panel:open-panel"]) return true;
    [...document.querySelectorAll("button")].find(el => el.textContent.trim() === "Trust author and enable plugins")?.click();
    return false;
  })()`),
  );
  return { page, source };
}

if (import.meta.main) {
  const { source } = await openPanelVault();
  const { evaluate } = source;
  try {
    assert.equal(await evaluate("app.commands.executeCommandById('codex-panel:open-panel')"), true);
    const rightPanel = ".mod-right-split .workspace-leaf-content[data-type='codex-panel-view']";
    const panelVisible = () => evaluate(`document.querySelector(${JSON.stringify(rightPanel)})?.getBoundingClientRect().width > 0`);
    await until(panelVisible);
    await evaluate("app.workspace.getLeavesOfType('codex-panel-view')[0].detach()");
    await until(() => evaluate(`!document.querySelector(${JSON.stringify(rightPanel)})`));
    assert.equal(
      await evaluate(`(() => {
      const ribbon = [...document.querySelectorAll(".workspace-ribbon .clickable-icon")]
        .find(el => el.getAttribute("aria-label")?.endsWith("Open panel"));
      ribbon?.click();
      return !!ribbon;
    })()`),
      true,
    );
    await until(panelVisible);
    let clicked = false;
    await until(async () => {
      await evaluate("document.querySelector('[aria-label=\"Show status\"]')?.click()");
      if (await evaluate("[...document.querySelectorAll('.codex-panel__status-panel-item')].some(el=>el.textContent.trim()==='Reconnect')"))
        return true;
      if (!clicked)
        clicked = await evaluate(
          "(()=>{const el=[...document.querySelectorAll('.codex-panel__status-panel-item')].find(el=>el.textContent.trim()==='Connect');el?.click();return !!el})()",
        );
      return false;
    });
    console.log("Codex Panel connected in the test vault.");
    const mirror = ".codex-panel-textarea-height-mirror";
    await until(() => evaluate(`!!document.querySelector("${mirror}")`));
    await evaluate("const popout = app.workspace.moveLeafToPopout(app.workspace.getLeavesOfType('codex-panel-view')[0])");
    await until(() => evaluate('!!popout.doc.querySelector(".codex-panel__composer-input")'));
    const setDraft = (text) =>
      evaluate(`(() => {
      const composer = popout.doc.querySelector(".codex-panel__composer-input");
      composer.value = ${JSON.stringify(text)};
      composer.dispatchEvent(new popout.win.Event("input", { bubbles: true }));
    })()`);
    const composerSize = () =>
      evaluate(`(() => {
      const composer = popout.doc.querySelector(".codex-panel__composer-input");
      return { height: composer.clientHeight, scrollHeight: composer.scrollHeight, overflow: popout.win.getComputedStyle(composer).overflowY };
    })()`);
    const emptyHeight = (await composerSize()).height;
    await setDraft("one\ntwo\nthree\nfour");
    const expanded = await until(async () => {
      const size = await composerSize();
      return size.height > emptyHeight && size.overflow === "hidden" && size;
    });
    await setDraft("wrapped word ".repeat(400).trimEnd());
    await until(async () => {
      const size = await composerSize();
      return size.height > expanded.height && size.height < size.scrollHeight && size.overflow === "auto";
    });
    const handledKeys = await evaluate(`(() => {
      const composer = popout.doc.querySelector(".codex-panel__composer-input");
      composer.focus();
      const length = composer.value.length;
      return [1, Math.floor(length / 2), length].map(offset => {
        composer.setSelectionRange(offset, offset);
        return ["ArrowUp", "ArrowDown"].map(key => {
          const event = new popout.win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
          composer.dispatchEvent(event);
          return event.defaultPrevented;
        });
      });
    })()`);
    assert.deepEqual(
      handledKeys,
      [
        [true, false],
        [false, false],
        [false, true],
      ],
      "Only outward arrows on the first and last visual rows scroll chat",
    );
    await setDraft("");
    await until(async () => {
      const size = await composerSize();
      return size.height > 0 && size.height < expanded.height && size.overflow === "hidden";
    });
    assert.equal(await evaluate(`!!popout.doc.querySelector("${mirror}")`), true, "Popout composer created its mirror");
    assert.equal(
      await evaluate(`new Promise(resolve => {
      const doc = popout.doc;
      const closed = app.workspace.on("window-close", (_, win) => {
        if (win.document !== doc) return;
        app.workspace.offref(closed);
        resolve(doc.querySelector("${mirror}") === null);
      });
      popout.win.close();
    })`),
      true,
      "Closed popout released its mirror",
    );
    assert.equal(await evaluate(`!!document.querySelector("${mirror}")`), true, "Main window retained its mirror");
    await evaluate("app.plugins.disablePlugin('codex-panel')");
    assert.equal(await evaluate(`!!document.querySelector("${mirror}")`), false);
    console.log("Closing the popout and unloading the plugin released their textarea mirrors.");
  } finally {
    source.close();
  }
}
