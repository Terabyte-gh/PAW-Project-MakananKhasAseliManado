const fs = require('fs');
const path = require('path');
const config = require('../config/config');
const { searchMakananForChat } = require('../models/makananModel');
const { jawabTentangMakanan } = require('../services/gemini.service');
const crypto = require('crypto');
const pesananModel = require('../models/pesananModel');
const rekeningModel = require('../models/rekeningModel');
const { formatRupiah } = require('../utils/format');
const {
  getAllMakanan,
  getMakananById,
  createMakanan,
  updateMakanan,
  deleteMakanan,
} = require('../models/makananModel');

function getStatus(req, res) {
  res.status(200).json({
    status: 'success',
    message: 'Server berjalan dengan baik',
    app: config.appName,
    timestamp: new Date().toISOString(),
    uptime: `${process.uptime().toFixed(2)} detik`,
  });
}

function formatRingkasanProdukLokal(produk) {
  return produk
    .map((item) => `${item.makanan}: ${formatRupiah(item.harga)} (Stok: ${item.stok} porsi). ${item.deskripsi}`)
    .join('\n');
}

async function postChat(req, res) {
  const pertanyaan = String(req.body?.message || '').trim();
  if (!pertanyaan || pertanyaan.length > 500) {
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
      reply: 'Halo, bro! Mau lihat menu, pesan makanan, cek status pesanan, atau tanya harga, stok, jam buka, dan area antar? Kamu bisa pilih tombol cepat yang tersedia di chat ini.',
    });
  }

  const matchKodeLangsung = pertanyaan.match(/\b(MAN-[A-Z0-9]{4,12})\b/i);
  const matchPerintahStatus = pertanyaan.match(/^(?:cek\s+status|status\s+pesanan|lacak\s+pesanan|cek\s+pesanan|cek\s+kode)\s*(?:pesanan\s*)?(?::\s*)?([A-Za-z0-9-]+)?$/i);
  const kodeDicek = matchKodeLangsung
    ? matchKodeLangsung[1].trim().toUpperCase()
    : (matchPerintahStatus && matchPerintahStatus[1] ? matchPerintahStatus[1].trim().toUpperCase() : '');

  if (kodeDicek) {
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
    return res.status(200).json({
      status: 'success',
      reply: baris.join('\n'),
    });
  }

  const tanyaStatusTanpaKode = /\b(cek status|status pesanan|lacak pesanan|cek pesanan|cek kode)\b/i.test(normalized);
  if (tanyaStatusTanpaKode) {
    return res.status(200).json({
      status: 'success',
      reply: 'Silakan ketik kode pesanan kamu di chat ini (contoh: MAN-A1B2C3D4) untuk mengecek status terbaru.',
    });
  }

  const tanyaJamBuka = /\b(jam buka|jam operasional|operasional|buka jam berapa|jam berapa buka|tutup jam berapa|jam berapa tutup|sampai jam berapa|buka setiap hari|setiap hari buka|buka hari apa|hari apa buka)\b/i.test(normalized);
  if (tanyaJamBuka) {
    return res.status(200).json({
      status: 'success',
      reply: 'Kami buka setiap hari pukul 08.00 sampai 20.00 WITA.',
    });
  }

  const tanyaAreaAntar = /\b(area antar|wilayah antar|jangkauan antar|bisa antar|ongkir|pengantaran|antar ke mana|daerah antar)\b/i.test(normalized);
  if (tanyaAreaAntar) {
    return res.status(200).json({
      status: 'success',
      reply: 'Pengantaran saat ini tersedia untuk wilayah Kota Manado (radius 15 km dari pusat kota).',
    });
  }

  const tanyaDaftarMenu = /^(lihat\s+)?(menu|daftar menu|daftar makanan|daftar produk|menu apa saja|menu apa aja|makanan apa saja|makanan apa aja|produk apa saja|produk apa aja|semua makanan|semua produk)$/i.test(normalized);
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
    const topikKatalog = /\b(makanan|menu|produk|harga|stok|deskripsi|berapa|ada|jual|jualan|katalog)\b/i.test(pertanyaan);
    return res.status(200).json({
      status: 'success',
      reply: topikKatalog
        ? 'Maaf, informasi tersebut tidak ada di data makanan kami. Ketik "menu" untuk melihat daftar lengkap atau hubungi langsung pemilik katering pada jam operasional 08.00 sampai 20.00 WITA.'
        : 'Maaf, pertanyaan itu di luar topik katalog kami. Kamu bisa pilih tombol cepat (Lihat Menu, Pesan Sekarang, atau Cek Status Pesanan) atau hubungi langsung pemilik katering pada jam operasional 08.00 sampai 20.00 WITA.',
    });
  }

  try {
    const reply = await jawabTentangMakanan(pertanyaan, produk);
    res.status(200).json({ status: 'success', reply });
  } catch (error) {
    res.status(200).json({
      status: 'success',
      reply: formatRingkasanProdukLokal(produk),
    });
  }
}

