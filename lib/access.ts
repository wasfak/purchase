import { currentUser } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";

// Emails allowed to see the admin Dashboard. Configure as a comma-separated
// list in DASHBOARD_ALLOWED_EMAILS (see .env.local). Matching is
// case-insensitive and ignores surrounding whitespace.
const ALLOWED_EMAILS = (process.env.DASHBOARD_ALLOWED_EMAILS ?? "")
  .split(",")
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);

export function isAllowedDashboardEmail(
  email: string | null | undefined,
): boolean {
  if (!email) return false;
  return ALLOWED_EMAILS.includes(email.toLowerCase());
}

/** The current user's primary email address, or null if not signed in. */
async function currentUserEmail(): Promise<string | null> {
  try {
    const user = await currentUser();
    if (!user) return null;
    const primary = user.emailAddresses.find(
      (e) => e.id === user.primaryEmailAddressId,
    );
    return (primary ?? user.emailAddresses[0])?.emailAddress ?? null;
  } catch {
    // currentUser() throws on requests that aren't covered by clerkMiddleware
    // (e.g. asset routes like /sw.js that the proxy matcher excludes but which
    // still render the root layout). Treat those as "not allowed" rather than
    // crashing the whole layout.
    return null;
  }
}

/** Whether the signed-in user is allowed to see the Dashboard. */
export async function canViewDashboard(): Promise<boolean> {
  return isAllowedDashboardEmail(await currentUserEmail());
}

// Emails allowed to use the whole site. Everyone else is limited to the
// Contracts page. Configure as a comma-separated list in FULL_ACCESS_EMAILS.
const FULL_ACCESS_EMAILS = (process.env.FULL_ACCESS_EMAILS ?? "")
  .split(",")
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);

/**
 * Whether the signed-in user may access every tab (not just Contracts). The
 * privileged group is the union of FULL_ACCESS_EMAILS and the dashboard
 * allow-list — anyone in either list sees the full site.
 */
export async function hasFullAccess(): Promise<boolean> {
  const email = await currentUserEmail();
  if (!email) return false;
  const normalized = email.toLowerCase();
  return (
    FULL_ACCESS_EMAILS.includes(normalized) ||
    ALLOWED_EMAILS.includes(normalized)
  );
}

/**
 * Server-component guard for restricted pages: users without full access are
 * sent to the Contracts page, the only one they're allowed to use.
 */
export async function requireFullAccess(): Promise<void> {
  if (await hasFullAccess()) return;
  redirect((await isOrdersReviewOnly()) ? "/orders-review" : "/contracts");
}

// Emails allowed to use the "Mr. Fahmy" mode inside the Contracts page. This is
// a STANDALONE allow-list — being here grants ONLY the Fahmy mode, never full
// access or any other page. Two are built in; extra ones can be added via the
// FAHMY_EMAILS env var (comma-separated).
const FAHMY_EMAILS = [
  "wasaserr@gmail.com",
  "ahmdfhmy2023@gmail.com",
  ...(process.env.FAHMY_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean),
];

export function isFahmyEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  return FAHMY_EMAILS.includes(email.toLowerCase());
}

/**
 * Whether the signed-in user may use the "Mr. Fahmy" sales-analysis mode. This
 * is deliberately separate from {@link hasFullAccess}: a Fahmy-only user still
 * sees just the Contracts page and gets no other privileges.
 */
export async function canUseFahmy(): Promise<boolean> {
  return isFahmyEmail(await currentUserEmail());
}

// Emails allowed to open the Inspire page WITHOUT full access. Standalone like
// FAHMY_EMAILS: grants only /inspire (plus the pages open to everyone). Extra
// ones can be added via the INSPIRE_EMAILS env var (comma-separated).
const INSPIRE_EMAILS = [
  "wafaaelshouratarshouby@gmail.com",
  ...(process.env.INSPIRE_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean),
];

/** Whether the signed-in user may open the Inspire page. */
export async function canUseInspire(): Promise<boolean> {
  if (await hasFullAccess()) return true;
  const email = await currentUserEmail();
  return !!email && INSPIRE_EMAILS.includes(email.toLowerCase());
}

/** Guard for /inspire: full-access users plus the Inspire allow-list. */
export async function requireInspireAccess(): Promise<void> {
  if (await canUseInspire()) return;
  await requireFullAccess(); // redirects to the user's own page
}

// Emails allowed to update / delete ANY saved contract (everyone can already
// view them; owners can always edit their own). Extra ones can be added via the
// CONTRACT_EDITOR_EMAILS env var (comma-separated). Grants nothing else.
const CONTRACT_EDITOR_EMAILS = [
  "noha.khairy810@gmail.com",
  ...(process.env.CONTRACT_EDITOR_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean),
];

/** Whether the signed-in user may edit every user's saved contracts. */
export async function canEditAllContracts(): Promise<boolean> {
  const email = await currentUserEmail();
  return !!email && CONTRACT_EDITOR_EMAILS.includes(email.toLowerCase());
}

// Emails restricted to ONLY the مراجعة اوردرات (/orders-review) page — they
// can't open Contracts, Winter or anything else. Extra ones can be added via
// the ORDERS_REVIEW_EMAILS env var (comma-separated). A full-access email listed
// here keeps full access.
const ORDERS_REVIEW_EMAILS = [
  ...(process.env.ORDERS_REVIEW_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean),
];

/** Whether the signed-in user is limited to the Orders Review page only. */
export async function isOrdersReviewOnly(): Promise<boolean> {
  const email = await currentUserEmail();
  if (!email || !ORDERS_REVIEW_EMAILS.includes(email.toLowerCase())) {
    return false;
  }
  return !(await hasFullAccess());
}

// Emails that get the Orders Review page ON TOP OF their normal access (unlike
// ORDERS_REVIEW_EMAILS, which locks the user to that one page). Extra ones can
// be added via the ORDERS_REVIEW_EXTRA_EMAILS env var (comma-separated).
const ORDERS_REVIEW_EXTRA_EMAILS = [
  "wafaaelshouratarshouby@gmail.com",
  ...(process.env.ORDERS_REVIEW_EXTRA_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean),
];

/** Whether the signed-in user may open the Orders Review page. */
export async function canUseOrdersReview(): Promise<boolean> {
  if ((await hasFullAccess()) || (await isOrdersReviewOnly())) return true;
  const email = await currentUserEmail();
  return !!email && ORDERS_REVIEW_EXTRA_EMAILS.includes(email.toLowerCase());
}

/**
 * Guard for the pages open to every signed-in user (Contracts, Winter):
 * orders-review-only users are sent back to their one page.
 */
export async function blockOrdersReviewOnly(): Promise<void> {
  if (await isOrdersReviewOnly()) redirect("/orders-review");
}

// Super-admin emails allowed to run destructive, cross-user maintenance (e.g.
// wiping every other user's orders to hand the system to new users). Configure
// as a comma-separated list in ADMIN_EMAILS. Keep this list tiny.
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS ?? "")
  .split(",")
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);

export function isAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  return ADMIN_EMAILS.includes(email.toLowerCase());
}

/** Whether the signed-in user is a super-admin. */
export async function currentUserIsAdmin(): Promise<boolean> {
  return isAdminEmail(await currentUserEmail());
}
