import { getSupabase } from "../lib/supabase";

// Decides what the Photos page shows: the sign-in card, a "waiting for approval" note, or the albums themselves.
// The links to the private albums are only ever sent to approved people, so the blur on the page is just for looks.

type State = "loading" | "signed-out" | "name" | "pending" | "approved";

const gate = document.querySelector<HTMLElement>("[data-gate]");
const content = document.querySelector<HTMLElement>("[data-gate-content]");
const supabase = getSupabase();

const setState = (state: State) => {
  if (!gate || !content) return;
  gate.dataset.state = state;
  // Locked albums cannot be tabbed to or clicked, and are skipped by screen readers.
  content.toggleAttribute("inert", state !== "approved");
};

// "Show all 26 albums" opens up the blurred part of the page; "Collapse" closes it again.
const toggle = document.querySelector<HTMLButtonElement>("[data-gate-toggle]");
const toggleLabel = toggle?.querySelector<HTMLElement>("[data-gate-toggle-label]");
toggle?.addEventListener("click", () => {
  if (!gate) return;
  const open = gate.dataset.open !== "true";
  gate.dataset.open = String(open);
  toggle.setAttribute("aria-expanded", String(open));
  if (toggleLabel) toggleLabel.textContent = open ? "Collapse" : (toggle.dataset.openLabel ?? "Show all albums");
});

// The sign-in button stays off until the privacy policy box is ticked.
const agree = document.querySelector<HTMLInputElement>("[data-gate-agree]");
const signIn = document.querySelector<HTMLButtonElement>("[data-gate-signin]");
const syncSignIn = () => {
  if (signIn) signIn.disabled = !supabase || !agree?.checked;
};
agree?.addEventListener("change", syncSignIn);
syncSignIn();

signIn?.addEventListener("click", async () => {
  if (!supabase || !agree?.checked) return;
  signIn.disabled = true;
  const { error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: `${location.origin}${location.pathname}` },
  });
  if (error) {
    signIn.disabled = false;
    const message = document.querySelector<HTMLElement>("[data-gate-error]");
    if (message) message.hidden = false;
  }
});

document.querySelectorAll<HTMLElement>("[data-gate-signout]").forEach((button) =>
  button.addEventListener("click", async () => {
    await supabase?.auth.signOut();
    location.reload();
  }),
);

// The name form: saved through a database function, then the page carries on as normal.
const nameForm = document.querySelector<HTMLFormElement>("[data-name-form]");
nameForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!supabase) return;
  const data = new FormData(nameForm);
  const submit = nameForm.querySelector<HTMLButtonElement>("button[type=submit]");
  const message = document.querySelector<HTMLElement>("[data-name-error]");
  if (submit) submit.disabled = true;
  if (message) message.hidden = true;
  const { error } = await supabase.rpc("set_my_name", {
    first: String(data.get("first") ?? ""),
    last: String(data.get("last") ?? ""),
  });
  if (submit) submit.disabled = false;
  if (error) {
    if (message) message.hidden = false;
    return;
  }
  await run();
});

// Private albums: each "Open album" button carries the album's name, and gets its link once we know it may.
const showAlbumLinks = async () => {
  if (!supabase) return;
  const { data } = await supabase.from("albums").select("slug, url");
  const links = new Map((data ?? []).map((row) => [row.slug as string, row.url as string]));
  document.querySelectorAll<HTMLAnchorElement>("[data-album-slug]").forEach((link) => {
    const href = links.get(link.dataset.albumSlug ?? "");
    if (!href) return;
    link.href = href;
    link.hidden = false;
  });
};

const run = async () => {
  if (!supabase) {
    setState("signed-out");
    return;
  }

  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) {
    setState("signed-out");
    return;
  }

  // Coming back from Google, the address still carries the sign-in code. Tidy it away.
  if (new URLSearchParams(location.search).has("code")) history.replaceState(null, "", location.pathname);

  const loadProfile = () =>
    supabase
      .from("profiles")
      .select("status, full_name, first_name, last_name")
      .eq("id", session.user.id)
      .maybeSingle();
  let { data: profile } = await loadProfile();
  if (!profile) {
    // Signed in before the tables existed, or an admin removed the request: ask for access again.
    await supabase.rpc("ensure_profile");
    ({ data: profile } = await loadProfile());
  }
  const name = profile?.full_name || session.user.email || "";
  document.querySelectorAll<HTMLElement>("[data-gate-name]").forEach((el) => (el.textContent = name));

  // Everyone gives a first and last name once, before anything else.
  if (!profile?.first_name?.trim() || !profile?.last_name?.trim()) {
    setState("name");
    return;
  }

  if (profile?.status === "approved" || profile?.status === "admin") {
    await showAlbumLinks();
    setState("approved");
  } else {
    setState("pending");
  }
};

// Finishing a Google sign-in takes a moment (the code in the address is swapped for a session), so wait for it.
supabase?.auth.onAuthStateChange((event) => {
  if (event === "SIGNED_IN") void run();
});
void run();
