import type { Pool } from "pg";

/**
 * Keeps the gateway up when PostgreSQL drops this pool's connections, as a restart does. pg reports each lost connection
 * as an 'error' event, which stops the process when nothing listens: on the pool for an idle connection, and only on the
 * client for one in use, such as an open transaction. The pool discards the connection and opens another when it next needs
 * one. The log gets the error's name alone.
 */
export function outliveLostConnections(pool: Pool, name: string): void {
  pool.on("connect", (client) => {
    client.on("error", (error) => {
      console.error(`${name} connection lost`, error.name);
    });
  });
  // An idle connection's error, already logged by its client.
  pool.on("error", () => {});
}
