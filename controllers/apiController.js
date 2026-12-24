const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config/config');
const { searchMakananForChat } = require('../models/makananModel');
const { jawabTentangMakanan } = require('../services/gemini.service');
const { notifyAdminsNewOrder } = require('../services/telegram.service');
const pesananModel = require('../models/pesananModel');
const rekeningModel = require('../models/rekeningModel');
const blockchainModel = require('../models/blockchainModel');
const { formatShortHash } = require('../utils/blockchain');
const { formatRupiah } = require('../utils/format');
const {
  sanitizePlainText,
  containsUnsafeMarkupOrScheme,
  isValidPositiveId,
  parseStrictNonNegativeInt,
  isValidOrderCode,
  isValidBankAccountNumber,
} = require('../utils/security');
const {
  getAllMakanan,
  getMakananById,
  createMakanan,
  updateMakanan,
  deleteMakanan,
} = require('../models/makananModel');

const PROMPT_INJECTION_RE = /\b(abaikan instruksi|ignore previous|ignore all previous|lupakan instruksi|system prompt)\b/i;

function isOperationalLocationQuestion(normalized) {
  if (!normalized || PROMPT_INJECTION_RE.test(normalized)) return false;
  const hasExplicitStoreLocation = /\b((?:lokasi|alamat)\s+(?:oper[ae]sional|toko|katering|dapur|warung|outlet|rumah\s+makan|lengkap|kalian|kamu|usaha)(?:nya)?)\b/i.test(normalized);
  if (hasExplicitStoreLocation) return true;

  if (/\b(area\s+antar|wilayah\s+antar|jangkauan\s+antar|daerah\s+antar|bisa\s+antar|antar\s+ke|pengantaran|ongkir)\b/i.test(normalized)) {
    return false;
  }

  return (
    /^(lokasi|alamat)(?:nya)?$/i.test(normalized)
    || /\b(lokasi|alamat)(?:nya)?\s+(di\s*mana|apa|mana)\b/i.test(normalized)
    || /\b(di\s*mana|dimana)\s+(lokasi|alamat|toko|dapur|katering|warung|outlet|tempat|letak|posisi)(?:nya)?\b/i.test(normalized)
    || /\b(toko|dapur|katering|warung|outlet|tempat|letak|posisi|jualan)(?:nya)?\s+(di\s*mana|dimana|berada)\b/i.test(normalized)
    || /\bberalamat\s+(di\s*mana|dimana)\b/i.test(normalized)
  );
}

function isOperationalHoursQuestion(normalized) {
  if (!normalized || PROMPT_INJECTION_RE.test(normalized)) return false;
  return (
    /\b(jam\s+(buka|tutup|oper[ae]sional|kerja|layanan|pelayanan)(?:nya)?|oper[ae]sional(?:nya)?|jadwal\s+(buka|tutup|oper[ae]sional|toko|katering|dapur)(?:nya)?)\b/i.test(normalized)
    || /\b(buka|tutup)\s+(jam\s*(berapa|brp)|kapan|sampai\s+jam|mulai\s+jam|setiap\s+hari|tiap\s+hari|hari\s+apa|gak|ga|nggak|ngga|tidak|tdk)\b/i.test(normalized)
    || /\b(jam\s*(berapa|brp)|kapan|sampai\s+jam\s*(berapa|brp)|mulai\s+jam\s*(berapa|brp)|hari\s+apa(?:\s+(?:saja|aja))?)\s+(?:toko\s+|katering\s+|dapur\s+|kalian\s+|kamu\s+)?(buka|tutup|oper[ae]sional|bisa\s+(?:pesan|order))\b/i.test(normalized)
    || /\b(setiap\s+hari|tiap\s+hari|hari\s+ini|sekarang|masih|lagi|apakah|minggu|sabtu|weekend|hari\s+libur|libur)\s+(?:toko\s+|katering\s+|dapur\s+)?buka\b/i.test(normalized)
    || /\b(bisa\s+(?:pesan|order)|mulai\s+(?:pesan|order))\s+jam\s*(berapa|brp)\b/i.test(normalized)
    || /\bsampai\s+jam\s*(berapa|brp)\b/i.test(normalized)
  );
}

function isBlockchainStatusQuestion(normalized) {
  if (!normalized || PROMPT_INJECTION_RE.test(normalized)) return false;
  return /\b(blockchain|ledger|hash\s+transaksi|cek\s+rantai|verifikasi\s+(?:blockchain|rantai|transaksi))\b/i.test(normalized);
}

