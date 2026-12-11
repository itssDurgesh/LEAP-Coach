"use client";

import * as React from "react";
import { useApp } from "@/lib/store/AppProvider";
import { DEFAULT_SITE_CONTENT, type SiteContent } from "@/lib/types";

const Initial = React.createContext<SiteContent | null>(null);

/**
 * Hands the server-read home page text (Admin → Homepage) to every section, so
 * the first paint already shows the admin's words. Once the store has loaded,
 * sections read it instead, which also shows an admin's own edits at once.
 */
export function HomeContentProvider({ initial, children }: { initial: SiteContent | null; children: React.ReactNode }) {
  return <Initial.Provider value={initial}>{children}</Initial.Provider>;
}

export function useHomeContent(): SiteContent {
  const initial = React.useContext(Initial);
  const { siteContent, hydrated } = useApp();
  return !hydrated && initial ? initial : siteContent ?? DEFAULT_SITE_CONTENT;
}
