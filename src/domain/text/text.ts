export function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}...` : value;
}

const encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return encoder.encode(value).byteLength;
}

export function splitUtf8Context(value: string, maxBytes: number, maxParts: number): { parts: string[]; truncated: boolean } {
  const parts: string[] = [];
  let rest = value;
  while (rest && parts.length < maxParts) {
    const prefix = truncateUtf8(rest, maxBytes);
    if (!prefix) break;
    const last = Math.max(prefix.lastIndexOf(" "), prefix.lastIndexOf("\n"));
    const part = prefix.length < rest.length && last >= Math.floor(prefix.length * 0.9) ? prefix.slice(0, last + 1) : prefix;
    parts.push(part);
    rest = rest.slice(part.length);
  }
  return { parts, truncated: rest.length > 0 };
}

export function truncateUtf8(value: string, maxBytes: number, maxLength = value.length): string {
  if (maxBytes <= 0 || maxLength <= 0) return "";
  const limit = Math.min(value.length, maxLength);
  const maxEncodedBytes = limit * 3;
  const read = maxBytes >= maxEncodedBytes ? limit : encoder.encodeInto(value, new Uint8Array(maxBytes)).read;
  const end = Math.min(read, limit);
  const next = value.charCodeAt(end);
  return value.slice(0, end > 0 && next >= 0xdc00 && next <= 0xdfff ? end - 1 : end);
}
