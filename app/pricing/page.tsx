import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { fetchPricing } from "@/lib/payments/pricing";
import { fetchSiteContentServer } from "@/lib/supabase/server";
import { DEFAULT_SITE_CONTENT } from "@/lib/types";
import { PricingClient } from "./PricingClient";

export const metadata: Metadata = {
  title: "Pricing and plans",
  description:
    "LEAP Coach pricing for students, professionals, and entrepreneurs or CXOs: pay per coaching topic or unlock full access to Prof. Vishal Gupta's leadership lessons.",
  alternates: { canonical: "/pricing" },
};

// Render per-request so a price change in Admin → Plans & Coupons reflects immediately,
// and so the correct admin-set price is in the first server paint (no client-load flash).
export const dynamic = "force-dynamic";

export default async function PricingPage() {
  const [initialPricing, content] = await Promise.all([fetchPricing(), fetchSiteContentServer()]);
  if (initialPricing.freeMode) redirect("/courses"); // beta switch (Admin → Plans & Coupons)
  return <PricingClient initialPricing={initialPricing} initialFaqs={(content ?? DEFAULT_SITE_CONTENT).pricingFaqs} />;
}
