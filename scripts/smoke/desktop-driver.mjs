import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

export const targets = async () => (await fetch(`${process.env.PANEL_CDP}/json/list`)).json();
export async function until(check, description = check) {
  for (let i = 0; i < 300; i++) {
    const value = await check();
    if (value) return value;
    await sleep(100);
  }
  throw Error(`Timed out: ${description}`);
}
export async function connect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let seq = 0;
  const pending = new Map();
  socket.onclose = () => {
    for (const request of pending.values()) request.reject(Error("Obsidian closed the CDP connection"));
    pending.clear();
  };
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
    if (socket.readyState !== WebSocket.OPEN) throw Error("Obsidian CDP connection is closed");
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
  return {
    call,
    evaluate,
    key: (name, modifiers) => key(call, name, modifiers),
    requestQuitWithoutWaitingForReply: () => socket.send(JSON.stringify({ id: ++seq, method: "Browser.close" })),
    close: () => socket.close(),
  };
}
const history = [];
function trace(step) {
  history.push(step);
  if (history.length > 12) history.shift();
}

async function key(call, name, { shift = false, control = false } = {}) {
  const codes = {
    Tab: 9,
    Enter: 13,
    Escape: 27,
    Home: 36,
    ArrowLeft: 37,
    ArrowUp: 38,
    ArrowRight: 39,
    ArrowDown: 40,
    F2: 113,
    F6: 117,
  };
  const letter = /^[a-z]$/.test(name) ? name.toUpperCase() : null;
  const code = letter ? letter.charCodeAt(0) : codes[name];
  assert.ok(code, name);
  trace({ key: name, shift, control });
  const event = {
    key: name,
    code: letter ? "Key" + letter : name,
    windowsVirtualKeyCode: code,
    modifiers: (shift ? 8 : 0) | (control ? 2 : 0),
  };
  await call("Input.dispatchKeyEvent", { type: "keyDown", ...event, text: name === "Enter" ? "\r" : undefined });
  await call("Input.dispatchKeyEvent", { type: "keyUp", ...event });
}

let captured = false;
let screenshot;
export function beginDiagnostics(id) {
  captured = false;
  history.length = 0;
  screenshot = "/reports/" + id + ".png";
}
export async function diagnose(page) {
  if (captured) return;
  console.error(screenshot, "Recent inputs", JSON.stringify(history));
  try {
    console.error(
      "UI state",
      await page.evaluate(`(() => {
      const describe = el => el && [el.tagName, el.className, el.ariaLabel, el.getBoundingClientRect().toJSON(), getComputedStyle(el).boxShadow];
      return { focus: describe(document.activeElement), active: describe(document.querySelector(":active:not(:has(:active))")),
        leaf: window.app?.workspace?.activeLeaf?.view.getViewType(), width: innerWidth, height: innerHeight };
    })()`),
    );
    const image = await page.call("Page.captureScreenshot");
    await writeFile(screenshot, Buffer.from(image.data, "base64"));
    captured = true;
  } catch (error) {
    console.error("Could not capture interaction", error);
  }
}

export async function inspect(source, expression, check) {
  const marker = "[data-panel-probe]";
  const local =
    (await until(
      () =>
        source.evaluate(`(() => {
      const el = ${expression};
      if (!el?.isConnected) return null;
      if (el.ownerDocument === document) return "local";
      el.setAttribute("data-panel-probe", "");
      return "popout";
    })()`),
      "Find " + expression,
    )) === "local";
  async function run(page) {
    try {
      return await check(page, local ? `(${expression})` : `document.querySelector("${marker}")`);
    } catch (error) {
      await diagnose(page);
      throw error;
    } finally {
      if (!local) await page.evaluate(`document.querySelector("${marker}")?.removeAttribute("data-panel-probe")`);
    }
  }
  if (local) return run(source);
  for (const target of await targets()) {
    if (target.type !== "page") continue;
    const page = await connect(target);
    try {
      if (await page.evaluate(`!!document.querySelector("${marker}")`)) return await run(page);
    } finally {
      page.close();
    }
  }
  throw Error("Cannot find window for " + expression);
}

async function pointerTarget(page, element, description) {
  await page.evaluate(`${element}?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" })`);
  const hit = () =>
    page.evaluate(`(() => {
    const el = ${element};
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    return el.contains(document.elementFromPoint(x,y)) && { x, y };
  })()`);
  const point = await until(hit, "Hit target " + description);
  await page.call("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  return until(hit, "Hit hovered target " + description);
}

export function hover(source, expression) {
  return inspect(source, expression, (page, element) => pointerTarget(page, element, expression));
}

export function press(source, expression, { held, clickCount = 1 } = {}) {
  return inspect(source, expression, async (page, element) => {
    const point = await pointerTarget(page, element, expression);
    const mouse = (type, buttons) =>
      page.call("Input.dispatchMouseEvent", {
        type,
        ...point,
        buttons,
        button: type === "mouseMoved" ? "none" : "left",
        clickCount: type === "mouseMoved" ? 0 : clickCount,
      });
    trace({ press: expression, clickCount, ...point });
    await mouse("mousePressed", 1);
    try {
      if (held) {
        assert.ok(await page.evaluate(`${element}?.matches(":active")`), "Press missed " + expression);
        await held(page, element, async (dx) => {
          point.x += dx;
          await mouse("mouseMoved", 1);
        });
      }
    } catch (error) {
      await diagnose(page);
      throw error;
    } finally {
      await mouse("mouseReleased", 0);
    }
  });
}
