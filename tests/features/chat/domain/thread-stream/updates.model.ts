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
  const rows = (present ? ids : [...ids, targetId]).map((id) =>
    id === targetId
      ? [String(id), "Completed", "completed", nextOutput || (present ? previousOutput : "")]
      : [String(id), "Running", null, `running ${id}`],
  );
  return { rows, shared: true, unchanged: true };
}
