/**
 * Runtime environment variables — plain process.env reads
 * (.env on the AWS EC2 server, matching keys for local development).
 */
export function getRuntimeEnv(name: string): string | undefined {
  const value = process.env[name];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
