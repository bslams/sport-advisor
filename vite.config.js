import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
// https://vitejs.dev/config/
export default defineConfig(function (_a) {
    var _b;
    var mode = _a.mode;
    // Prefix '' loads every var from .env and process.env (e.g. Vercel build env),
    // but only the ones listed in `define` below reach the browser bundle.
    var env = loadEnv(mode, process.cwd(), '');
    return {
        plugins: [react()],
        define: {
            // Read by shared/stats.ts → DEFAULT_CRITERIA.threshold.
            __QUALIFY_THRESHOLD__: JSON.stringify((_b = env.QUALIFY_THRESHOLD) !== null && _b !== void 0 ? _b : ''),
        },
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
    };
});