function idValid(id) {
  return /^\d+$/.test(String(id));
}

function validasiProduk(body) {
  const { makanan, harga, stok, deskripsi } = body || {};
  const wajib = { makanan, harga, stok, deskripsi };
  const kosong = Object.keys(wajib).filter((key) => !String(wajib[key] ?? '').trim());

  if (kosong.length > 0) {
    return { error: `Field wajib belum diisi: ${kosong.join(', ')}` };
  }

  if (String(makanan).length > 50 || String(deskripsi).length > 256) {
    return { error: 'makanan maksimal 50 karakter, deskripsi maksimal 256 karakter' };
  }

  const hargaAngka = String(harga).replace(/[^0-9]/g, '');
  const stokAngka = String(stok).replace(/[^0-9]/g, '');

  if (!hargaAngka || !stokAngka) {
    return { error: 'harga dan stok harus berupa angka' };
  }

  return {
    data: {
      makanan: String(makanan).trim(),
      harga: hargaAngka,
      stok: stokAngka,
      deskripsi: String(deskripsi).trim(),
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
const BUKTI_DIR = path.join(__dirname, '..', 'public', 'uploads', 'bukti');

function normalisasiMetodePembayaran(raw) {
  const teks = String(raw || 'COD').trim().toLocaleLowerCase('id-ID');
  if (teks === 'cod' || teks === 'cash on delivery') return 'COD';
  if (teks === 'transfer atm' || teks === 'transfer_atm' || teks === 'atm') return 'Transfer ATM';
  return null;
}

function parseAndValidateBukti(dataUrl) {
  const raw = String(dataUrl || '').trim();
  if (!raw) {
    return { error: 'Bukti pembayaran wajib diunggah untuk metode Transfer ATM.' };
  }
  const match = raw.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    return { error: 'Format bukti pembayaran harus berupa gambar JPG, PNG, atau WEBP yang valid.' };
  }
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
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

  if (!isJpeg && !isPng && !isWebp) {
    return { error: 'Format bukti pembayaran harus berupa gambar JPG, PNG, atau WEBP yang valid.' };
  }

  const ext = isPng ? 'png' : (isWebp ? 'webp' : 'jpg');
  return { buffer, ext };
}

function simpanFileBukti(kode, { buffer, ext }) {
  fs.mkdirSync(BUKTI_DIR, { recursive: true });
  const filename = `bukti-${kode.toLowerCase()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(BUKTI_DIR, filename), buffer);
  return `/uploads/bukti/${filename}`;
}

async function createPesanan(req, res) {
  const nama = String(req.body?.nama || '').trim();
  const tanggal = String(req.body?.tanggal_acara || '').trim();
  const alamat = String(req.body?.alamat || '').trim();
  const latitudeRaw = req.body?.latitude;
  const longitudeRaw = req.body?.longitude;
  const lokasiManual = req.body?.lokasi_manual === true;
  const hasLatitude = latitudeRaw !== undefined && latitudeRaw !== null && latitudeRaw !== '';
  const hasLongitude = longitudeRaw !== undefined && longitudeRaw !== null && longitudeRaw !== '';
  const latitude = !lokasiManual && hasLatitude ? Number(latitudeRaw) : null;
  const longitude = !lokasiManual && hasLongitude ? Number(longitudeRaw) : null;

  const isCartPayload = Array.isArray(req.body?.items);
  let requestedItems = [];
  if (isCartPayload) {
    if (req.body.items.length === 0 || req.body.items.length > 20) {
      return res.status(400).json({ status: 'error', message: 'Pilih minimal 1 menu di keranjang (maksimal 20 item).' });
    }
    const mergedMap = new Map();
    for (const entry of req.body.items) {
      const idItem = String(entry?.id_makanan ?? '').trim();
      const qtyItem = Number(entry?.jumlah);
      const noteItem = String(entry?.catatan || '').trim();
      if (!idValid(idItem) || !Number.isInteger(qtyItem) || qtyItem < 1 || qtyItem > 10000 || noteItem.length > 160) {
        return res.status(400).json({ status: 'error', message: 'Nama, menu, jumlah porsi, tanggal, dan alamat harus diisi dengan benar.' });
      }
      const prev = mergedMap.get(idItem);
      if (prev) {
        prev.jumlah += qtyItem;
        if (noteItem) prev.catatan = prev.catatan ? `${prev.catatan}; ${noteItem}`.slice(0, 160) : noteItem;
      } else {
        mergedMap.set(idItem, { id_makanan: idItem, jumlah: qtyItem, catatan: noteItem });
      }
    }
    requestedItems = Array.from(mergedMap.values());
  } else {
    const idMakanan = String(req.body?.id_makanan || '').trim();
    const jumlah = Number(req.body?.jumlah);
    const catatanSingle = String(req.body?.catatan || '').trim();
    if (!idValid(idMakanan) || !Number.isInteger(jumlah) || jumlah < 1 || jumlah > 10000 || catatanSingle.length > 500) {
      return res.status(400).json({ status: 'error', message: 'Nama, menu, jumlah porsi, tanggal, dan alamat harus diisi dengan benar.' });
    }
    requestedItems = [{ id_makanan: idMakanan, jumlah, catatan: catatanSingle }];
  }

  if (
    !nama || nama.length > 100
    || !alamat || alamat.length > 500
    || !/^\d{4}-\d{2}-\d{2}$/.test(tanggal)
    || (!lokasiManual && (!hasLatitude || !hasLongitude))
    || (!lokasiManual && (hasLatitude !== hasLongitude || !Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180))
  ) {
    return res.status(400).json({ status: 'error', message: 'Nama, menu, jumlah porsi, tanggal, dan alamat harus diisi dengan benar.' });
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
    totalHarga = resolved.reduce((acc, item) => acc + item.harga * item.jumlah, 0);
    ringkasanMakanan = resolved.length === 1
      ? resolved[0].nama
      : resolved.map((item) => `${item.nama} (${item.jumlah}x)`).join(', ');
    const catatanParts = resolved
      .filter((item) => item.catatan)
      .map((item) => (resolved.length === 1 ? item.catatan : `${item.nama}: ${item.catatan}`));
    const catatanUmum = String(req.body?.catatan || '').trim();
    if (catatanUmum) catatanParts.push(catatanUmum);
    catatanGabungan = catatanParts.length ? catatanParts.join(' | ').slice(0, 500) : null;
  } else {
    const single = requestedItems[0];
    const makanan = await getMakananById(single.id_makanan);
    if (!makanan) return res.status(404).json({ status: 'error', message: 'Menu tidak ditemukan.' });
    ringkasanMakanan = makanan.makanan;
    jumlahTotal = single.jumlah;
    totalHarga = Number(makanan.harga) * single.jumlah;
    catatanGabungan = single.catatan || null;
  }

  const kode = `MAN-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const buktiPembayaran = parsedBukti ? simpanFileBukti(kode, parsedBukti) : null;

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
    buktiPembayaran,
    catatan: catatanGabungan,
  });
  res.status(201).json({ status: 'success', message: 'Pesanan berhasil dicatat.', data: pesanan });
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
  const kode = String(req.params.kode || '').trim().toUpperCase();
  const pesanan = await pesananModel.getPesananByKode(kode);
  if (!pesanan) return res.status(404).json({ status: 'error', message: 'Kode pesanan tidak ditemukan.' });
  res.status(200).json({ status: 'success', data: pesanan });
}

