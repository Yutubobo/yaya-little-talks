export { default } from './app.mjs';

export const config = {
  path: '/functions/v1/app/admin/login',
  rateLimit: {
    windowLimit: 10,
    windowSize: 60,
    aggregateBy: ['ip', 'domain'],
  },
};
