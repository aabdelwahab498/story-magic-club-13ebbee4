// READ-ONLY verification: confirms the stored PADDLE_API_KEY is accepted and that
// the three manually created products/prices exist with expected amounts/cycles.
// Creates or modifies NOTHING in Paddle or the database.
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';

const EXPECTED: Array<{ key: string; productId: string; priceId: string; amountCents: string }> = [
  { key: 'parent', productId: 'pro_01m411kfapt5j9pz5ca8z5k28y', priceId: 'pri_01m411v3t76kamatqfvmpbac3d', amountCents: '900' },
  { key: 'growth', productId: 'pro_01m412022dapekaa9g3g48qs2b', priceId: 'pri_01m4122jjm2z74w9a51cwqvyv0', amountCents: '1900' },
  { key: 'pro', productId: 'pro_01m412582radqwzhxwg9wsyger', priceId: 'pri_01m4127c653awk0yvjfp8kxx2z', amountCents: '3900' },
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
  const base = env === 'production' ? 'https://api.paddle.com' : 'https://sandbox-api.paddle.com';
  const headers = { Authorization: `Bearer ${apiKey}` };

  const results: Record<string, unknown> = { environment: env === 'production' ? 'production' : 'sandbox' };

  for (const item of EXPECTED) {
    try {
      const prodRes = await fetch(`${base}/products/${item.productId}`, { headers });
      const prodJson = await prodRes.json().catch(() => ({}));
      if (!prodRes.ok) {
        results[item.key] = { product: { ok: false, status: prodRes.status, error: prodJson?.error?.code ?? prodJson } };
        continue;
      }
      const product = prodJson?.data;

      const priceRes = await fetch(`${base}/prices/${item.priceId}`, { headers });
      const priceJson = await priceRes.json().catch(() => ({}));
      if (!priceRes.ok) {
        results[item.key] = {
          product: { ok: true, id: product?.id, name: product?.name, status: product?.status },
          price: { ok: false, status: priceRes.status, error: priceJson?.error?.code ?? priceJson },
        };
        continue;
      }
      const price = priceJson?.data;
      const billing = price?.billing_cycle;
      const amount = price?.unit_price?.amount;
      const currency = price?.unit_price?.currency_code;

      results[item.key] = {
        product: { ok: true, id: product?.id, name: product?.name, status: product?.status },
        price: {
          ok: true,
          id: price?.id,
          status: price?.status,
          product_id: price?.product_id,
          amount,
          currency,
          billing_cycle: billing,
          matches: {
            belongs_to_product: price?.product_id === item.productId,
            amount: amount === item.amountCents,
            currency_usd: currency === 'USD',
            monthly: billing?.interval === 'month' && Number(billing?.frequency) === 1,
            no_trial: !price?.trial_period,
          },
        },
      };
    } catch (e) {
      results[item.key] = { error: (e as Error).message };
    }
  }

  return new Response(JSON.stringify(results), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
});
