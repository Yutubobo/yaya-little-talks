import { createHandler } from '../../functions/handler.mjs';

const handler = createHandler((name) => process.env[name]);

export default async (request) => handler(request);

export const config = {
  path: '/functions/v1/app/*',
};
