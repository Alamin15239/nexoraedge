// Minimal ambient types for Cloudflare Workers bindings used in the app.
// Full types can be generated with `wrangler types` if needed.
interface D1Database {
  prepare(query: string): unknown;
  batch(statements: unknown[]): Promise<unknown[]>;
  exec(query: string): Promise<unknown>;
  dump(): Promise<ArrayBuffer>;
}

// WebSocket proxying through Workers fetch (container-serving WebSocket
// passthrough). Workers extends fetch responses with a `webSocket` handle.
interface WebSocketPair {
  0: WebSocket;
  1: WebSocket;
}
declare const WebSocketPair: new () => WebSocketPair;

interface WebSocket {
  // Workers-only: accept an incoming (or fetch-created) WebSocket before use.
  accept(): void;
}

interface ResponseInit {
  // Workers-only: returning a 101 response with `webSocket` upgrades the
  // browser connection to a WebSocket the handler bridges manually.
  webSocket?: WebSocket;
}

interface Response {
  // Workers-only: present on 101 responses created through fetch().
  webSocket?: WebSocket;
}