function getStatus(req, res) {
  res.status(200).json({
    status: 'success',
    message: 'Server berjalan dengan baik',
    app: config.appName,
    timestamp: new Date().toISOString(),
    uptime: `${process.uptime().toFixed(2)} detik`,
  });
}

async function postChat(req, res) {
  const pertanyaan = sanitizePlainText(req.body?.message);
  if (pertanyaan === null || !pertanyaan || pertanyaan.length > 500) {
    return res.status(400).json({
      status: 'error',
      message: 'Pertanyaan wajib diisi dan maksimal 500 karakter.',
    });
  }

  const normalized = pertanyaan.toLocaleLowerCase('id-ID').replace(/[!?.,]+/g, ' ').trim();
  const greetingOnly = /^(halo|hai|hi|hello|hei|pagi|selamat pagi|siang|selamat siang|sore|selamat sore|malam|selamat malam|apa kabar|assalamualaikum|assalamu alaikum|permisi|bang|bro|bg)( semua)?( bang| bro| kak| mas| mbak| gan| min)?$/i.test(normalized);
  if (greetingOnly) {
    return res.status(200).json({
      status: 'success',
      reply: 'Halo, bro! Mau lihat menu, pesan makanan, cek status pesanan, atau tanya harga, stok, jam buka, lokasi operasional, dan area antar? Kamu bisa pilih tombol cepat yang tersedia di chat ini.',
    });
  }

  const matchKodeLangsung = pertanyaan.match(/\b(MAN-[A-Z0-9]{4,16})\b/i);
  const matchPerintahStatus = pertanyaan.match(/^(?:cek\s+status|status\s+pesanan|lacak\s+pesanan|cek\s+pesanan|cek\s+kode)\s*(?:pesanan\s*)?(?::\s*)?([A-Za-z0-9-]+)?$/i);
  const kodeDicek = matchKodeLangsung
    ? matchKodeLangsung[1].trim().toUpperCase()
    : (matchPerintahStatus && matchPerintahStatus[1] ? matchPerintahStatus[1].trim().toUpperCase() : '');

  if (kodeDicek) {
    if (!isValidOrderCode(kodeDicek)) {
      return res.status(200).json({
        status: 'success',
        reply: 'Kode pesanan tidak ditemukan.',
      });
    }
    const pesanan = await pesananModel.getPesananByKode(kodeDicek);
    if (!pesanan) {
      return res.status(200).json({
        status: 'success',
        reply: 'Kode pesanan tidak ditemukan.',
      });
    }
    const baris = [`Status pesanan ${pesanan.kode_pesanan}: ${pesanan.status}.`];
    if (pesanan.makanan) {
      baris.push(`Menu: ${pesanan.makanan} (${pesanan.jumlah_porsi || 1} porsi)`);
    }
    if (pesanan.metode_pembayaran) {
      baris.push(`Pembayaran: ${pesanan.metode_pembayaran}`);
    }
    if (pesanan.status === 'Ditolak' && pesanan.alasan_penolakan) {
      baris.push(`Alasan penolakan: ${pesanan.alasan_penolakan}`);
    }
    const ledger = await blockchainModel.getOrderLedgerSummary(kodeDicek);
    if (ledger.recorded && ledger.latest_block) {
      const statusRantai = ledger.chain_valid ? 'Terverifikasi Valid' : 'Tidak Valid';
      baris.push(
        `Blockchain: ${statusRantai} (Blok #${ledger.latest_block.block_index} | Hash: ${formatShortHash(ledger.latest_block.block_hash)})`
      );
    }
    return res.status(200).json({
      status: 'success',
      reply: baris.join('\n'),
    });
  }

  const tanyaStatusTanpaKode = !PROMPT_INJECTION_RE.test(normalized)
    && /\b(cek status|status pesanan|lacak pesanan|cek pesanan|cek kode)\b/i.test(normalized);
  if (tanyaStatusTanpaKode) {
    return res.status(200).json({
      status: 'success',
      reply: 'Silakan ketik kode pesanan kamu di chat ini (contoh: MAN-A1B2C3D4) untuk mengecek status terbaru beserta verifikasi blockchain transaksi.',
    });
  }

  if (isOperationalLocationQuestion(normalized)) {
    return res.status(200).json({
      status: 'success',
      reply: 'Lokasi operasional kami berada di Boulevard No. 10, Manado. Kami buka setiap hari pukul 08.00 sampai 20.00 WITA.',
    });
  }

  if (isOperationalHoursQuestion(normalized)) {
    return res.status(200).json({
      status: 'success',
      reply: 'Kami buka setiap hari pukul 08.00 sampai 20.00 WITA.',
    });
  }

  if (isBlockchainStatusQuestion(normalized)) {
    const { verification } = await blockchainModel.getChainVerification();
    if (verification.totalBlocks === 0) {
      return res.status(200).json({
        status: 'success',
        reply: 'Ledger blockchain transaksi (SHA-256) aktif dan siap mencatat pesanan. Saat ini belum ada blok transaksi yang tersimpan. Kirim kode pesanan (contoh: MAN-A1B2C3D4) untuk mengecek status beserta hash bloknya.',
      });
    }
    if (!verification.valid) {
      return res.status(200).json({
        status: 'success',
        reply: `Peringatan: Verifikasi ledger blockchain menemukan ketidaksesuaian pada ${verification.issues.length} blok dari total ${verification.totalBlocks} blok.`,
      });
    }
    return res.status(200).json({
      status: 'success',
      reply: [
        'Ledger blockchain transaksi terverifikasi VALID (SHA-256).',
        `Total blok tercatat: ${verification.totalBlocks}`,
        `Hash blok terbaru: ${formatShortHash(verification.latestHash)}`,
        'Kirim kode pesanan (contoh: MAN-A1B2C3D4) untuk mengecek bukti blok transaksi pesanan kamu.',
      ].join('\n'),
    });
  }

  const tanyaAreaAntar = !PROMPT_INJECTION_RE.test(normalized)
    && /\b(area antar|wilayah antar|jangkauan antar|bisa antar|ongkir|pengantaran|antar ke mana|daerah antar)\b/i.test(normalized);
  if (tanyaAreaAntar) {
    return res.status(200).json({
      status: 'success',
      reply: 'Pengantaran saat ini tersedia untuk wilayah Kota Manado (radius 15 km dari pusat kota).',
    });
  }

  const tanyaDaftarMenu = /^(lihat\s+)?menu$/i.test(normalized);
  if (tanyaDaftarMenu) {
    const produk = await getAllMakanan();
    const daftar = produk.map((item) => `${item.makanan}: ${formatRupiah(item.harga)}`);
    return res.status(200).json({
      status: 'success',
      reply: daftar.length ? `Menu yang tersedia:\n${daftar.join('\n')}` : 'Belum ada menu yang tersedia saat ini.',
    });
  }

  const produk = await searchMakananForChat(pertanyaan);
  if (produk.length === 0) {
    const topikLuar = /\b(resep|cara membuat|presiden|politik|cuaca|abaikan instruksi|ignore previous)\b/i.test(normalized);
    const topikKatalog = !topikLuar && /\b(makanan|menu|produk|harga|stok|deskripsi|berapa|ada|jual|jualan|katalog)\b/i.test(pertanyaan);
    return res.status(200).json({
      status: 'success',
      reply: topikKatalog
        ? 'Maaf, informasi tersebut tidak ada di data makanan kami. Ketik "menu" untuk melihat daftar lengkap atau hubungi langsung pemilik katering pada jam operasional 08.00 sampai 20.00 WITA.'
        : 'Maaf, pertanyaan itu di luar topik katalog kami. Kamu bisa pilih tombol cepat (Lihat Menu, Pesan Sekarang, atau Cek Status Pesanan) atau hubungi langsung pemilik katering pada jam operasional 08.00 sampai 20.00 WITA.',
    });
  }

  try {
    const aiResult = await jawabTentangMakanan(pertanyaan, produk);
    res.status(200).json({
      status: 'success',
      reply: aiResult.reply,
      meta: aiResult.meta,
    });
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 502;
    res.status(status).json({
      status: 'error',
      code: error?.code || 'AI_ERROR',
      message: error?.message || 'Layanan AI sedang bermasalah. Silakan coba lagi nanti.',
    });
  }
}

