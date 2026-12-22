import { randomBytes } from 'node:crypto';
import { decryptTab, safeEqual } from './crypto.mjs';
import { PROVIDERS, signedByWallid } from './providers.mjs';

const DAY = 86400_000;
const MAX_DEVICES = 5;
const DEVICE_FORGET_AFTER = 60 * DAY;
const PENDING_GIVE_UP_AFTER = 2 * DAY;
const MAX_CODES = 20;
const CODE = /^[a-f0-9]{32}$/;
const COOKIE_AGE = 400 * 86400; // the longest browsers allow

const json = (body, status = 200, cookies = []) => {
  const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  for (const c of cookies) headers.append('Set-Cookie', c);
  return new Response(JSON.stringify(body), { status, headers });
};

const readCookies = req => Object.fromEntries((req.headers.get('cookie') || '').split(/;\s*/).filter(Boolean).map(c => {
  const i = c.indexOf('=');
  return [c.slice(0, i), c.slice(i + 1)];
}));
const cookie = (name, value, httpOnly = true) =>
  `${name}=${value}; Path=/; Max-Age=${value ? COOKIE_AGE : 0}; Secure; SameSite=Lax${httpOnly ? '; HttpOnly' : ''}`;
// tw_codes and tw_device are hidden from page scripts. tw_has only tells the page it is worth asking.
const accessCookies = (codes, device) => [
  cookie('tw_codes', codes.join('.')),
  cookie('tw_device', device),
  cookie('tw_has', codes.length ? '1' : '', false),
];
const savedCodes = req => (readCookies(req).tw_codes || '').split('.').filter(Boolean);
const deviceOf = req => {
  const d = readCookies(req).tw_device;
  return CODE.test(d || '') ? d : randomBytes(16).toString('hex');
};
const body = req => req.json().catch(() => ({}));

