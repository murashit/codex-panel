export interface ObservedResult<T> {
  readonly value: T | null;
  readonly error: Error | null;
  readonly isFetching: boolean;
}

/** Receives the current query result on subscription, then each change until teardown. */
export type ResultListener<T> = (result: ObservedResult<T>) => void;

export interface ObservedPaginatedResult<T> extends ObservedResult<T> {
  readonly hasMore: boolean;
  readonly isFetchingNextPage: boolean;
}

export type ObservedPaginatedResultListener<T> = (result: ObservedPaginatedResult<T>) => void;
