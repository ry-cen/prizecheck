/**
 * The two notices Riot Games requires of an app that shows Riftbound cards (#1094). Each is Riot's wording, unchanged but
 * for the product's name: section 6 of the Legal Jibber Jabber (https://www.riotgames.com/en/legal), which
 * https://developer.riotgames.com/docs/riftbound asks for, then the boilerplate of the general policies
 * (https://developer.riotgames.com/policies/general).
 */
const NOTICES = [
  `PrizeCheck was created under Riot Games' "Legal Jibber Jabber" policy using assets owned by Riot Games. Riot Games does not endorse or sponsor this project.`,
  `PrizeCheck isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc.`,
];

/** Every page shows one: above the cards where more of them load as the collector scrolls, else at the page's end. */
export function RiotNotice({ className = "" }: { className?: string }) {
  return (
    <section
      aria-label="Riot Games notices"
      data-no-marquee=""
      className={`flex flex-col gap-1 text-caption text-text-subtle ${className}`}
    >
      {NOTICES.map((notice) => (
        <p key={notice} className="m-0">
          {notice}
        </p>
      ))}
    </section>
  );
}
