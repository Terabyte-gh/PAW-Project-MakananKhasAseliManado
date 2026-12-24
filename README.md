# Makanan Khas Aseli Manado - Website Product

Tugas PAW | Syah Jehan Wonopatih (20240140188)

## Info Operasional
- **Lokasi Operasional:** Boulevard No. 10, Manado
- **Jam Operasional:** Setiap hari, 08.00 sampai 20.00 WITA
- **Area Pengantaran:** Wilayah Kota Manado (radius 15 km dari pusat kota)

## Tech Stack
- **Backend:** Node.js + Express.js (v5.3.0)
- **Database:** PostgreSQL (`pg` Pool) dengan migrasi SQL di `database/migrations/`
- **View Engine:** EJS + CSS Nusantara (`public/css/nusantara.css`) + Leaflet
- **AI Chatbot:** Google Gemini API (`services/gemini.service.js`)
- **Notifikasi & Bot Admin:** Telegram Bot API (Webhook & Long Polling)
- **Audit Integritas Transaksi:** Mini Blockchain / Hash-Chain Ledger SHA-256 (`utils/blockchain.js`, `models/blockchainModel.js`)
- **Testing:** Vitest + Supertest (`tests/unit/` dan `tests/integration/`)
- **Arsitektur:** MVC (Model-View-Controller), CommonJS

## Struktur Project
<img width="893" height="554" alt="image" src="https://github.com/user-attachments/assets/4025c564-fd0d-41b4-b098-7820e968856c" />

## Fitur Utama
- **Katalog Makanan Khas Manado:** Data menu terpusat di PostgreSQL (`models/makananModel.js`) untuk halaman web maupun REST API.
- **Pemesanan Online & Keranjang:** Mendukung pemesanan single/multi-item, validasi stok, titik peta Manado atau alamat manual, metode `COD` dan `Transfer ATM` (validasi magic-bytes gambar JPG/PNG/WEBP maksimal 2 MB).
- **Blockchain Transaksi (SHA-256 Hash-Chain Ledger):**
  - Setiap pesanan baru (`ORDER_CREATED`) dan pembaruan status oleh admin (`STATUS_UPDATED`) otomatis dicatat ke tabel `pesanan_blockchain` sebagai blok berantai (`previous_hash -> block_hash`) dengan kesulitan bukti kerja 2 nol awal (`00...`) dan `customer_fingerprint` non-PII.
  - Verifikasi integritas rantai tersedia lewat `/api/blockchain`, `/api/blockchain/verify`, `/api/blockchain/pesanan/:kode`, hasil Cek Status Pesanan, Chatbot, dan Panel Admin (`/admin`).
- **Chatbot Gemini + Guardrail:**
  - Shortcut cepat untuk sapaan, jam operasional (`08.00 sampai 20.00 WITA`), lokasi operasional (`Boulevard No. 10, Manado`), area antar, daftar menu, cek status pesanan `MAN-*`, dan status blockchain.
  - Pertanyaan katalog dijawab berdasarkan data tabel `makanan` dengan perlindungan terhadap input di luar konteks dan *prompt injection*.
- **Panel Admin & Keamanan:** Autentikasi session cookie (`HttpOnly`, `SameSite=Strict`, password `scrypt`), proteksi CSRF, CSP nonce per request, *progressive rate limiting*, serta proteksi file bukti transfer `/uploads/bukti/:filename`.
- **Bot Telegram Admin:** Perintah `/stock`, `/pesanan`, `/help`, serta notifikasi pesanan baru otomatis dengan retry.

## Cara Menjalankan
```bash
npm install      # Install dependencies
npm run dev      # Jalankan server development (nodemon)
npm start        # Jalankan server produksi
npm test         # Jalankan seluruh unit & integration test (Vitest)
```
Server default berjalan di `http://localhost:8000` (port dapat diubah lewat variabel `PORT` di `.env`).

### Konfigurasi `.env` (Lokal, Tidak di-commit ke Git)
```env
GEMINI_API_KEY=isi_api_key_di_sini
GEMINI_MODEL=gemini-2.5-flash

ADMIN_USERNAME=admin
ADMIN_PASSWORD_HASH=scrypt$salt$hash

TELEGRAM_BOT_TOKEN=isi_token_bot
TELEGRAM_ADMIN_CHAT_ID=isi_chat_id_admin
TELEGRAM_WEBHOOK_SECRET=minimal_32_karakter_acak
```
Buat hash password admin secara lokal dengan:
```bash
node scripts/generateAdminHash.js
```

## Endpoint API
| Method | Endpoint | Akses | Deskripsi |
|---|---|---|---|
| GET | `/` | Publik | Halaman utama katalog, keranjang, cek pesanan, dan chatbot |
| GET | `/admin` | Admin | Panel admin pesanan, ledger blockchain, katalog menu, dan rekening ATM |
| GET | `/api/status` | Publik | Informasi status dan uptime server |
| GET | `/api/produk` | Publik | Daftar seluruh produk makanan |
| GET | `/api/produk/:id` | Publik | Detail satu produk makanan |
| POST | `/api/produk` | Admin | Tambah produk baru |
| PUT | `/api/produk/:id` | Admin | Perbarui produk |
| DELETE | `/api/produk/:id` | Admin | Hapus produk |
| POST | `/api/chat` | Publik | Chatbot katalog, jam & lokasi operasional, cek status, dan blockchain |
| POST | `/api/pesanan` | Publik | Buat pesanan baru (otomatis mencatat blok `ORDER_CREATED`) |
| GET | `/api/pesanan/status/:kode` | Publik | Cek status pesanan beserta bukti blok blockchain |
| GET | `/api/pesanan` | Admin | Daftar seluruh pesanan |
| PATCH | `/api/pesanan/:id/status` | Admin | Perbarui status pesanan (otomatis mencatat blok `STATUS_UPDATED`) |
| GET | `/api/blockchain` | Publik | Daftar blok transaksi terbaru beserta status verifikasi rantai |
| GET | `/api/blockchain/verify` | Publik | Verifikasi integritas penuh seluruh rantai SHA-256 |
| GET | `/api/blockchain/pesanan/:kode` | Publik | Riwayat blok transaksi untuk satu kode pesanan |
| GET | `/api/rekening` | Publik | Daftar rekening tujuan Transfer ATM |
| POST / PUT / DELETE | `/api/rekening` | Admin | Kelola rekening Transfer ATM |
| POST | `/api/telegram/webhook` | Telegram Secret | Webhook bot admin Telegram |

## Middleware Logger
Middleware `middlewares/logger.js` mencatat timestamp, HTTP method, URL tersanitasi, status response, dan durasi (ms) ke terminal:
```text
[2026-12-24T07:00:00.000Z] GET /api/blockchain/verify -> 200 (1ms)
[2026-12-24T07:00:01.000Z] POST /api/chat -> 200 (2ms)
```
