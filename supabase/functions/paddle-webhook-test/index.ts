// Retired diagnostic: production must never sign fabricated billing events.
// Keep the endpoint inert rather than forwarding tests into live billing.
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  return new Response(JSON.stringify({ success: false, code: 'diagnostic_disabled' }), {
    status: 410,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
});
