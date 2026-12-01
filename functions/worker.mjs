import { createHandler } from './handler.mjs';

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/functions/v1/app' || pathname.startsWith('/functions/v1/app/')) {
      return createHandler((name) => env[name])(request);
    }
    return env.ASSETS.fetch(request);
  },
};