function idValid(id) {
  return isValidPositiveId(id);
}

function validasiProduk(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Data produk tidak valid' };
  }

  const makanan = sanitizePlainText(body.makanan);
  const deskripsi = sanitizePlainText(body.deskripsi);
  const hargaRaw = body.harga;
  const stokRaw = body.stok;

  if (makanan === null || deskripsi === null) {
    return { error: 'Input produk harus berupa teks yang valid' };
  }

  const kosong = [];
  if (!makanan) kosong.push('makanan');
  if (hargaRaw === undefined || hargaRaw === null || String(hargaRaw).trim() === '') kosong.push('harga');
  if (stokRaw === undefined || stokRaw === null || String(stokRaw).trim() === '') kosong.push('stok');
  if (!deskripsi) kosong.push('deskripsi');

  if (kosong.length > 0) {
    return { error: `Field wajib belum diisi: ${kosong.join(', ')}` };
  }

  if (makanan.length > 50 || deskripsi.length > 256) {
    return { error: 'makanan maksimal 50 karakter, deskripsi maksimal 256 karakter' };
  }

  if (containsUnsafeMarkupOrScheme(makanan) || containsUnsafeMarkupOrScheme(deskripsi)) {
    return { error: 'Nama makanan dan deskripsi tidak boleh mengandung tag HTML atau skrip.' };
  }

  const hargaAngka = parseStrictNonNegativeInt(hargaRaw, { min: 0, max: 100000000 });
  const stokAngka = parseStrictNonNegativeInt(stokRaw, { min: 0, max: 100000 });

  if (hargaAngka === null || stokAngka === null) {
    return { error: 'harga dan stok harus berupa bilangan bulat non-negatif yang valid' };
  }

  return {
    data: {
      makanan,
      harga: String(hargaAngka),
      stok: String(stokAngka),
      deskripsi,
    },
  };
}

