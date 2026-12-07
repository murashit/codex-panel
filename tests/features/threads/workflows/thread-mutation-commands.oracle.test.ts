import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { clientMock, operationsFixture, threadId } from "./thread-mutation-commands.fixture";
import { definition } from "./thread-mutation-commands.model";

oracleProperty({
  ...definition,
  owns: ["src/features/threads/workflows/thread-mutation-commands.ts"],
  async driver(failures, observe) {
    const client = clientMock();
    const request = client.request.getMockImplementation();
    if (!request) throw new Error("Missing request implementation");
    client.request.mockImplementation((method, params) => {
      if (method === "thread/archive") return Promise.reject(new Error("Archive failed."));
      return request(method, params);
    });
    const { mutations, archiveDestination } = operationsFixture({ client });
    const files = new Map<string, string>();
    archiveDestination.exists = async (path) => files.has(path);
    archiveDestination.createMarkdownFile.mockImplementation(async (path, markdown) => {
      files.set(path, markdown);
    });
    const options = { saveMarkdown: true, afterArchive: vi.fn() };

    for (let attempt = 0; attempt <= failures; attempt++) {
      if (attempt === failures) client.request.mockImplementation(request);
      const result = await mutations.archiveThread(threadId, options);
      observe("attempt", [
        result,
        [...files].map(([name, markdown]) => [name, markdown.includes('thread_id: "abcdef12-9999"')]),
        options.afterArchive.mock.calls.length,
      ]);
    }
  },
});
