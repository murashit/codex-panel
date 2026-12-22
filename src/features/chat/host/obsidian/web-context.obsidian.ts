import Defuddle from "defuddle/full";
import { type RequestUrlResponse, requestUrl } from "obsidian";
import { codexTextInputWithAttachments, WEB_CONTEXT_KEY } from "../../../../domain/input/input";
import type { ComposerInputSnapshot } from "../../application/composer/input-snapshot";
import type { NoteCandidateProvider } from "../../application/composer/note-context";
import { type PreparedInput, prepareComposerInput } from "../../application/composer/prepared-input";
import { normalizedHttpUrl } from "../../application/submission/web-submission";

interface WebContextReaderOptions {
  resolveFileReference: NoteCandidateProvider["resolveFileReference"];
  viewWindow: () => Window | null;
  isCurrent: () => boolean;
}

export async function readWebUrl(
  options: WebContextReaderOptions,
  url: string,
  message: string,
  inputSnapshot: ComposerInputSnapshot,
): Promise<PreparedInput> {
  const parsedUrl = normalizedHttpUrl(url);
  if (!parsedUrl) throw new Error(`Unsupported web URL: ${url}`);
  assertCurrentWebImport(options);

  const page = await fetchWebPage(options, parsedUrl);
  const content = page.content.trim();
  if (!content) throw new Error(`No readable web content found for ${parsedUrl}`);

  const messageInput = prepareComposerInput(message.trim(), inputSnapshot, options.resolveFileReference);
  const text = [parsedUrl, messageInput.text].filter(Boolean).join(" ");
  const context = webContextValue(parsedUrl, page.title, content);
  return {
    text,
    input: codexTextInputWithAttachments(text, [
      { type: "additionalContext", key: WEB_CONTEXT_KEY, kind: "untrusted", value: context },
      ...messageInput.input,
    ]),
  };
}

async function fetchWebPage(options: WebContextReaderOptions, url: string): Promise<{ title: string; content: string }> {
  const response = await requestWebPage(options, url);
  assertCurrentWebImport(options);
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Web request failed for ${url} (HTTP ${String(response.status)}).`);
  }
  const viewWindow = options.viewWindow()?.document.defaultView;
  const Parser = viewWindow?.DOMParser ?? DOMParser;
  const document = new Parser().parseFromString(response.text, "text/html");
  return new Defuddle(document, { url, useAsync: false, markdown: true }).parse();
}

function assertCurrentWebImport(options: WebContextReaderOptions): void {
  if (!options.isCurrent()) throw new Error("Web import cancelled.");
}

async function requestWebPage(options: WebContextReaderOptions, url: string): Promise<RequestUrlResponse> {
  const timerHost = options.viewWindow();
  if (!timerHost) throw new Error(`Web request unavailable for ${url}.`);
  let timer: number | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = timerHost.setTimeout(() => {
      reject(new Error(`Web request timed out for ${url}.`));
    }, 30_000);
  });
  try {
    return await Promise.race([requestUrl({ url, method: "GET", throw: false }), timeout]);
  } finally {
    timerHost.clearTimeout(timer);
  }
}

function webContextValue(url: string, title: string, content: string): string {
  return [
    "Web page context for the current user input:",
    `Source: ${url}`,
    ...(title.trim() ? [`Title: ${title.trim()}`] : []),
    "",
    content,
  ].join("\n");
}
