import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const deploymentMode = process.env.DEPLOYMENT_MODE || (mode === 'sites' ? 'netlify' : 'local');
  if (!['local', 'netlify'].includes(deploymentMode)) {
    throw new Error('DEPLOYMENT_MODE 仅支持 local 或 netlify。');
  }
  return {
    plugins: [react()],
    define: {
      'import.meta.env.DEPLOYMENT_MODE': JSON.stringify(deploymentMode),
    },
    build: {
      target: 'es2022',
    },
  };
});