async function getPesanan(req, res) {
  res.status(200).json(await pesananModel.getAllPesanan());
}

async function updateStatusPesanan(req, res) {
  if (!idValid(req.params.id)) return res.status(400).json({ status: 'error', message: 'ID pesanan tidak valid.' });
  const status = String(req.body?.status || '').trim();
  if (!['Baru', 'Diproses', 'Selesai', 'Ditolak'].includes(status)) {
    return res.status(400).json({ status: 'error', message: 'Status harus Baru, Diproses, Selesai, atau Ditolak.' });
  }
  const alasanRaw = String(req.body?.alasan_penolakan || '').trim();
  if (alasanRaw.length > 250) {
    return res.status(400).json({ status: 'error', message: 'Alasan penolakan maksimal 250 karakter.' });
  }
  const alasanPenolakan = status === 'Ditolak'
    ? (alasanRaw || 'Bukti pembayaran tidak valid.')
    : null;
  const pesanan = await pesananModel.updateStatusPesanan(req.params.id, status, alasanPenolakan);
  if (!pesanan) return res.status(404).json({ status: 'error', message: 'Pesanan tidak ditemukan.' });
  res.status(200).json({ status: 'success', data: pesanan });
}

function validasiRekening(body) {
  const namaBank = String(body?.nama_bank || '').trim();
  const nomorRekening = String(body?.nomor_rekening || '').trim();
  const atasNama = String(body?.atas_nama || '').trim();

  if (!namaBank || !nomorRekening || !atasNama) {
    return { error: 'Nama bank, nomor rekening, dan atas nama wajib diisi.' };
  }
  if (namaBank.length > 60 || nomorRekening.length > 50 || atasNama.length > 100) {
    return { error: 'Nama bank maks 60 karakter, nomor rekening maks 50 karakter, atas nama maks 100 karakter.' };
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
};
