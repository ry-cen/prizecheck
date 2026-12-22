// TEST ONLY. Riftbound's card pictures without the internet. The page asks Riftbound's own route, the real gateway and
// backend answer their redirect, and this stands in for the picture host: it records the address the browser was sent to
// and answers a drawn card of the size that address names, or the host's 403. Playwright does not intercept a request a
// redirect makes, so the page's request is answered here with what the redirect would have led to.
import type { BrowserContext } from "@playwright/test";

const ROUTE = "**/api/riftbound/art/**";
const LINK = /\/product\/(\d+)_(200|400)w\.jpg$/;

export type RiftboundPictures = {
  /** Every address the route redirected a page to, in order. */
  links: string[];
  /** TCGplayer product ids whose picture the host refuses, as it does for some real products. */
  refused: Set<string>;
  install(context: BrowserContext): Promise<void>;
};

const drawn = (product: string, width: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${Math.round(width * 1.395)}" viewBox="0 0 200 279">
<rect width="200" height="279" fill="darkslateblue"/><circle cx="100" cy="110" r="60" fill="goldenrod"/>
<text x="100" y="215" text-anchor="middle" fill="white" font-size="18">Picture ${width}</text>
<text x="100" y="245" text-anchor="middle" fill="white" font-size="14">${product}</text></svg>`;

export function riftboundPictures(): RiftboundPictures {
  const links: string[] = [];
  const refused = new Set<string>();
  return {
    links,
    refused,
    async install(context) {
      await context.unroute(ROUTE);
      await context.route(ROUTE, async (route) => {
        // The page can close or move on while its pictures load.
        const answer = await route
          .fetch({ maxRedirects: 0 })
          .catch(() => undefined);
        if (!answer) return route.abort().catch(() => undefined);
        const link = answer.headers()["location"];
        if (answer.status() !== 302 || !link)
          return route.fulfill({ response: answer }).catch(() => undefined);
        links.push(link);
        const [, product, width] = LINK.exec(link) ?? [];
        await route
          .fulfill(
            !product || refused.has(product)
              ? { status: 403, contentType: "application/xml", body: "" }
              : {
                  status: 200,
                  contentType: "image/svg+xml",
                  body: drawn(product, Number(width)),
                }
          )
          .catch(() => undefined);
      });
    },
  };
}
