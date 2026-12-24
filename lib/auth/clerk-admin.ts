import type { SupabaseClient } from "@supabase/supabase-js";
import type { clerkClient } from "@clerk/nextjs/server";

type ClerkUsers = Pick<Awaited<ReturnType<typeof clerkClient>>["users"], "getUser" | "updateUserMetadata">;

/** Kept in the user's private metadata while Clerk is the reason they are an owner. */
interface ClerkGrant {
  /** The sub-admin permissions they had before, to go back to; null = they were a learner. */
  before: string[] | null;
}

/**
 * Makes `profiles` follow the role set in Clerk (Users → Metadata → Public):
 * `{ "role": "admin" }` makes the person a full owner, and deleting it puts them back
 * to what they were. The database rules, checkout and admin panel all read `profiles`,
 * so that is where the access has to live.
 *
 * Owners who did not get their access from Clerk carry no grant and are never touched.
 * Public and private metadata can only be written from the Clerk dashboard or with the
 * secret key, never by the user. Returns whether the access changed.
 */
export async function syncClerkAdmin(sb: SupabaseClient, users: ClerkUsers, userId: string): Promise<boolean> {
  const user = await users.getUser(userId);
  const wanted = user.publicMetadata.role === "admin";
  const grant = user.privateMetadata.adminFromClerk as ClerkGrant | undefined;
  if (!wanted && !grant) return false;

  const { data: row, error } = await sb.from("profiles").select("is_admin, permissions").eq("id", userId).maybeSingle();
  if (error) throw error;
  const owner = !!row?.is_admin && row.permissions == null;

  if (wanted) {
    if (owner) return false;
    // The grant goes first: if the next step fails, a retry completes it. The other way
    // round would leave an owner whom deleting the role can no longer remove.
    if (!grant) {
      const before: ClerkGrant["before"] = row?.is_admin ? row.permissions : null;
      await users.updateUserMetadata(userId, { privateMetadata: { adminFromClerk: { before } } });
    }
    if (!row) {
      // Given the role before their first visit.
      const email = user.primaryEmailAddress?.emailAddress ?? "";
      const created = await sb
        .from("profiles")
        .upsert({ id: userId, email, name: user.fullName || email.split("@")[0] || "Admin" }, { onConflict: "id", ignoreDuplicates: true });
      if (created.error) throw created.error;
    }
    await setAccess(sb, userId, { is_admin: true, permissions: null });
    return true;
  }

  const before = grant?.before ?? null;
  if (owner) await setAccess(sb, userId, { is_admin: before !== null, permissions: before });
  await users.updateUserMetadata(userId, { privateMetadata: { adminFromClerk: null } });
  return owner;
}

async function setAccess(sb: SupabaseClient, userId: string, access: { is_admin: boolean; permissions: string[] | null }) {
  const { error } = await sb.from("profiles").update(access).eq("id", userId);
  if (error) throw error;
}
