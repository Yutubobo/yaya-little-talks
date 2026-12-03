export { default } from './app.mjs';

export const config = {
  path: '/functions/v1/app/realtime/offer',
  rateLimit: {
    windowLimit: 6,
    windowSize: 60,
    aggregateBy: ['ip', 'domain'],
  },
};
