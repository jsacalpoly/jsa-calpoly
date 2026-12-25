import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabase } from "../lib/supabase";
import { initAlbums } from "./admin-albums";
import { initCalendar } from "./admin-calendar";
import { initProjects } from "./admin-projects";

// The admin page: who is waiting, who is a member, who is an admin, and buttons to change that.
// Admins only. Anyone else is sent to the home page. The database enforces the same rule (see supabase/schema.sql).

type Status = "pending" | "approved" | "admin";
interface Person {
  id: string;
  email: string;
  full_name: string | null;
  status: Status;
  created_at: string;
  locked_admin: boolean;
}

const tabs: Record<Status, { title: string; desc: string; dateHeading: string; datePrefix: string; empty: string }> = {
  pending: {
    title: "Pending requests",
    desc: "Signed in and waiting for access.",
    dateHeading: "REQUESTED",
    datePrefix: "Requested",
    empty: "No one is waiting for access.",
  },
  approved: {
    title: "Members",
    desc: "Can open every album.",
    dateHeading: "JOINED",
    datePrefix: "Joined",
    empty: "No members yet.",
  },
  admin: {
    title: "Admins",
    desc: "Can approve people and open every album.",
    dateHeading: "JOINED",
    datePrefix: "Joined",
    empty: "No admins.",
  },
};

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const root = $("[data-admin]");
const rowsEl = $("[data-rows]");
const emptyEl = $("[data-empty]");
const errorEl = $("[data-error]");
const searchEl = $<HTMLInputElement>("[data-search]");
const approveAll = $<HTMLButtonElement>("[data-approve-all]");
const rowTemplate = $<HTMLTemplateElement>("[data-row-template]");
const buttonTemplate = $<HTMLTemplateElement>("[data-button-template]");

const goHome = () => location.replace("/");

const supabase = getSupabase();
let me = "";
let people: Person[] = [];
let tab: Status = "pending";
let busy = false;

const showError = (message: string) => {
  errorEl.textContent = message;
  errorEl.hidden = false;
};

// "Dec 18", with the year added when it is not this year.
const formatDate = (iso: string) => {
  const date = new Date(iso);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: sameYear ? undefined : "numeric" });
};

const label = (person: Person) => person.full_name || person.email.split("@")[0];

// ---------- Drawing ----------

const makeButton = (text: string, kind: "primary" | "danger" | "plain", onClick: () => void) => {
  const button = buttonTemplate.content.firstElementChild!.cloneNode(true) as HTMLButtonElement;
  button.textContent = text;
  if (kind !== "plain") button.classList.add(`btn--${kind}`);
  button.addEventListener("click", onClick);
  return button;
};

const render = () => {
  const counts: Record<Status, number> = { pending: 0, approved: 0, admin: 0 };
  for (const person of people) counts[person.status] += 1;
  for (const status of Object.keys(counts) as Status[])
    $(`[data-count="${status}"]`).textContent = String(counts[status]);
  document.querySelectorAll<HTMLElement>("[data-tab]").forEach((button) => {
    button.setAttribute("aria-current", String(button.dataset.tab === tab));
  });

  const copy = tabs[tab];
  $("[data-panel-title]").textContent = copy.title;
  $("[data-panel-desc]").textContent = copy.desc;
  $("[data-date-heading]").textContent = copy.dateHeading;

  const query = searchEl.value.trim().toLowerCase();
  const inTab = people.filter((person) => person.status === tab);
  const shown = inTab.filter(
    (person) =>
      !query || person.email.toLowerCase().includes(query) || (person.full_name ?? "").toLowerCase().includes(query),
  );

  rowsEl.replaceChildren(
    ...shown.map((person) => {
      const row = rowTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
      row.querySelector("[data-name]")!.textContent = label(person) + (person.id === me ? " (you)" : "");
      row.querySelector("[data-email]")!.textContent = person.email;
      row.querySelector("[data-date-prefix]")!.textContent = copy.datePrefix;
      row.querySelector("[data-date]")!.textContent = formatDate(person.created_at);
      row.toggleAttribute("data-locked", person.locked_admin);
      row.querySelector("[data-actions]")!.append(...actionsFor(person, counts.admin));
      return row;
    }),
  );
  // The last row's rule would double up with the panel footer.
  const last = rowsEl.lastElementChild as HTMLElement | null;
  if (last) last.style.borderBottom = "0";

  emptyEl.hidden = shown.length > 0;
  emptyEl.textContent = query && inTab.length > 0 ? "No one matches that search." : copy.empty;
  $("[data-foot-count]").textContent =
    query && inTab.length > 0
      ? `Showing ${shown.length} of ${inTab.length}`
      : `${inTab.length} ${inTab.length === 1 ? "person" : "people"}`;
  approveAll.hidden = !(tab === "pending" && inTab.length > 1);
  approveAll.textContent = `Approve all ${inTab.length}`;
};

