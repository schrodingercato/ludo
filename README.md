# Ludo Online (2 Pemain)

Game Ludo 2 pemain berbasis web statis yang siap di-host gratis di **GitHub Pages** tanpa backend.

## Fitur
- **Online 2 Pemain via Link / Kode Room** (koneksi *real-time* lewat WebSocket TLS + enkripsi E2E AES-256-GCM).
- **Papan menghadap masing-masing pemain** (posisi kandang sendiri selalu di pojok kiri bawah).
- **Light & Dark mode**, efek suara, chat singkat, dan reaksi cepat.
- **Mode offline**: 2 pemain satu perangkat & lawan Bot.

## Deploy ke GitHub Pages
1. Buat repository baru di GitHub (Public), misalnya `ludo-online`.
2. Upload semua file di folder ini (`index.html`, `styles.css`, `ludo-engine.js`, `crypto-net.js`, `app.js`, `README.md`) ke branch `main`.
3. Buka **Settings → Pages** → pilih **Branch: `main`** dan folder **`/ (root)`** → **Save**.
4. Akses di `https://<username>.github.io/<nama-repo>/`.
