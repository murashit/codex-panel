import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { vi } from "vitest";
import { clientMock, operationsFixture, threadId } from "./thread-mutation-commands.fixture";
import { expectedHistory } from "./thread-mutation-commands.model";

oracleProperty({
  id: "archive.export-retry",
  owns: ["src/features/threads/workflows/thread-mutation-commands.ts"],
  law: {
    statement:
      "Every successful Markdown write survives an archive failure; a retry chooses a new path. Only a successful archive invokes the completion callback.",
    authority: "README archive workflow, committed vault writes",
    limits: "Up to three failures followed by a successful retry.",
  },
  histories: [0, 1, 2, 3],
  model: expectedHistory,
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
  check: (_, trace, expected) => differs("attempt", "export", trace, expected) ?? pass,
  calibrations: [
    {
      name: "archive failure rolls back the exported note",
      law: "export",
      history: { enumerated: 1 },
      corrupt: (trace) =>
        trace.map((entry, i) =>
          i === 0 && Array.isArray(entry.value) ? { ...entry, value: [entry.value[0], [], entry.value[2]] } : entry,
        ),
    },
  ],
});
