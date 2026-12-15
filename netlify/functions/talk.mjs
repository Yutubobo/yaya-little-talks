export { default } from './app.mjs';

export const config = {
  path: '/functions/v1/app/talk',
  rateLimit: {
    windowLimit: 60,
    windowSize: 60,
    aggregateBy: ['ip', 'domain'],
  },
};