/** deps: { env, store, catalog, content, now } */
export function createPremium({ env, store, catalog, content, now = Date.now }) {
  const open = ids => Object.fromEntries(ids.filter(id => content[id]).map(id => [id, decryptTab(id, content[id], env.PREMIUM_KEY)]));
  const money = minor => new Intl.NumberFormat('en-GB', { style: 'currency', currency: catalog.currency, trailingZeroDisplay: 'stripIfInteger' }).format(minor / 100);
  const isOwner = code => (env.OWNER_CODE || '').length >= 12 && safeEqual(code, env.OWNER_CODE);

  // Asks the provider itself, and remembers a yes for good.
  async function confirm(order) {
    if (order.paid) return 'paid';
    const status = await PROVIDERS[order.provider].status(env, order);
    if (status === 'paid') {
      order.paid = true;
      order.paidAt = now();
    }
    return status;
  }

  async function redeem(code, device) {
    if (isOwner(code)) return { status: 'paid', tabs: Object.keys(content) };
    if (!CODE.test(code)) return { status: 'unknown' };
    const order = await store.get(code, { type: 'json' });
    if (!order) return { status: 'unknown' };

    let changed = false;
    if (!order.paid) {
      let status = 'pending';
      try {
        status = await confirm(order);
      } catch (e) {
        // The provider being down must never cost a customer their purchase.
        console.error('Payment check failed', e.message);
        return { status: 'pending' };
      }
      if (status !== 'paid') {
        return { status: status === 'pending' && now() - order.createdAt > PENDING_GIVE_UP_AFTER ? 'failed' : status };
      }
      changed = true;
    }

    const devices = Object.fromEntries(Object.entries(order.devices || {}).filter(([, seen]) => now() - seen < DEVICE_FORGET_AFTER));
    if (!devices[device] && Object.keys(devices).length >= MAX_DEVICES) return { status: 'device_limit' };
    if (!devices[device] || now() - devices[device] > DAY) {
      devices[device] = now();
      changed = true;
    }
    if (changed) await store.setJSON(code, { ...order, devices });
    return { status: 'paid', tabs: order.tabs === '*' ? Object.keys(content) : order.tabs };
  }

  return {
    config() {
      const res = json({
        prices: { tab: money(catalog.prices.tab), all: money(catalog.prices.all) },
        providers: Object.entries(PROVIDERS).filter(([, p]) => p.enabled(env)).map(([id, p]) => ({ id, label: p.label })),
      });
      res.headers.set('Cache-Control', 'public, max-age=60');
      return res;
    },

    async checkout(req) {
      const { provider, tab, product, consent } = await body(req);
      const p = Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : null;
      if (!p || !p.enabled(env)) return json({ error: 'That payment method is not available.' }, 400);
      if (!Object.hasOwn(catalog.tabs, tab)) return json({ error: 'Unknown tab.' }, 400);
      if (!Object.hasOwn(catalog.prices, product)) return json({ error: 'Choose what to buy first.' }, 400);
      if (consent !== true) return json({ error: 'Please tick the box first.' }, 400);

      const all = product === 'all';
      const order = {
        code: randomBytes(16).toString('hex'),
        provider,
        tab,
        tabs: all ? '*' : [tab],
        amount: catalog.prices[product],
        currency: catalog.currency,
        description: all ? "Twelve's Peptide Guide: all premium tabs" : catalog.tabs[tab].name,
        consentAt: now(),
        createdAt: now(),
      };
      try {
        const { paymentId, url } = await p.create(env, order, new URL(req.url).origin);
        if (!paymentId || !/^https:\/\//.test(url || '')) throw new Error('Provider sent no payment link');
        await store.setJSON(order.code, { ...order, paymentId });
        // Remembered before they leave, so access opens even if they close the tab after paying.
        const codes = [order.code, ...savedCodes(req)].slice(0, MAX_CODES);
        return json({ url }, 200, accessCookies(codes, deviceOf(req)));
      } catch (e) {
        console.error('Checkout failed', e.message);
        return json({ error: 'Could not start the payment. Please try again in a minute.' }, 502);
      }
    },

    // Wallid calls this when a payment finishes. The message is only a nudge: whatever it claims,
    // the order is marked paid only if Wallid's own status check says so.
    async wallidWebhook(req) {
      const raw = await req.text();
      if (env.WALLID_WEBHOOK_SECRET && !signedByWallid(req.headers, raw, env.WALLID_WEBHOOK_SECRET, now())) {
        return json({ error: 'Bad signature.' }, 400);
      }
      let events;
      try {
        const data = JSON.parse(raw);
        events = Array.isArray(data) ? data : data.events; // Wallid's docs describe both shapes
      } catch {
        return json({ error: 'Not JSON.' }, 400);
      }
      if (!Array.isArray(events)) return json({ ok: true });
      try {
        for (const e of events.slice(0, 50)) {
          if (!CODE.test(e?.order_id || '')) continue;
          const order = await store.get(e.order_id, { type: 'json' });
          if (!order || order.paid || order.provider !== 'wallid') continue;
          if (await confirm(order) === 'paid') await store.setJSON(order.code, order);
        }
      } catch (e) {
        console.error('Webhook check failed', e.message);
        return json({ error: 'Try again later.' }, 503); // Wallid retries on 5xx
      }
      return json({ ok: true });
    },

    async unlock(req) {
      const typed = String((await body(req)).code || '').trim();
      const device = deviceOf(req);
      const codes = [...new Set([typed, ...savedCodes(req)].filter(Boolean))].slice(0, MAX_CODES);
      const results = await Promise.all(codes.map(async c => ({ code: c, ...await redeem(c, device) })));

      const paid = results.filter(r => r.status === 'paid');
      const keep = results.filter(r => r.status === 'paid' || r.status === 'pending').map(r => r.code);
      const main = typed ? results[0].status : paid.length ? 'paid' : results[0]?.status || 'none';
      return json({
        status: main,
        tabs: open([...new Set(paid.flatMap(r => r.tabs))]),
        codes: paid.map(r => r.code).filter(c => !isOwner(c)),
      }, 200, accessCookies(keep, device));
    },
  };
}
