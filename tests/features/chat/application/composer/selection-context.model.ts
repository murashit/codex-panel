export function expectedExcerpts({ prefix, endings }: { prefix: string; endings: string[] }) {
  return endings.map((text) => prefix + text).reverse();
}
