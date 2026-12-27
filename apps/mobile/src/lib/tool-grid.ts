// The "Add a tab" grid's order: what cannot run on This phone goes last, marked.

const NOT_ON_PHONE: ReadonlySet<string> = new Set(["docker", "cluster"]);

export function gridTools<T extends { tool: string }>(
  tools: readonly T[],
  onPhone: boolean,
): (T & { unavailable: boolean })[] {
  const marked = tools.map((item) => ({
    ...item,
    unavailable: onPhone && NOT_ON_PHONE.has(item.tool),
  }));
  return [
    ...marked.filter((item) => !item.unavailable),
    ...marked.filter((item) => item.unavailable),
  ];
}
