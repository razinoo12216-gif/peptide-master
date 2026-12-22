import { premium } from '../lib/live.mjs';

export default () => premium().config();
export const config = { path: '/api/premium-config', method: 'GET' };
