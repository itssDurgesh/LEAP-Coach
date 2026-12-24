import { NextResponse, type NextRequest } from "next/server";
import { clerkClient } from "@clerk/nextjs/server";
import { verifyWebhook, type WebhookEvent } from "@clerk/nextjs/webhooks";
import { getServiceClient } from "@/lib/supabase/admin";
import { syncClerkAdmin } from "@/lib/auth/clerk-admin";
import { apiError, logError } from "@/lib/api/errors";

export const runtime = "nodejs";

/**
 * POST /api/clerk/webhook: Clerk calls this when a user changes, so an admin role set
 * or deleted in the Clerk dashboard takes effect at once, even while that person has
 * the site open. Needs CLERK_WEBHOOK_SIGNING_SECRET and the `user.updated` event.
 */
export async function POST(req: NextRequest) {
  let evt: WebhookEvent;
  try {
    evt = await verifyWebhook(req);
  } catch (e) {
    logError("clerk/webhook:verify", e);
    return apiError(400, "Invalid signature.");
  }
  if (evt.type !== "user.updated") return NextResponse.json({ ok: true });

  const sb = getServiceClient();
  if (!sb) return apiError(503, "Server not configured for this action.");
  try {
    const { users } = await clerkClient();
    await syncClerkAdmin(sb, users, evt.data.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    logError("clerk/webhook", e);
    return apiError(500, "Could not apply the change."); // Clerk retries
  }
}
