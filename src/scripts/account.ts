import { hasStoredSession } from "../lib/session-hint";

// The account links in the footer: "Sign in" for visitors, "Sign out" once signed in, and "Admin" for admins.
// Visitors who never signed in see "Sign in" straight away and nothing else loads.

const signIn = document.querySelector<HTMLElement>("[data-account-signin]");
const signOut = document.querySelector<HTMLElement>("[data-account-signout]");
const admin = document.querySelector<HTMLElement>("[data-account-admin]");

const loadSupabase = async () => (await import("../lib/supabase")).getSupabase();

signOut?.addEventListener("click", async () => {
  await (await loadSupabase())?.auth.signOut();
  location.reload();
});

const run = async () => {
  // Coming back from Google, the address carries a sign-in code that the Supabase client swaps for a session.
  // That has to happen on whatever page Google sent you to, so load it for the code as well.
  const returning = new URLSearchParams(location.search).has("code");
  if (!hasStoredSession() && !returning) return;
  // Signed in as far as this browser knows: do not flash "Sign in" while we check.
  if (signIn) signIn.hidden = true;

  const supabase = await loadSupabase();
  const session = supabase ? (await supabase.auth.getSession()).data.session : null;
  if (!supabase || !session) {
    if (signIn) signIn.hidden = false;
    return;
  }
  if (returning) history.replaceState(null, "", location.pathname + location.hash);

  const { data: profile } = await supabase.from("profiles").select("status").eq("id", session.user.id).maybeSingle();
  if (signOut) signOut.hidden = false;
  if (admin) admin.hidden = profile?.status !== "admin";
  // On phones, admins get Admin and Sign out together on a row of their own.
  if (profile?.status === "admin") document.querySelector(".site-footer__nav")?.classList.add("has-admin");
};

void run();
