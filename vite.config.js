import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// https://vitejs.dev/config/
export default defineConfig({
    plugins: [react()],
    server: {
        port: 5173,
        proxy: {
            // Forward API calls to the local dev API server (npm run dev:api).
            '/api': 'http://localhost:3001',
        },
    },
    build: {
        outDir: 'dist',
    },
});
