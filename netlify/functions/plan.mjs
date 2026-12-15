export { default } from './app.mjs';

export const config = {
  path: '/functions/v1/app/plan',
  rateLimit: {
    windowLimit: 6,
    windowSize: 60,
    aggregateBy: ['ip', 'domain'],
  },
};