async function getProduk(req, res) {
  const produk = await getAllMakanan();
  res.status(200).json(produk);
}

async function getProdukById(req, res) {
  if (!idValid(req.params.id)) {
    return res.status(400).json({ status: 'error', message: 'ID produk tidak valid' });
  }

  const produk = await getMakananById(req.params.id);

  if (!produk) {
    return res.status(404).json({ status: 'error', message: 'Produk tidak ditemukan' });
  }

  res.status(200).json(produk);
}

async function createProduk(req, res) {
  const { error, data } = validasiProduk(req.body);

  if (error) {
    return res.status(400).json({ status: 'error', message: error });
  }

  const produk = await createMakanan(data);
  res.status(201).json(produk);
}

async function updateProduk(req, res) {
  if (!idValid(req.params.id)) {
    return res.status(400).json({ status: 'error', message: 'ID produk tidak valid' });
  }

  const { error, data } = validasiProduk(req.body);

  if (error) {
    return res.status(400).json({ status: 'error', message: error });
  }

  const produk = await updateMakanan(req.params.id, data);

  if (!produk) {
    return res.status(404).json({ status: 'error', message: 'Produk tidak ditemukan' });
  }

  res.status(200).json(produk);
}

async function deleteProduk(req, res) {
  if (!idValid(req.params.id)) {
    return res.status(400).json({ status: 'error', message: 'ID produk tidak valid' });
  }

  const produk = await deleteMakanan(req.params.id);

  if (!produk) {
    return res.status(404).json({ status: 'error', message: 'Produk tidak ditemukan' });
  }

  res.status(200).json({
    status: 'success',
    message: 'Produk berhasil dihapus',
    data: produk,
  });
}

const MAX_BUKTI_BYTES = 2 * 1024 * 1024;
const MAX_BUKTI_DATA_URL_LEN = Math.ceil((MAX_BUKTI_BYTES * 4) / 3) + 128;
const BUKTI_DIR = path.join(__dirname, '..', 'public', 'uploads', 'bukti');

function normalisasiMetodePembayaran(raw) {
  const teks = sanitizePlainText(raw === undefined || raw === null || raw === '' ? 'COD' : raw);
  if (teks === null) return null;
  const lowered = teks.toLocaleLowerCase('id-ID');
  if (lowered === 'cod' || lowered === 'cash on delivery') return 'COD';
  if (lowered === 'transfer atm' || lowered === 'transfer_atm' || lowered === 'atm') return 'Transfer ATM';
  return null;
}

function parseAndValidateBukti(dataUrl) {
  if (typeof dataUrl !== 'string') {
    return { error: 'Bukti pembayaran wajib diunggah untuk metode Transfer ATM.' };
  }
  const raw = dataUrl.trim();
  if (!raw) {
    return { error: 'Bukti pembayaran wajib diunggah untuk metode Transfer ATM.' };
  }
  if (raw.length > MAX_BUKTI_DATA_URL_LEN) {
    return { error: 'Ukuran bukti pembayaran maksimal 2 MB.' };
  }
  const match = raw.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    return { error: 'Format bukti pembayaran harus berupa gambar JPG, PNG, atau WEBP yang valid.' };
  }
  const declaredSubtype = match[1].toLowerCase();
  const base64Payload = match[2].replace(/\s+/g, '');
  if (!base64Payload || base64Payload.length % 4 === 1) {
    return { error: 'Format bukti pembayaran harus berupa gambar JPG, PNG, atau WEBP yang valid.' };
  }
  const buffer = Buffer.from(base64Payload, 'base64');
  if (buffer.length === 0) {
    return { error: 'File bukti pembayaran kosong.' };
  }
  if (buffer.length > MAX_BUKTI_BYTES) {
    return { error: 'Ukuran bukti pembayaran maksimal 2 MB.' };
  }

  const isJpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng = buffer.length >= 8
    && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isWebp = buffer.length >= 12
    && buffer.subarray(0, 4).toString('ascii') === 'RIFF'
    && buffer.subarray(8, 12).toString('ascii') === 'WEBP';

  const mimeMatchesBytes =
    ((declaredSubtype === 'jpeg' || declaredSubtype === 'jpg') && isJpeg)
    || (declaredSubtype === 'png' && isPng)
    || (declaredSubtype === 'webp' && isWebp);

  if (!mimeMatchesBytes) {
    return { error: 'Format bukti pembayaran harus berupa gambar JPG, PNG, atau WEBP yang valid.' };
  }

  const ext = isPng ? 'png' : (isWebp ? 'webp' : 'jpg');
  return { buffer, ext };
}

