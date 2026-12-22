import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, test } from 'node:test';
import { decryptTab, encryptTab } from '../netlify/lib/crypto.mjs';
import { createPremium } from '../netlify/lib/premium.mjs';

const KEY = randomBytes(32).toString('base64');
const SITE = 'https://site.test';
const realFetch = globalThis.fetch;
let now, orders, payments, store, providerDown, env, catalog, content;

beforeEach(() => {
  now = Date.UTC(2027, 0, 1);
  orders = new Map();
  payments = new Map();
  providerDown = false;
  env = { PREMIUM_KEY: KEY, OWNER_CODE: 'owner-code-123456', WALLID_KEY_ID: 'id', WALLID_KEY_SECRET: 's', STRIPE_SECRET_KEY: 'sk' };
  catalog = { currency: 'GBP', prices: { tab: 200, all: 499 }, tabs: { a: { name: 'A' }, b: { name: 'B' } } };
  content = { a: encryptTab('a', '<p>secret a</p>', KEY), b: encryptTab('b', '<p>secret b</p>', KEY) };
  store = { get: async k => structuredClone(orders.get(k)) ?? null, setJSON: async (k, v) => void orders.set(k, structuredClone(v)) };

  // Stand-ins that answer the way the Wallid and Stripe docs describe
  globalThis.fetch = async (url, opts = {}) => {
    if (providerDown) return new Response('down', { status: 500 });
    const u = new URL(url);
    if (u.host === 'payment-api.wallid.co') {
      if (u.pathname.endsWith('/create')) {
        const b = JSON.parse(opts.body);
        const p = { api_payment_id: 'w' + payments.size, order_id: b.order_id, amount: b.amount, currency: b.currency, status: 'NEW', payment_link: 'https://pay.wallid.io/x', success_url: b.success_url };
        payments.set(p.api_payment_id, p);
        return Response.json(p);
      }
      return Response.json(payments.get(u.searchParams.get('apiPaymentId')));
    }
    assert.equal(u.host, 'api.stripe.com');
    if (opts.method === 'POST') {
      const s = { id: 'cs_' + payments.size, client_reference_id: opts.body.get('client_reference_id'), amount_total: Number(opts.body.get('line_items[0][price_data][unit_amount]')), currency: opts.body.get('line_items[0][price_data][currency]'), status: 'open', payment_status: 'unpaid', url: 'https://checkout.stripe.com/x' };
      payments.set(s.id, s);
      return Response.json(s);
    }
    return Response.json(payments.get(u.pathname.split('/').pop()));
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

const app = () => createPremium({ env, store, catalog, content, now: () => now });
function browser() {
  const jar = new Map();
  return async (path, data) => {
    const req = new Request(`${SITE}/api/${path}`, { method: 'POST', body: JSON.stringify(data), headers: { cookie: [...jar].map(c => c.join('=')).join('; ') } });
    const res = await app()[path](req);
    for (const c of res.headers.getSetCookie()) {
      const [, k, v] = c.match(/^([^=]+)=([^;]*)/);
      v ? jar.set(k, v) : jar.delete(k);
    }
    return { http: res.status, ...await res.json() };
  };
}
const buy = (go, provider = 'wallid', product = 'all', tab = 'a') => go('checkout', { provider, tab, product, consent: true });
const lastOrder = () => [...orders.values()].at(-1);
const pay = o => Object.assign(payments.get(o.paymentId), { status: o.provider === 'wallid' ? 'SUCCESS' : 'complete', payment_status: 'paid' });

for (const provider of ['wallid', 'stripe']) {
  test(`${provider}: locked until the provider confirms, then open`, async () => {
    const go = browser();
    assert.equal((await buy(go, provider)).http, 200);
    const o = lastOrder();
    let r = await go('unlock', { code: o.code });
    assert.equal(r.status, 'pending');
    assert.deepEqual(r.tabs, {});
    pay(o);
    r = await go('unlock', { code: o.code });
    assert.equal(r.status, 'paid');
    assert.deepEqual(r.tabs, { a: '<p>secret a</p>', b: '<p>secret b</p>' });
  });

  test(`${provider}: wrong amount or someone else's payment does not open anything`, async () => {
    const go = browser();
    await buy(go, provider);
    const o = lastOrder();
    pay(o)[provider === 'wallid' ? 'amount' : 'amount_total'] = 1;
    assert.deepEqual((await go('unlock', { code: o.code })).tabs, {});
    pay(o)[provider === 'wallid' ? 'amount' : 'amount_total'] = 499;
    payments.get(o.paymentId)[provider === 'wallid' ? 'order_id' : 'client_reference_id'] = 'other';
    assert.deepEqual((await go('unlock', { code: o.code })).tabs, {});
  });
}

test('access opens from the cookie if they paid but never came back through the link', async () => {
  const go = browser();
  await buy(go);
  pay(lastOrder());
  assert.equal((await go('unlock', {})).status, 'paid');
});

test('failed payment, made-up codes and no code open nothing', async () => {
  const go = browser();
  await buy(go);
  const o = lastOrder();
  payments.get(o.paymentId).status = 'FAILED';
  assert.equal((await go('unlock', { code: o.code })).status, 'failed');
  for (const code of ['f'.repeat(32), '__proto__', '../x', 'owner', undefined]) {
    assert.deepEqual((await browser()('unlock', { code })).tabs, {});
  }
});

test('a paid order stays open while the provider is down', async () => {
  const go = browser();
  await buy(go);
  const o = lastOrder();
  pay(o);
  await go('unlock', { code: o.code });
  providerDown = true;
  assert.equal((await go('unlock', {})).status, 'paid');
});

test('an unconfirmed order is kept, not dropped, while the provider is down', async () => {
  const go = browser();
  await buy(go);
  pay(lastOrder());
  providerDown = true;
  assert.equal((await go('unlock', {})).status, 'pending');
  providerDown = false;
  assert.equal((await go('unlock', {})).status, 'paid');
});

test('one code works on 5 devices, not 6, and unused devices free up', async () => {
  await buy(browser());
  const o = lastOrder();
  pay(o);
  for (let i = 0; i < 5; i++) assert.equal((await browser()('unlock', { code: o.code })).status, 'paid');
  const sixth = browser();
  const r = await sixth('unlock', { code: o.code });
  assert.equal(r.status, 'device_limit');
  assert.deepEqual(r.tabs, {});
  now += 61 * 86400_000;
  assert.equal((await sixth('unlock', { code: o.code })).status, 'paid');
});

test('a single tab costs £2 and opens only that tab, all costs £4.99, and purchases add up', async () => {
  const go = browser();
  await buy(go, 'wallid', 'tab', 'a');
  assert.equal(payments.get(lastOrder().paymentId).amount, 200);
  pay(lastOrder());
  assert.deepEqual(Object.keys((await go('unlock', {})).tabs), ['a']);
  await buy(go, 'stripe', 'tab', 'b');
  assert.equal(payments.get(lastOrder().paymentId).amount_total, 200);
  pay(lastOrder());
  assert.deepEqual(Object.keys((await go('unlock', {})).tabs).sort(), ['a', 'b']);
});

test('checkout refuses missing consent, unknown tabs and switched-off providers', async () => {
  const go = browser();
  assert.equal((await go('checkout', { provider: 'wallid', tab: 'a', product: 'tab' })).http, 400);
  assert.equal((await go('checkout', { provider: 'wallid', tab: 'a', product: 'constructor', consent: true })).http, 400);
  assert.equal((await go('checkout', { provider: 'wallid', tab: 'constructor', product: 'tab', consent: true })).http, 400);
  assert.equal((await go('checkout', { provider: 'constructor', tab: 'a', product: 'tab', consent: true })).http, 400);
  delete env.STRIPE_SECRET_KEY;
  assert.equal((await go('checkout', { provider: 'stripe', tab: 'a', product: 'tab', consent: true })).http, 400);
  assert.equal(orders.size, 0);
});

test('paying £2 for one tab never opens another, and "all" covers tabs added later', async () => {
  const go = browser();
  await buy(go, 'wallid', 'tab', 'a');
  const single = lastOrder();
  pay(single);
  await buy(browser(), 'wallid', 'all', 'a');
  const all = lastOrder();
  assert.equal(payments.get(all.paymentId).amount, 499);
  pay(all);
  content.c = encryptTab('c', 'new', KEY);
  assert.deepEqual(Object.keys((await browser()('unlock', { code: single.code })).tabs), ['a']);
  assert.deepEqual(Object.keys((await browser()('unlock', { code: all.code })).tabs), ['a', 'b', 'c']);
});

const hook = (events, headers = {}) => app().wallidWebhook(new Request(SITE + '/api/wallid-webhook', { method: 'POST', body: JSON.stringify(events), headers }));

test('webhook marks a real payment paid, in either shape, and ignores false claims', async () => {
  await buy(browser());
  const o = lastOrder();
  const event = { order_id: o.code, status: 'SUCCESS', amount: 499 };
  assert.equal((await hook({ events: [event] })).status, 200);
  assert.ok(!orders.get(o.code).paid, 'Wallid says it is unpaid, so the claim is ignored');
  pay(o);
  providerDown = true;
  assert.equal((await hook([event])).status, 503);
  providerDown = false;
  assert.equal((await hook([event])).status, 200);
  assert.ok(orders.get(o.code).paid);
  assert.equal((await hook([null, { order_id: 'nope' }])).status, 200);
});

test('webhook checks the signature once a secret is set', async () => {
  env.WALLID_WEBHOOK_SECRET = 'whsec';
  const ts = String(now / 1000);
  const sign = (t, raw) => 'sha256=' + createHmac('sha256', 'whsec').update(`${t}.${raw}`).digest('hex');
  const h = (t, s) => ({ 'x-webhook-timestamp': t, 'x-webhook-signature': s });
  assert.equal((await hook([])).status, 400);
  assert.equal((await hook([], h(ts, 'sha256=bad'))).status, 400);
  assert.equal((await hook([], h(ts, sign(ts, '[]')))).status, 200);
  const old = String(now / 1000 - 301);
  assert.equal((await hook([], h(old, sign(old, '[]')))).status, 400);
});

test('owner code opens everything, and an unset or short one opens nothing', async () => {
  const r = await browser()('unlock', { code: 'owner-code-123456' });
  assert.deepEqual(Object.keys(r.tabs), ['a', 'b']);
  assert.deepEqual(r.codes, []);
  for (const c of [undefined, '', 'short']) {
    env.OWNER_CODE = c;
    assert.deepEqual((await browser()('unlock', { code: c })).tabs, {});
  }
});

test("a tab's encrypted text cannot be read with another key or under another name", () => {
  assert.throws(() => decryptTab('a', content.a, randomBytes(32).toString('base64')));
  assert.throws(() => decryptTab('b', content.a, KEY));
});
