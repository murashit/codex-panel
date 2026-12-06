export function expectedHistory({ order }: { order: readonly ("first" | "latest" | "live")[] }) {
  let published = false;
  return [
    ...order.map((checkpoint) => {
      published ||= checkpoint === "latest";
      return { checkpoint, value: [published ? "latest" : null, !published] };
    }),
    {
      checkpoint: "rows",
      value: [
        ["page", "latest"],
        ["answer", "Hello"],
      ],
    },
  ];
}
