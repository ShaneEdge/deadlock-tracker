import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const API = 'http://127.0.0.1:4000';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1', // reachable from this computer only
    port: 5173,
    strictPort: true, // fail clearly instead of quietly moving to another address
    cors: false, // never let other websites read our answers
    proxy: { '/graphql': API, '/avatars': API },
  },
});