const actionsFor = (person: Person, adminCount: number) => {
  if (person.status === "pending") {
    return [
      makeButton("Approve", "primary", () => change(person, "approved")),
      makeButton("Deny", "plain", () => remove(person)),
    ];
  }
  if (person.status === "approved") {
    return [
      makeButton("Make admin", "plain", () => change(person, "admin")),
      makeButton("Remove", "danger", () => change(person, "pending")),
    ];
  }
  const demote = makeButton("Demote", "plain", () => change(person, "approved"));
  if (person.locked_admin) {
    demote.disabled = true;
    demote.title = "This admin is locked.";
  } else if (adminCount <= 1) {
    demote.disabled = true;
    demote.title = "There must always be at least one admin.";
  }
  return [demote];
};

// ---------- Changes ----------

// Runs one change at a time. The database has the last word: a change it refuses (like removing the last admin)
// comes back as an error and the list stays as it was.
const run = async (job: () => PromiseLike<{ error: { message: string } | null; data: unknown[] | null }>) => {
  if (busy) return false;
  busy = true;
  errorEl.hidden = true;
  rowsEl.querySelectorAll("button").forEach((button) => (button.disabled = true));
  approveAll.disabled = true;
  const { error, data } = await job();
  busy = false;
  approveAll.disabled = false;
  if (error || !data || data.length === 0) {
    showError(error?.message ?? "That didn’t go through. Please try again.");
    render();
    return false;
  }
  return true;
};

const change = async (person: Person, status: Status) => {
  const ok = await run(() => supabase!.from("profiles").update({ status }).eq("id", person.id).select());
  if (!ok) return;
  person.status = status;
  // An admin who demotes themselves has nothing left to do here.
  if (person.id === me && status !== "admin") return goHome();
  render();
};

// Deny: the request is removed. If they sign in again they show up as a new request.
const remove = async (person: Person) => {
  const ok = await run(() => supabase!.from("profiles").delete().eq("id", person.id).select());
  if (!ok) return;
  people = people.filter((other) => other.id !== person.id);
  render();
};

const approveEveryone = async () => {
  const ok = await run(() =>
    supabase!.from("profiles").update({ status: "approved" }).eq("status", "pending").select(),
  );
  if (!ok) return;
  people.forEach((person) => {
    if (person.status === "pending") person.status = "approved";
  });
  render();
};

// ---------- Start ----------

const start = async (client: SupabaseClient) => {
  const {
    data: { session },
  } = await client.auth.getSession();
  if (!session) return goHome();

  const { data: profile } = await client.from("profiles").select("status").eq("id", session.user.id).maybeSingle();
  if (profile?.status !== "admin") return goHome();
  me = session.user.id;

  const columns = "id, email, full_name, status, created_at";
  const load = (select: string) => client.from("profiles").select(select).order("created_at", { ascending: true });
  let result = await load(`${columns}, locked_admin`);
  // The locked_admin column only exists after the latest supabase/schema.sql has been run. Carry on without it.
  if (result.error) result = await load(columns);
  if (result.error || !result.data) return goHome();
  people = (result.data as unknown as Partial<Person>[]).map(
    (person) => ({ locked_admin: false, ...person }) as Person,
  );

  $("[data-admin-email]").textContent = session.user.email ?? "";
  $("[data-admin-signout]").addEventListener("click", async () => {
    await client.auth.signOut();
    goHome();
  });
  document.querySelectorAll<HTMLElement>("[data-tab]").forEach((button) =>
    button.addEventListener("click", () => {
      tab = button.dataset.tab as Status;
      render();
    }),
  );
  searchEl.addEventListener("input", render);
  approveAll.addEventListener("click", () => void approveEveryone());

  // People / Editing, and inside Editing the Calendar / Albums / Projects tabs. The choice is kept in the address
  // (#editing, #editing-albums, #editing-projects) so a refresh stays where you were.
  let editing = "calendar";
  const showGroup = (group: string) => {
    document.querySelectorAll<HTMLElement>("[data-group-panel]").forEach((panel) => {
      panel.hidden = panel.dataset.groupPanel !== group;
    });
    document.querySelectorAll<HTMLElement>("[data-group]").forEach((button) => {
      button.setAttribute("aria-current", String(button.dataset.group === group));
    });
    const hash = editing === "calendar" ? "#editing" : `#editing-${editing}`;
    history.replaceState(null, "", group === "editing" ? hash : location.pathname);
  };
  const showEditingTab = (name: string) => {
    editing = name;
    document.querySelectorAll<HTMLElement>("[data-etab-panel]").forEach((panel) => {
      panel.hidden = panel.dataset.etabPanel !== name;
    });
    document.querySelectorAll<HTMLElement>("[data-etab]").forEach((button) => {
      button.setAttribute("aria-current", String(button.dataset.etab === name));
    });
    showGroup("editing");
  };
  document
    .querySelectorAll<HTMLElement>("[data-etab]")
    .forEach((button) => button.addEventListener("click", () => showEditingTab(button.dataset.etab!)));
  document
    .querySelectorAll<HTMLElement>("[data-group]")
    .forEach((button) => button.addEventListener("click", () => showGroup(button.dataset.group!)));
  initAlbums(client);
  initCalendar(client);
  initProjects(client);
  if (location.hash === "#editing-albums") showEditingTab("albums");
  else if (location.hash === "#editing-projects") showEditingTab("projects");
  else if (location.hash === "#editing") showGroup("editing");

  render();
  root.dataset.state = "ready";
};

if (supabase) void start(supabase);
else goHome();
