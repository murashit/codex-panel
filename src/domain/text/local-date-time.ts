export function localDate(date: Date, separator: "-" | ""): string {
  return [String(date.getFullYear()), pad2(date.getMonth() + 1), pad2(date.getDate())].join(separator);
}

export function localTime(date: Date, format: "HH:mm" | "HHmmss"): string {
  const hours = pad2(date.getHours());
  const minutes = pad2(date.getMinutes());
  return format === "HH:mm" ? `${hours}:${minutes}` : hours + minutes + pad2(date.getSeconds());
}

function pad2(value: number): string {
  return value.toString().padStart(2, "0");
}
