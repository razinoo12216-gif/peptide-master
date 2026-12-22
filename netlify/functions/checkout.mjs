import { premium } from '../lib/live.mjs';

export default req => premium().checkout(req);
export const config = {
  path: '/api/checkout',
  method: 'POST',
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
