export { default } from './app.mjs';

export const config = {
  path: '/functions/v1/app/teaching/choose',
  rateLimit: {
    windowLimit: 12,
    windowSize: 60,
    aggregateBy: ['ip', 'domain'],
  },
};
