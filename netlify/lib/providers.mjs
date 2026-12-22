import { createHmac } from 'node:crypto';
import { safeEqual } from './crypto.mjs';

// Each provider can start a payment and later say, from its own server, whether that payment went through.
// A provider is offered to customers only when its keys are set in Netlify.

async function call(url, opts) {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

const wallid = {
  label: 'Pay by bank',
  enabled: env => Boolean(env.WALLID_KEY_ID && env.WALLID_KEY_SECRET),
  base: env => env.WALLID_API_BASE || 'https://payment-api.wallid.co/api/payment-gw/v1',
  headers: env => ({
    Authorization: 'Basic ' + Buffer.from(`${env.WALLID_KEY_ID}:${env.WALLID_KEY_SECRET}`).toString('base64'),
    'Content-Type': 'application/json',
  }),
  async create(env, order, origin) {
    const p = await call(this.base(env) + '/create', {
      method: 'POST',
      headers: this.headers(env),
      body: JSON.stringify({
        order_id: order.code,
        amount: order.amount,
        currency: order.currency,
        description: order.description,
        success_url: `${origin}/?unlock=${order.code}&tab=${order.tab}`,
        fail_url: `${origin}/?pay=cancelled&tab=${order.tab}`,
        country: 'GB',
        locale: 'en',
        items: [{
          name: order.description,
          category: 'Digital guide',
          price_minor: order.amount,
          image_url: `${origin}/og-image.jpg`,
          product_url: `${origin}/`,
        }],
      }),
    });
    return { paymentId: p.api_payment_id, url: p.payment_link };
  },
  async status(env, order) {
    const p = await call(`${this.base(env)}/status?apiPaymentId=${encodeURIComponent(order.paymentId)}`, { headers: this.headers(env) });
    if (p.status === 'FAILED' || p.status === 'EXPIRED') return 'failed';
    const matches = p.order_id === order.code && p.amount === order.amount && p.currency === order.currency;
    return p.status === 'SUCCESS' && matches ? 'paid' : 'pending';
  },
};

const stripe = {
  label: 'Apple Pay or card',
  enabled: env => Boolean(env.STRIPE_SECRET_KEY),
  base: env => env.STRIPE_API_BASE || 'https://api.stripe.com/v1',
  headers: env => ({
    Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
    'Content-Type': 'application/x-www-form-urlencoded',
  }),
  async create(env, order, origin) {
    const s = await call(this.base(env) + '/checkout/sessions', {
      method: 'POST',
      headers: this.headers(env),
      body: new URLSearchParams({
        mode: 'payment',
        client_reference_id: order.code,
        success_url: `${origin}/?unlock=${order.code}&tab=${order.tab}`,
        cancel_url: `${origin}/?pay=cancelled&tab=${order.tab}`,
        'line_items[0][quantity]': '1',
        'line_items[0][price_data][currency]': order.currency.toLowerCase(),
        'line_items[0][price_data][unit_amount]': String(order.amount),
        'line_items[0][price_data][product_data][name]': order.description,
      }),
    });
    return { paymentId: s.id, url: s.url };
  },
  async status(env, order) {
    const s = await call(`${this.base(env)}/checkout/sessions/${encodeURIComponent(order.paymentId)}`, { headers: this.headers(env) });
    if (s.status === 'expired') return 'failed';
    const matches = s.client_reference_id === order.code && s.amount_total === order.amount && s.currency === order.currency.toLowerCase();
    return s.payment_status === 'paid' && matches ? 'paid' : 'pending';
  },
};

export function signedByWallid(headers, raw, secret, nowMs) {
  const ts = headers.get('x-webhook-timestamp') || '';
  if (!/^\d+$/.test(ts) || Math.abs(nowMs / 1000 - Number(ts)) > 300) return false;
  const expected = 'sha256=' + createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
  return safeEqual(expected, headers.get('x-webhook-signature') || '');
}

export const PROVIDERS = { stripe, wallid };
