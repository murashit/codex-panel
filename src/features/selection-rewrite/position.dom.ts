export function positionSelectionRewritePopover(
  root: HTMLElement,
  anchor: Pick<DOMRect, "left" | "top" | "bottom"> | null,
  margin: number,
): boolean {
  const viewWindow = root.ownerDocument.defaultView;
  if (!root.isConnected || !anchor || !viewWindow) return false;

  const size = root.getBoundingClientRect();
  const viewportWidth = viewWindow.innerWidth;
  const viewportHeight = viewWindow.innerHeight;
  const left = clamp(anchor.left, margin, viewportWidth - size.width - margin);
  const belowTop = anchor.bottom + margin;
  const aboveTop = anchor.top - size.height - margin;
  const top = belowTop + size.height <= viewportHeight - margin ? belowTop : clamp(aboveTop, margin, viewportHeight - size.height - margin);

  root.style.left = `${String(left)}px`;
  root.style.top = `${String(top)}px`;
  return true;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}
