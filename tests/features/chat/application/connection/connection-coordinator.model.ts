export function expectedHistory(currentFirst: boolean) {
  let current: string | null = null;
  return (currentFirst ? ["current", "obsolete"] : ["obsolete", "current"]).map((checkpoint) => {
    if (checkpoint === "current") current = "/current";
    return { checkpoint, value: [2, current] };
  });
}
