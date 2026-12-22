import { premium } from '../lib/live.mjs';

// GET answers too, so the address can be checked in a browser or by Wallid when it is saved.
export default req => req.method === 'POST' ? premium().wallidWebhook(req) : Response.json({ ok: true });
export const config = { path: '/api/wallid-webhook', method: ['GET', 'POST'] };
