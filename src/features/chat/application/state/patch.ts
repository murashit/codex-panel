export function patchObject<T extends object>(current: T, patch: Partial<T>): T {
  for (const key in patch) {
    if (Object.hasOwn(patch, key) && !Object.is(current[key], patch[key])) return { ...current, ...patch };
  }
  return current;
}
