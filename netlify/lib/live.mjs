import { getStore } from '@netlify/blobs';
import { CATALOG } from '../../premium/catalog.mjs';
import { CONTENT } from '../../premium/content.enc.mjs';
import { createPremium } from './premium.mjs';

export const premium = () => createPremium({
  env: process.env,
  store: getStore({ name: 'premium-orders', consistency: 'strong' }),
  catalog: CATALOG,
  content: CONTENT,
});
