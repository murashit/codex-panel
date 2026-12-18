import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { json } from "node:stream/consumers";

export interface ModelRequest {
  model?: string;
  reasoning?: { effort?: string };
  text?: { format?: { schema?: unknown } };
  tools?: { type: string; name?: string; tools?: { type: string; name: string }[] }[];
  input?: { type: string; role?: string; call_id?: string; output?: unknown }[];
}

export const assistantMessage = (text: string) => ({
  type: "message",
  role: "assistant",
  id: "msg_1",
  content: [{ type: "output_text", text }],
});

export async function startModelFixture(
  home: string,
  reply: (body: ModelRequest, count: number) => object | null | Promise<object | null>,
  extraConfig = "",
) {
  const token = randomUUID();
  let count = 0;
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/responses") {
      res.writeHead(404).end();
      return;
    }
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    const write = (event: object) => res.write(`data: ${JSON.stringify(event)}\n\n`);
    try {
      const body = (await json(req)) as ModelRequest;
      const number = ++count;
      const response = { id: `resp_${number}` };
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      write({ type: "response.created", response });
      const item = await reply(body, number);
      if (item && !res.destroyed) {
        write({ type: "response.output_item.done", item });
        write({ type: "response.completed", response });
        res.end();
      }
    } catch (error) {
      console.error("Model fixture request failed", error);
      res.destroy();
    }
  });

  const close = async () => {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
  };

  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a loopback TCP address");
    await mkdir(home, { recursive: true });
    await writeFile(
      join(home, "config.toml"),
      `model = "gpt-5.5"
model_provider = "fixture"
[model_providers.fixture]
name = "Fixture"
base_url = "http://127.0.0.1:${address.port}/v1"
wire_api = "responses"
requires_openai_auth = false
env_key = "PANEL_FIXTURE_TOKEN"
request_max_retries = 0
stream_max_retries = 0
${extraConfig}`,
    );
    return { env: { CODEX_HOME: home, PANEL_FIXTURE_TOKEN: token }, close };
  } catch (error) {
    await close();
    throw error;
  }
}