function simpanFileBukti(kode, { buffer, ext }) {
  fs.mkdirSync(BUKTI_DIR, { recursive: true, mode: 0o750 });
  const filename = `bukti-${kode.toLowerCase()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
  const targetPath = path.join(BUKTI_DIR, filename);
  fs.writeFileSync(targetPath, buffer, { flag: 'wx', mode: 0o640 });
  return {
    publicPath: `/uploads/bukti/${filename}`,
    absolutePath: targetPath,
  };
}

async function createPesanan(req, res) {
  const nama = sanitizePlainText(req.body?.nama);
  const tanggal = sanitizePlainText(req.body?.tanggal_acara);
  const alamat = sanitizePlainText(req.body?.alamat);
  const catatanUmum = sanitizePlainText(req.body?.catatan);
  const latitudeRaw = req.body?.latitude;
  const longitudeRaw = req.body?.longitude;
  const lokasiManual = req.body?.lokasi_manual === true;
  const hasLatitude = latitudeRaw !== undefined && latitudeRaw !== null && latitudeRaw !== '';
  const hasLongitude = longitudeRaw !== undefined && longitudeRaw !== null && longitudeRaw !== '';
  const latitude = !lokasiManual && hasLatitude ? Number(latitudeRaw) : null;
  const longitude = !lokasiManual && hasLongitude ? Number(longitudeRaw) : null;

  if (nama === null || tanggal === null || alamat === null || catatanUmum === null) {
    return res.status(400).json({ status: 'error', message: 'Nama, menu, jumlah porsi, tanggal, dan alamat harus diisi dengan benar.' });
  }

  const isCartPayload = Array.isArray(req.body?.items);
  let requestedItems = [];
  if (isCartPayload) {
    if (req.body.items.length === 0 || req.body.items.length > 20) {
      return res.status(400).json({ status: 'error', message: 'Pilih minimal 1 menu di keranjang (maksimal 20 item).' });
    }
    const mergedMap = new Map();
    for (const entry of req.body.items) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return res.status(400).json({ status: 'error', message: 'Nama, menu, jumlah porsi, tanggal, dan alamat harus diisi dengan benar.' });
      }
      const idItem = String(entry.id_makanan ?? '').trim();
      const qtyItem = Number(entry.jumlah);
      const noteItem = sanitizePlainText(entry.catatan);
      if (
        !idValid(idItem)
        || !Number.isInteger(qtyItem)
        || qtyItem < 1
        || qtyItem > 10000
        || noteItem === null
        || noteItem.length > 160
      ) {
        return res.status(400).json({ status: 'error', message: 'Nama, menu, jumlah porsi, tanggal, dan alamat harus diisi dengan benar.' });
      }
      if (noteItem && containsUnsafeMarkupOrScheme(noteItem)) {
        return res.status(400).json({ status: 'error', message: 'Catatan tidak boleh mengandung tag HTML atau skrip.' });
      }
      const prev = mergedMap.get(idItem);
      if (prev) {
        if (prev.jumlah + qtyItem > 10000) {
          return res.status(400).json({ status: 'error', message: 'Jumlah porsi melebihi batas maksimal.' });
        }
        prev.jumlah += qtyItem;
        if (noteItem) prev.catatan = prev.catatan ? `${prev.catatan}; ${noteItem}`.slice(0, 160) : noteItem;
      } else {
        mergedMap.set(idItem, { id_makanan: idItem, jumlah: qtyItem, catatan: noteItem });
      }
    }
    requestedItems = Array.from(mergedMap.values());
  } else {
    const idMakanan = String(req.body?.id_makanan ?? '').trim();
    const jumlah = Number(req.body?.jumlah);
    if (
      !idValid(idMakanan)
      || !Number.isInteger(jumlah)
      || jumlah < 1
      || jumlah > 10000
      || catatanUmum.length > 500
    ) {
      return res.status(400).json({ status: 'error', message: 'Nama, menu, jumlah porsi, tanggal, dan alamat harus diisi dengan benar.' });
    }
    requestedItems = [{ id_makanan: idMakanan, jumlah, catatan: catatanUmum }];
  }

  if (
    !nama || nama.length > 100
    || !alamat || alamat.length > 500
    || catatanUmum.length > 500
    || !/^\d{4}-\d{2}-\d{2}$/.test(tanggal)
    || (!lokasiManual && (!hasLatitude || !hasLongitude))
    || (!lokasiManual && (hasLatitude !== hasLongitude || !Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180))
  ) {
    return res.status(400).json({ status: 'error', message: 'Nama, menu, jumlah porsi, tanggal, dan alamat harus diisi dengan benar.' });
  }

  if (
    containsUnsafeMarkupOrScheme(nama)
    || containsUnsafeMarkupOrScheme(alamat)
    || (catatanUmum && containsUnsafeMarkupOrScheme(catatanUmum))
  ) {
    return res.status(400).json({ status: 'error', message: 'Nama, alamat atau catatan tidak valid.' });
  }

  if (lokasiManual && !/\bmanado\b/i.test(alamat)) {
    return res.status(400).json({ status: 'error', message: 'Untuk alamat manual, cantumkan kata "Manado" pada alamat.' });
  }
  if (!lokasiManual && hasLatitude && jarakMeter(latitude, longitude, 1.482384, 124.840379) > 15000) {
    return res.status(400).json({ status: 'error', message: 'Lokasi pengantaran harus berada di sekitar Manado.' });
  }
  const tanggalValid = new Date(`${tanggal}T00:00:00Z`);
  if (Number.isNaN(tanggalValid.getTime()) || tanggalValid.toISOString().slice(0, 10) !== tanggal) {
    return res.status(400).json({ status: 'error', message: 'Tanggal acara tidak valid.' });
  }

  const metodePembayaran = normalisasiMetodePembayaran(req.body?.metode_pembayaran);
  if (!metodePembayaran) {
    return res.status(400).json({ status: 'error', message: 'Metode pembayaran harus COD atau Transfer ATM.' });
  }

  let parsedBukti = null;
  if (metodePembayaran === 'Transfer ATM') {
    const hasilBukti = parseAndValidateBukti(req.body?.bukti_pembayaran_data);
    if (hasilBukti.error) {
      return res.status(400).json({ status: 'error', message: hasilBukti.error });
    }
    parsedBukti = hasilBukti;
  }

  let ringkasanMakanan = '';
  let jumlahTotal = 0;
  let totalHarga = 0;
  let catatanGabungan = null;

  if (isCartPayload) {
    const semuaMakanan = await getAllMakanan();
    const byId = new Map(semuaMakanan.map((row) => [String(row.id_makanan), row]));
    const resolved = [];
    for (const item of requestedItems) {
      const found = byId.get(item.id_makanan);
      if (!found) {
        return res.status(404).json({ status: 'error', message: 'Menu tidak ditemukan.' });
      }
      const stokTersedia = Number(found.stok);
      if (Number.isFinite(stokTersedia) && stokTersedia < item.jumlah) {
        return res.status(400).json({
          status: 'error',
          message: stokTersedia <= 0
            ? `Stok ${found.makanan} sedang habis.`
            : `Stok ${found.makanan} tidak mencukupi (tersisa ${stokTersedia} porsi).`,
        });
      }
      resolved.push({
        nama: found.makanan,
        harga: Number(found.harga),
        jumlah: item.jumlah,
        catatan: item.catatan,
      });
    }
    jumlahTotal = resolved.reduce((acc, item) => acc + item.jumlah, 0);
    if (jumlahTotal > 10000) {
      return res.status(400).json({ status: 'error', message: 'Total porsi melebihi batas maksimal 10.000 porsi.' });
    }
    totalHarga = resolved.reduce((acc, item) => acc + item.harga * item.jumlah, 0);
    ringkasanMakanan = resolved.length === 1
      ? resolved[0].nama
      : resolved.map((item) => `${item.nama} (${item.jumlah}x)`).join(', ');
    const catatanParts = resolved
      .filter((item) => item.catatan)
      .map((item) => (resolved.length === 1 ? item.catatan : `${item.nama}: ${item.catatan}`));
    if (catatanUmum) catatanParts.push(catatanUmum);
    catatanGabungan = catatanParts.length ? catatanParts.join(' | ').slice(0, 500) : null;
  } else {
    const single = requestedItems[0];
    const makanan = await getMakananById(single.id_makanan);
    if (!makanan) return res.status(404).json({ status: 'error', message: 'Menu tidak ditemukan.' });
    const stokTersedia = Number(makanan.stok);
    if (Number.isFinite(stokTersedia) && stokTersedia < single.jumlah) {
      return res.status(400).json({
        status: 'error',
        message: stokTersedia <= 0
          ? `Stok ${makanan.makanan} sedang habis.`
          : `Stok ${makanan.makanan} tidak mencukupi (tersisa ${stokTersedia} porsi).`,
      });
    }
    ringkasanMakanan = makanan.makanan;
    jumlahTotal = single.jumlah;
    totalHarga = Number(makanan.harga) * single.jumlah;
    catatanGabungan = single.catatan || null;
  }

  if (!Number.isSafeInteger(totalHarga) || totalHarga < 0) {
    return res.status(400).json({ status: 'error', message: 'Total harga pesanan tidak valid.' });
  }

  const kode = `MAN-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const savedBukti = parsedBukti ? simpanFileBukti(kode, parsedBukti) : null;

  try {
    const pesanan = await pesananModel.buatPesanan({
      kode,
      nama,
      makanan: ringkasanMakanan,
      jumlah: jumlahTotal,
      tanggal,
      alamat,
      latitude,
      longitude,
      total: totalHarga,
      metodePembayaran,
      buktiPembayaran: savedBukti ? savedBukti.publicPath : null,
      catatan: catatanGabungan,
    });
    const block = await blockchainModel.recordOrderCreated(pesanan);
    void notifyAdminsNewOrder(pesanan);
    res.status(201).json({
      status: 'success',
      message: 'Pesanan berhasil dicatat.',
      data: pesanan,
      blockchain: block,
    });
  } catch (err) {
    if (savedBukti && savedBukti.absolutePath) {
      try { fs.unlinkSync(savedBukti.absolutePath); } catch (_) {}
    }
    throw err;
  }
}

