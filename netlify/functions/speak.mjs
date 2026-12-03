export { default } from './app.mjs';

export const config = {
  path: '/functions/v1/app/speak',
  rateLimit: {
    windowLimit: 30,
    windowSize: 60,
    aggregateBy: ['ip', 'domain'],
  },
};
