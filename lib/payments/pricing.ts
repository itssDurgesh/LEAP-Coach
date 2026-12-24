import "server-only"; // read server-side only — never bundle a Supabase client into the browser
import { createClient } from "@supabase/supabase-js";
import { DEFAULT_PRICING, type PricingTiers } from "@/lib/types";

/**
 * The live category-bundle prices, read straight from Supabase on the SERVER.
 *
 * This is the single source of truth for every price shown across the site. The pricing
 * page renders it server-side (so the admin-set value is correct on the very first paint —
 * no client round-trip, no flash of a placeholder), and the public `GET /api/pricing`
 * route returns it for any other surface.
 *
 * `pricing_tiers` is a singleton row (id = 1) that the admin editor upserts in place, so
 * admin edits always win. `DEFAULT_PRICING` is only a last-resort bootstrap fallback:
 * Supabase isn't configured (mock mode), or the row is missing on a brand-new install.
 * The `pricing read` RLS policy is public, so the anon key is enough (least privilege).
 */
export async function fetchPricing(): Promise<PricingTiers> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) return DEFAULT_PRICING; // mock mode — no DB configured

  try {
    const sb = createClient(url, anon, { auth: { persistSession: false } });
    // select("*") so an un-migrated optional column (e.g. show_upgrade_info) can't error the read.
    const { data } = await sb.from("pricing_tiers").select("*").eq("id", 1).maybeSingle();
    if (!data) return DEFAULT_PRICING;
    return {
      cat1: data.cat1 ?? DEFAULT_PRICING.cat1,
      cat2: data.cat2 ?? DEFAULT_PRICING.cat2,
      cat3: data.cat3 ?? DEFAULT_PRICING.cat3,
      perTopicFrom: data.per_topic_from ?? DEFAULT_PRICING.perTopicFrom,
      showUpgradeInfo: data.show_upgrade_info ?? true,
      freeMode: data.free_mode ?? false,
    };
  } catch {
    return DEFAULT_PRICING;
  }
}

/**
 * Whether the beta switch (Admin → Plans & Coupons) is on, for the first paint of the
 * menus and the sitemap. Cached for ten minutes, like the home page, so the root
 * layout can ask without making static pages dynamic; the store corrects it on load.
 */
export async function fetchFreeMode(): Promise<boolean> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) return false;
  try {
    const res = await fetch(`${url}/rest/v1/pricing_tiers?id=eq.1&select=*`, {
      headers: { apikey: anon },
      next: { revalidate: 600 },
    });
    const rows = (await res.json()) as { free_mode?: boolean }[];
    return res.ok && rows[0]?.free_mode === true;
  } catch {
    return false;
  }
}
