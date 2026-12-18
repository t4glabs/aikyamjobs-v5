/**
 * Site-wide notice above the navbar, for the 2026 year-end break.
 *
 * It takes itself down: from the end of 3 January 2027 (IST) it renders
 * nothing. Most pages render on every request, and the rest at least
 * hourly (the Site Settings fetch revalidates every hour), so no deploy is
 * needed to remove it. Delete this file and its line in app/layout.tsx at
 * the next deploy after that.
 */

const SHOW_UNTIL = Date.parse('2027-01-04T00:00:00+05:30');
const CONTACT_EMAIL = 'shemeer@aikyamhq.com';

function noticeIsLive() {
  return Date.now() < SHOW_UNTIL;
}

export default function SiteNotice() {
  if (!noticeIsLive()) return null;

  return (
    <div className="bg-[var(--brand)] text-white">
      <p className="container mx-auto px-4 py-2.5 text-center text-[13px] leading-snug sm:text-sm">
        <span className="font-semibold">aikyam jobs is on a year-end break until 3 January.</span>{' '}
        You can still apply for jobs. For urgent queries, not about applications, email{' '}
        <a
          href={`mailto:${CONTACT_EMAIL}`}
          className="font-semibold underline underline-offset-2 hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          {CONTACT_EMAIL}
        </a>
        .
      </p>
    </div>
  );
}
