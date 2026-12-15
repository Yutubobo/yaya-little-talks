import { createHandler } from '../../functions/handler.mjs';
import { createGuideQueryService } from '../../functions/guideBridge.mjs';

const guideService = createGuideQueryService((name) => process.env[name]);
const handler = createHandler((name) => process.env[name], fetch, { queryGuides: guideService.query });

export default async (request) => handler(request);

export const config = {
  path: [
    '/functions/v1/app/config',
    '/functions/v1/app/admin/session',
    '/functions/v1/app/admin/overview',
    '/functions/v1/app/admin/logout',
    '/functions/v1/app/admin/voice/*',
  ],
};
