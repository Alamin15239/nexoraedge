/**
 * Runtime environment variables — plain process.env reads
 * (.env for local development and configured platform environment variables).
 */
export function getRuntimeEnv(name: string): string | undefined {
  const value = process.env[name];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
