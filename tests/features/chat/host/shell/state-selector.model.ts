export function expectedHistory(late: boolean) {
  return [
    ...(late ? [{ checkpoint: "before subscribing", value: "" }] : []),
    { checkpoint: "delivered", value: late ? ["first", "second"] : ["", "first", "second"] },
  ];
}
