import { premium } from '../lib/live.mjs';

export default req => premium().unlock(req);
export const config = { path: '/api/unlock', method: 'POST' };