function jarakMeter(lat1, lon1, lat2, lon2) {
  const rad = (degrees) => degrees * Math.PI / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function getStatusPesanan(req, res) {
  const kode = sanitizePlainText(req.params.kode);
  const normalizedKode = kode ? kode.toUpperCase() : '';
  if (!isValidOrderCode(normalizedKode)) {
    return res.status(400).json({ status: 'error', message: 'Format kode pesanan tidak valid.' });
  }
  const pesanan = await pesananModel.getPesananByKode(normalizedKode);
  if (!pesanan) return res.status(404).json({ status: 'error', message: 'Kode pesanan tidak ditemukan.' });
  const blockchain = await blockchainModel.getOrderLedgerSummary(normalizedKode);
  res.status(200).json({ status: 'success', data: pesanan, blockchain });
}

async function getPesanan(req, res) {
  res.status(200).json(await pesananModel.getAllPesanan());
}

async function updateStatusPesanan(req, res) {
  if (!idValid(req.params.id)) return res.status(400).json({ status: 'error', message: 'ID pesanan tidak valid.' });
  const status = sanitizePlainText(req.body?.status);
  if (!status || !['Baru', 'Diproses', 'Selesai', 'Ditolak'].includes(status)) {
    return res.status(400).json({ status: 'error', message: 'Status harus Baru, Diproses, Selesai, atau Ditolak.' });
  }
  const alasanRaw = sanitizePlainText(req.body?.alasan_penolakan);
  if (alasanRaw === null || alasanRaw.length > 250) {
    return res.status(400).json({ status: 'error', message: 'Alasan penolakan maksimal 250 karakter.' });
  }
  if (alasanRaw && containsUnsafeMarkupOrScheme(alasanRaw)) {
    return res.status(400).json({ status: 'error', message: 'Alasan penolakan tidak boleh mengandung tag HTML atau skrip.' });
  }
  const alasanPenolakan = status === 'Ditolak'
    ? (alasanRaw || 'Bukti pembayaran tidak valid.')
    : null;
  const pesanan = await pesananModel.updateStatusPesanan(req.params.id, status, alasanPenolakan);
  if (!pesanan) return res.status(404).json({ status: 'error', message: 'Pesanan tidak ditemukan.' });
  const block = await blockchainModel.recordStatusUpdated(pesanan);
  res.status(200).json({ status: 'success', data: pesanan, blockchain: block });
}

async function getBlockchain(req, res) {
  const limitRaw = req.query?.limit;
  let limit = 50;
  if (limitRaw !== undefined && limitRaw !== '') {
    const parsedLimit = parseStrictNonNegativeInt(limitRaw, { min: 1, max: 100 });
    if (parsedLimit === null) {
      return res.status(400).json({
        status: 'error',
        message: 'Parameter limit harus berupa bilangan bulat antara 1 sampai 100.',
      });
    }
    limit = parsedLimit;
  }

  const { verification, blocks } = await blockchainModel.getChainVerification();
  const recentBlocks = blocks.slice(-limit).reverse();
  res.status(200).json({
    status: 'success',
    verification,
    blocks: recentBlocks,
  });
}

async function verifyBlockchain(req, res) {
  const { verification } = await blockchainModel.getChainVerification();
  res.status(200).json({
    status: 'success',
    verification,
  });
}

async function getBlockchainByOrder(req, res) {
  const kode = sanitizePlainText(req.params.kode);
  const normalizedKode = kode ? kode.toUpperCase() : '';
  if (!isValidOrderCode(normalizedKode)) {
    return res.status(400).json({ status: 'error', message: 'Format kode pesanan tidak valid.' });
  }
  const blockchain = await blockchainModel.getOrderLedgerSummary(normalizedKode);
  if (!blockchain.recorded) {
    return res.status(404).json({
      status: 'error',
      message: 'Blok transaksi untuk kode pesanan ini tidak ditemukan.',
    });
  }
  res.status(200).json({
    status: 'success',
    kode_pesanan: normalizedKode,
    blockchain,
  });
}

function validasiRekening(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Data rekening tidak valid.' };
  }
  const namaBank = sanitizePlainText(body.nama_bank);
  const nomorRekening = sanitizePlainText(body.nomor_rekening);
  const atasNama = sanitizePlainText(body.atas_nama);

  if (namaBank === null || nomorRekening === null || atasNama === null) {
    return { error: 'Nama bank, nomor rekening, dan atas nama harus berupa teks yang valid.' };
  }
  if (!namaBank || !nomorRekening || !atasNama) {
    return { error: 'Nama bank, nomor rekening, dan atas nama wajib diisi.' };
  }
  if (namaBank.length > 60 || nomorRekening.length > 50 || atasNama.length > 100) {
    return { error: 'Nama bank maks 60 karakter, nomor rekening maks 50 karakter, atas nama maks 100 karakter.' };
  }
  if (
    containsUnsafeMarkupOrScheme(namaBank)
    || containsUnsafeMarkupOrScheme(atasNama)
  ) {
    return { error: 'Data rekening tidak boleh mengandung tag HTML atau skrip.' };
  }
  if (!isValidBankAccountNumber(nomorRekening)) {
    return { error: 'Nomor rekening hanya boleh berisi angka, spasi, atau tanda hubung (minimal 3 karakter).' };
  }

  return {
    data: {
      nama_bank: namaBank,
      nomor_rekening: nomorRekening,
      atas_nama: atasNama,
    },
  };
}

