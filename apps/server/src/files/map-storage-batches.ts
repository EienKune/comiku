/** Bound simultaneous storage work per request and retain the manifest's page order. */
export async function mapStorageBatches<T, R>(
  items: readonly T[],
  operation: (item: T) => Promise<R>,
): Promise<R[]> {
  const result: R[] = [];
  const size = 6;
  for (let index = 0; index < items.length; index += size) {
    result.push(
      ...(await Promise.all(items.slice(index, index + size).map(operation))),
    );
  }
  return result;
}
