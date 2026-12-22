// A cheap check that runs on every page: does this browser hold a Supabase sign-in? It only looks at local storage,
// so pages for visitors who never signed in do not have to load the Supabase client at all.
export function hasStoredSession(): boolean {
  const url = import.meta.env.PUBLIC_SUPABASE_URL;
  if (!url) return false;
  try {
    // supabase-js keeps the session under "sb-<project>-auth-token", where <project> is the first part of the host.
    return localStorage.getItem(`sb-${new URL(url).hostname.split(".")[0]}-auth-token`) !== null;
  } catch {
    return false;
  }
}
