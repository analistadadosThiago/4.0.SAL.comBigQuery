import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(() => {
    const appUrl = process.env.APP_URL ?? '';
    const isAiStudioPreview = appUrl.includes('ais-dev-') || appUrl.includes('.run.app');
    const disableHmr = process.env.DISABLE_HMR === 'true' || isAiStudioPreview;

    return {
      base: './',
      server: {
        port: 3000,
        host: '0.0.0.0',
        ...(disableHmr ? { hmr: false, ws: false as const } : {}),
      },
      plugins: [
        react(),
        tailwindcss(),
        ...(disableHmr
          ? [
              {
                name: 'disable-vite-ws-client',
                apply: 'serve' as const,
                enforce: 'post' as const,
                transform(code: string, id: string) {
                  if (id.includes('/vite/dist/client/client.mjs')) {
                    return {
                      code: code
                        .replace(
                          /transport\.connect\(createHMRHandler\(handleMessage\)\);/,
                          '/* WebSocket HMR disabled in AI Studio preview */'
                        )
                        .replace(
                          /wsTransport\.send\(data\);/,
                          '/* WebSocket send disabled */'
                        )
                        .replace(
                          /await wsTransport\.disconnect\(\);/,
                          '/* WebSocket disconnect disabled */'
                        ),
                      map: null,
                    };
                  }
                  return null;
                },
              },
            ]
          : []),
      ],
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      }
    };
});
