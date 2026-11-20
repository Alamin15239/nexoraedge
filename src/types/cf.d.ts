// Minimal ambient types for Cloudflare Workers bindings used in the app.
// Full types can be generated with `wrangler types` if needed.
interface D1Database {
  prepare(query: string): unknown;
  batch(statements: unknown[]): Promise<unknown[]>;
  exec(query: string): Promise<unknown>;
  dump(): Promise<ArrayBuffer>;
}
