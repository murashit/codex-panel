export function overrideProperty<Target extends object>(
  target: Target,
  key: PropertyKey,
  descriptor: PropertyDescriptor & ThisType<Target>,
): () => void {
  const original = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, descriptor);
  return () => {
    if (original) Object.defineProperty(target, key, original);
    else Reflect.deleteProperty(target, key);
  };
}
