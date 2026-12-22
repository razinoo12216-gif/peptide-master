// Everything about what is sold and for how much. The browser never decides the price.
export const CATALOG = {
  currency: 'GBP',
  // In pence. 'tab' opens the one tab it was bought from.
  // 'all' opens every premium tab, including ones added later.
  prices: { tab: 200, all: 499 },
  tabs: {
    'ret-glutes': { name: 'Keep Your Glutes (Retatrutide)' },
    'ret-size': { name: 'Keep Your Size, Men (Retatrutide)' },
    'bpc-tendon': { name: 'Fix Your Tendon (BPC-157)' },
    'ghk-glow': { name: 'The Glow Routine (GHK-Cu)' },
    'tes-belly': { name: 'Flatten Your Belly (Tesamorelin)' },
    'stack-plans': { name: 'All 7 Stack Plans (Stack Builder)' },
  },
};
