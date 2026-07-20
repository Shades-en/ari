export const name = "ari" as const;

export function createAri(): { name: typeof name } {
  return { name };
}
