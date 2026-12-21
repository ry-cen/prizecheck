import type { Plugin } from "vite";

/**
 * Dev server counterpart of nginx's /riftbound location (deploy/docker/nginx.conf): serves web/riftbound.html at
 * /riftbound while the gateway at `gateway` answers that Riftbound is on, and 404 when it is off or unreachable.
 */
export function riftboundEntryPlugin(gateway: string): Plugin {
  const riftboundOn = () =>
    fetch(`${gateway}/auth/riftbound`).then(
      (response) => response.ok,
      () => false
    );
  return {
    name: "prizecheck-riftbound-entry",
    configureServer(server) {
      // Registered before Vite's own middlewares, so the rewrite happens before the HTML fallback.
      server.middlewares.use((request, response, next) => {
        const url = new URL(request.url ?? "/", "http://localhost");
        const notFound = () => {
          response.statusCode = 404;
          response.end();
        };
        // The entry is served only at its own path, as nginx does, never by its file name.
        if (url.pathname === "/riftbound.html") return notFound();
        if (!/^\/riftbound\/?$/.test(url.pathname)) return next();
        void riftboundOn().then((on) => {
          if (!on) return notFound();
          request.url = `/riftbound.html${url.search}`;
          next();
        });
      });
    },
  };
}
