export function expectedHistory({
  ids,
  targetId,
  previousOutput,
  nextOutput,
}: {
  ids: number[];
  targetId: number;
  previousOutput: string;
  nextOutput: string;
}) {
  const present = ids.includes(targetId);
  return [(present ? ids : [...ids, targetId]).map(String), "Completed", "completed", nextOutput || (present ? previousOutput : ""), true];
}
