export { default } from './app.mjs';

export const config = {
  path: ['/functions/v1/app/recordings', '/functions/v1/app/recordings/*'],
  rateLimit: {
    windowLimit: 12,
    windowSize: 60,
    aggregateBy: ['ip', 'domain'],
  },
};
