import { resolve } from 'node:path';
import legacy from '@vitejs/plugin-legacy';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { legacyCss } from './legacy-css';

// 4 つの画面を別々のページにする (参加者のチケット表示で、管理画面のコードを読み込まないように)
//   index.html  … 発行管理 (管理者: W-SSO)
//   scan.html   … スキャナー (スタッフ: PIN)
//   ticket.html … チケット表示 (参加者: ログインなし)
//   apply.html  … 申し込み (参加者: ログインなし)
// 古い iPad (iOS 12 以降) でも開けるように、すべてのブラウザに同じ変換済みのコードを配る (wakalabo の各アプリと同じ)
export default defineConfig({
  plugins: [
    react(),
    legacy({
      targets: ['ios >= 12', 'safari >= 12', 'defaults'],
      renderModernChunks: false,
    }),
  ],
  css: { postcss: { plugins: [legacyCss()] } },
  build: {
    cssTarget: ['safari12', 'ios12'],
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, 'index.html'),
        scan: resolve(import.meta.dirname, 'scan.html'),
        ticket: resolve(import.meta.dirname, 'ticket.html'),
        apply: resolve(import.meta.dirname, 'apply.html'),
      },
    },
  },
  server: { port: 5173, strictPort: true },
});
