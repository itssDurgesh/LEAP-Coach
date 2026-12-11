"use client";

import { useApp } from "@/lib/store/AppProvider";

/**
 * The professor's first quote from Admin → Homepage → Meet your mentor, for the
 * pages outside the home page that quote him (About, sign-in). Nothing when the
 * admin has removed every quote.
 */
export function ProfessorQuote({ className, bare }: { className?: string; bare?: boolean }) {
  const { siteContent } = useApp();
  const quote = siteContent.professorQuotes.find((q) => q.trim());
  if (!quote) return null;
  // `bare` leaves out the quote marks, for layouts that draw their own.
  return <span className={className}>{bare ? quote.trim() : <>&ldquo;{quote.trim()}&rdquo;</>}</span>;
}
