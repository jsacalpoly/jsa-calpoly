// Supabase Edge Function: makes the public JSA Google Calendar match the `calendar_events` table.
//
// The admin page calls this after a calendar change. It only does anything for a signed-in admin. It writes to Google
// as a service account, whose key is kept here as a Supabase secret (GOOGLE_SERVICE_ACCOUNT) and never put in the
// website's code.
//
// Setup: see docs/updating-content.md ("Google Calendar sync").

import { createClient } from "npm:@supabase/supabase-js@2";
import type { Row } from "./events.ts";
import { readAll, syncCalendar, withRetry, type Google } from "./sync.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

/** Logs why the settings are wrong and tells the admin page. */
const misconfigured = (error: string) => {
  console.error(error);
  return reply(500, { error });
};

const base64url = (data: string | ArrayBuffer) => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
};

/** Signs in as the service account and returns an access token that lasts an hour. */
async function accessToken(account: { client_email: string; private_key: string }) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/calendar.events",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  };
  const unsigned = `${base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64url(JSON.stringify(claims))}`;
  const der = Uint8Array.from(atob(account.private_key.replace(/-----[^-]+-----|\s/g, "")), (c) => c.charCodeAt(0));
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("pkcs8", der, algorithm, false, ["sign"]);
  const signature = await crypto.subtle.sign(algorithm, key, new TextEncoder().encode(unsigned));
  const response = await fetch(claims.aud, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${base64url(signature)}`,
    }),
  });
  if (!response.ok) throw new Error(`Google sign-in answered ${response.status}`);
  return (await response.json()).access_token as string;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });
  if (request.method !== "POST") return reply(405, { error: "POST only" });

  // Act as the person who called, so the database's own admin check decides who is allowed.
  const client = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: request.headers.get("Authorization") ?? "" } },
  });
  const { data: isAdmin, error } = await client.rpc("is_admin");
  if (error || isAdmin !== true) return reply(403, { error: "Admins only" });

  const calendarId = Deno.env.get("GOOGLE_CALENDAR_ID");
  let account: { client_email?: string; private_key?: string } | null;
  try {
    account = JSON.parse(Deno.env.get("GOOGLE_SERVICE_ACCOUNT") ?? "{}");
  } catch {
    return misconfigured("GOOGLE_SERVICE_ACCOUNT is not the key file's JSON");
  }
  if (!calendarId) return misconfigured("GOOGLE_CALENDAR_ID is not set");
  const { client_email, private_key } = account ?? {};
  if (!client_email || !private_key) return misconfigured("GOOGLE_SERVICE_ACCOUNT is not set to the key file");

  // A failed read throws before anything is written: it must never look like an empty calendar.
  const loadRows = () =>
    readAll<Row>((from) =>
      client
        .from("calendar_events")
        .select("*")
        .order("id")
        .range(from, from + 999),
    );

  try {
    const token = await accessToken({ client_email, private_key });
    const google: Google = withRetry(async (method, path, body) => {
      const response = await fetch(`https://www.googleapis.com/calendar/v3${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await response.json().catch(() => ({})); // a delete answers with no body
      if (!response.ok) console.warn(method, path, response.status, JSON.stringify(data));
      return { status: response.status, data };
    });
    // Stop well before Supabase cuts the function off; the admin page calls again for the rest.
    const stopAt = Date.now() + 100_000;
    return reply(200, await syncCalendar(loadRows, calendarId, google, () => Date.now() > stopAt));
  } catch (error) {
    console.error(error);
    return reply(502, { error: error instanceof Error ? error.message : "The sync failed" });
  }
});
