import { resolve } from 'node:path';
import legacy from '@vitejs/plugin-legacy';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { legacyCss } from './legacy-css';

// 6 つの画面を別々のページにする (参加者のチケット表示で、管理画面のコードを読み込まないように)
//   index.html  … 発行管理 (管理者: W-SSO)
//   scan.html   … スキャナー (スタッフ: PIN)
//   ticket.html … チケット表示 (参加者: ログインなし)
//   reserve.html … 予約 (参加者: ログインなし。日時 → 枚数 → お客様情報 → 確認 → 完了)
//   order.html   … 予約の内容 (参加者: 予約した人だけが知っている URL)
//   mypage.html  … マイページ (参加者: メールのリンクで、そのアドレスの予約の一覧)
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
        reserve: resolve(import.meta.dirname, 'reserve.html'),
        order: resolve(import.meta.dirname, 'order.html'),
        mypage: resolve(import.meta.dirname, 'mypage.html'),
      },
    },
  },
  server: { port: 5173, strictPort: true },
});
