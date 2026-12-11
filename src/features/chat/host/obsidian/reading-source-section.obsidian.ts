import type { App, MarkdownPostProcessorContext, Plugin } from "obsidian";
import type { SourceSection } from "../../application/composer/context-references";

const renders = new WeakMap<App, WeakMap<Element, MarkdownPostProcessorContext>>();

export function registerReadingSourceSections(plugin: Plugin): void {
  const sections = new WeakMap<Element, MarkdownPostProcessorContext>();
  renders.set(plugin.app, sections);
  plugin.registerMarkdownPostProcessor((element, context) => {
    sections.set(element, context);
  });
  plugin.register(() => renders.delete(plugin.app));
}

function isElement(node: Node): node is Element {
  return node.nodeType === Node.ELEMENT_NODE;
}

export function readingSourceSection(app: App, root: HTMLElement, range: Range, path: string): SourceSection | undefined {
  const sections = renders.get(app);
  const common = range.commonAncestorContainer;
  const win = root.ownerDocument.defaultView;
  if (!win) return;
  const container = isElement(common) ? common : common.parentElement;
  if (!sections || !container?.isConnected || !root.contains(container)) return;
  if (
    container.closest(".internal-embed") ||
    Array.from(container.querySelectorAll(".internal-embed")).some((el) => range.intersectsNode(el))
  )
    return;

  const nodes = root.ownerDocument.createNodeIterator(common, win.NodeFilter.SHOW_TEXT);
  let previous: Element | undefined;
  let docId: string | undefined;
  let section: SourceSection | undefined;
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    if (!node.textContent || !range.intersectsNode(node)) continue;
    if (
      (node === range.startContainer && range.startOffset === node.textContent.length) ||
      (node === range.endContainer && range.endOffset === 0)
    )
      continue;
    let el = node.parentElement;
    while (el && el !== root && !sections.has(el)) el = el.parentElement;
    if (!el || el === root) return;
    if (el === previous) continue;
    const ctx = sections.get(el);
    if (!ctx || ctx.sourcePath !== path || !ctx.docId || (docId !== undefined && ctx.docId !== docId)) return;
    const info = ctx.getSectionInfo(el);
    if (
      !info ||
      !Number.isSafeInteger(info.lineStart) ||
      !Number.isSafeInteger(info.lineEnd) ||
      info.lineStart < 0 ||
      info.lineEnd < info.lineStart
    )
      return;
    if (section && info.lineStart + 1 < section.lastLine) return;
    section = { firstLine: section?.firstLine ?? info.lineStart + 1, lastLine: info.lineEnd + 1 };
    previous = el;
    docId = ctx.docId;
  }
  return section;
}
