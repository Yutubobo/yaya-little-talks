/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly DEPLOYMENT_MODE: 'local' | 'netlify';
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
