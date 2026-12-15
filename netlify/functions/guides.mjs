export { default } from './app.mjs';

export const config = {
  path: '/functions/v1/app/guides',
  rateLimit: {
    windowLimit: 30,
    windowSize: 60,
    aggregateBy: ['ip', 'domain'],
  },
};
