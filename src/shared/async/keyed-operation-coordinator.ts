export interface KeyedOperationCoordinator<K> {
  run<T>(key: K, operation: () => Promise<T>): Promise<T>;
}

export function createKeyedOperationCoordinator<K>(): KeyedOperationCoordinator<K> {
  const pendingByKey = new Map<K, Promise<unknown>>();
  return {
    async run(key, operation) {
      const previous = pendingByKey.get(key) ?? Promise.resolve();
      // A failed predecessor releases the key just like a successful one.
      const start = () => operation();
      const result = previous.then(start, start);
      pendingByKey.set(key, result);
      try {
        return await result;
      } finally {
        if (pendingByKey.get(key) === result) pendingByKey.delete(key);
      }
    },
  };
}
