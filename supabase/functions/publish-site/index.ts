// Supabase Edge Function: rebuilds the live site, so album edits made on /admin reach the Photos page.
//
// The admin page calls this after an edit is saved. It only does anything for a signed-in admin, then asks Cloudflare
// to run the site's build by calling a deploy hook. The hook's address works like a password, so it is kept here as a
// Supabase secret (DEPLOY_HOOK_URL) and never put in the website's code.
//
// Setup: see docs/updating-content.md ("Publishing album edits").

import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// Edits come in bursts (an admin changes several albums), and one build covers them all, so build at most every 30s.
let lastBuild = 0;

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });
  if (request.method !== "POST") return reply(405, { error: "POST only" });

  const hook = Deno.env.get("DEPLOY_HOOK_URL");
  if (!hook) return reply(500, { error: "DEPLOY_HOOK_URL is not set" });

  // Act as the person who called, so the database's own admin check decides who is allowed.
  const client = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: request.headers.get("Authorization") ?? "" } },
  });
  const { data: isAdmin, error } = await client.rpc("is_admin");
  if (error || isAdmin !== true) return reply(403, { error: "Admins only" });

  if (Date.now() - lastBuild < 30_000) return reply(200, { started: false, reason: "A build just started" });
  const response = await fetch(hook, { method: "POST" });
  if (!response.ok) return reply(502, { error: `Cloudflare answered ${response.status}` });
  lastBuild = Date.now();
  return reply(200, { started: true });
});
