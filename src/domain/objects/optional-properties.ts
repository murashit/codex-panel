export function definedProp<Key extends string, Value>(key: Key, value: Value | null | undefined): Partial<Record<Key, Value>> {
  return definedPatch(key, value ?? undefined);
}

export function definedPatch<Key extends string, Value>(key: Key, value: Value | undefined): Partial<Record<Key, Value>> {
  const patch: Partial<Record<Key, Value>> = {};
  if (value !== undefined) patch[key] = value;
  return patch;
}
