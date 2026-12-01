import { createHandler } from './handler.mjs';

const handler = createHandler((name: string) => Deno.env.get(name));

Deno.serve(handler);