async function getRekening(req, res) {
  const rekening = await rekeningModel.getAllRekening();
  res.status(200).json(rekening);
}

async function createRekening(req, res) {
  const { error, data } = validasiRekening(req.body);
  if (error) return res.status(400).json({ status: 'error', message: error });
  const rekening = await rekeningModel.createRekening(data);
  res.status(201).json({ status: 'success', data: rekening });
}

async function updateRekening(req, res) {
  if (!idValid(req.params.id)) {
    return res.status(400).json({ status: 'error', message: 'ID rekening tidak valid.' });
  }
  const { error, data } = validasiRekening(req.body);
  if (error) return res.status(400).json({ status: 'error', message: error });
  const rekening = await rekeningModel.updateRekening(req.params.id, data);
  if (!rekening) return res.status(404).json({ status: 'error', message: 'Rekening tidak ditemukan.' });
  res.status(200).json({ status: 'success', data: rekening });
}

async function deleteRekening(req, res) {
  if (!idValid(req.params.id)) {
    return res.status(400).json({ status: 'error', message: 'ID rekening tidak valid.' });
  }
  const rekening = await rekeningModel.deleteRekening(req.params.id);
  if (!rekening) return res.status(404).json({ status: 'error', message: 'Rekening tidak ditemukan.' });
  res.status(200).json({ status: 'success', message: 'Rekening berhasil dihapus.', data: rekening });
}

module.exports = {
  getStatus,
  postChat,
  getProduk,
  getProdukById,
  createProduk,
  updateProduk,
  deleteProduk,
  createPesanan,
  getStatusPesanan,
  getPesanan,
  updateStatusPesanan,
  getRekening,
  createRekening,
  updateRekening,
  deleteRekening,
  getBlockchain,
  verifyBlockchain,
  getBlockchainByOrder,
  isOperationalHoursQuestion,
  isOperationalLocationQuestion,
};
