/** Run `send` over every item with at most `limit` in flight (each one writes
 * to its source, so an unbounded burst hits Gmail/Slack/Linear at once). A
 * pool, not waves: one slow write never holds the next ones back. Returns the
 * items whose send came back false or threw. */
export async function drain<T>(items: readonly T[], send: (item: T) => Promise<boolean>, limit = 4): Promise<T[]> {
  const failed: T[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]!;
      if (!(await send(item).catch(() => false))) failed.push(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return failed;
}
