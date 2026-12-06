interface Panel {
  threadId: string | null;
  attached: boolean;
}
export interface Layout {
  panels: Panel[];
  activeIndex: number;
}
export function expectedDuplicates({ panels, activeIndex }: Layout) {
  const groups = new Map<string, number[]>();
  panels.forEach(({ threadId }, index) => {
    if (threadId !== null) groups.set(threadId, [...(groups.get(threadId) ?? []), index]);
  });
  const duplicates: number[] = [];
  for (const group of groups.values()) {
    const attached = group.filter((index) => panels[index]?.attached);
    const candidates = attached.length ? attached : group;
    const owner = candidates.includes(activeIndex) ? activeIndex : candidates[0];
    duplicates.push(...group.filter((index) => index !== owner));
  }
  return duplicates.sort((a, b) => a - b);
}
