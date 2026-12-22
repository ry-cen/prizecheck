import { useEffect } from "react";

/** Shared by public and signed-in frames, including headings rendered after async reads. */
export function usePageTitle(
  container: () => HTMLElement | null | undefined,
  fallback: string,
  key: string,
  normalize: (heading: string) => string = (heading) => heading
): void {
  useEffect(() => {
    const root = container();
    const page = document.documentElement;
    let heading: HTMLHeadingElement | null = null;
    const update = (records?: MutationRecord[]) => {
      // RestoredPage holds the title while it hides the page, whose heading may name someone's Deck.
      if (page.dataset.withheld !== undefined) return;
      if (!heading || !root?.contains(heading))
        heading = root?.querySelector("h1") ?? null;
      else if (
        records &&
        !records.some(
          ({ target }) => target === page || heading!.contains(target)
        )
      )
        return;
      const label = normalize(heading?.textContent?.trim() ?? "") || fallback;
      const title = label === "PrizeCheck" ? label : `${label} · PrizeCheck`;
      if (document.title !== title) document.title = title;
    };
    update();
    const observer = new MutationObserver(update);
    // Written again once the page is shown.
    observer.observe(page, { attributeFilter: ["data-withheld"] });
    if (root)
      observer.observe(root, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    return () => {
      observer.disconnect();
      document.title = "PrizeCheck";
    };
  }, [key, fallback]);
}
