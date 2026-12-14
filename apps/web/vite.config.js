import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API_PROXY = {
  target: 'http://127.0.0.1:5000',
  changeOrigin: true,
};

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': API_PROXY,
    },
  },
  preview: {
    port: 4173,
    proxy: {
      '/api': API_PROXY,
    },
  },
});
