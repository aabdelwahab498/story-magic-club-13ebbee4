// One-off catalog creation: creates the two missing recurring subscription
// products (Growth, Pro) in the connected Paddle account and returns the IDs.
// Writes NOTHING to the database. Uses the existing PADDLE_API_KEY +
// PADDLE_ENVIRONMENT secrets, same account/environment as the current integration.
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';

const BASE_PRODUCTS: Array<{ key: string; name: string; description: string; amountUsd: number }> = [
  { key: 'growth', name: 'Najmah Growth', description: 'Najmah Growth monthly subscription', amountUsd: 19 },
  { key: 'pro', name: 'Najmah Pro', description: 'Najmah Pro monthly subscription', amountUsd: 39 },
];

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const apiKey = Deno.env.get('PADDLE_API_KEY');
  const env = (Deno.env.get('PADDLE_ENVIRONMENT') ?? 'sandbox').toLowerCase();
  if (!apiKey) {
    return new Response(JSON.stringify({ error: 'paddle_api_key_missing' }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
  const base = env === 'production'
    ? 'https://api.paddle.com'
    : 'https://sandbox-api.paddle.com';

  const results: Record<string, unknown> = { environment: env === 'production' ? 'production' : 'sandbox' };

  for (const p of BASE_PRODUCTS) {
    try {
      const prodRes = await fetch(`${base}/products`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: p.name,
          description: p.description,
          tax_category: 'standard',
          type: 'standard',
        }),
      });
      const prodJson = await prodRes.json();
      if (!prodRes.ok) {
        results[p.key] = { error: 'product_create_failed', status: prodRes.status, details: prodJson };
        continue;
      }
      const productId = prodJson?.data?.id as string;

      const priceRes = await fetch(`${base}/prices`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          product_id: productId,
          description: `${p.name} — Monthly USD`,
          unit_price: { amount: String(Math.round(p.amountUsd * 100)), currency_code: 'USD' },
          billing_cycle: { interval: 'month', frequency: 1 },
          quantity: { minimum: 1, maximum: 1 },
          tax_mode: 'account_setting',
        }),
      });
      const priceJson = await priceRes.json();
      if (!priceRes.ok) {
        results[p.key] = { productId, error: 'price_create_failed', status: priceRes.status, details: priceJson };
        continue;
      }
      results[p.key] = { productId, priceId: priceJson?.data?.id as string, amount_usd: p.amountUsd };
    } catch (e) {
      results[p.key] = { error: (e as Error).message };
    }
  }

  return new Response(JSON.stringify(results), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
});
