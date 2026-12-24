import { NextResponse } from "next/server";
import { auth, clerkClient } from "@clerk/nextjs/server";
import { isClerkConfigured } from "@/lib/clerk/config";
import { getServiceClient } from "@/lib/supabase/admin";
import { syncClerkAdmin } from "@/lib/auth/clerk-admin";
import { apiError, logError } from "@/lib/api/errors";
import { enforceRate } from "@/lib/api/rate-limit";

export const runtime = "nodejs";

/**
 * POST /api/auth/sync-admin: apply the caller's own Clerk role to their profile.
 * The app calls it at sign-in when the two disagree, so a role set in Clerk works
 * without the webhook (app/api/clerk/webhook), which does the same for any user at once.
 */
export async function POST(req: Request) {
  if (!isClerkConfigured) return apiError(503, "Sign-in is not configured.");
  const { userId } = await auth();
  if (!userId) return apiError(401, "Not authenticated.");

  const limited = enforceRate(req, "admin", userId);
  if (limited) return limited;

  const sb = getServiceClient();
  if (!sb) return apiError(503, "Server not configured for this action.");

  try {
    const { users } = await clerkClient();
    return NextResponse.json({ changed: await syncClerkAdmin(sb, users, userId) });
  } catch (e) {
    logError("auth/sync-admin", e);
    return apiError(500, "Could not check your access. Please try again.");
  }
}
