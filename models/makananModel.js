const pool = require('../config/database');

async function getAllMakanan() {
  const result = await pool.query(
    'SELECT id_makanan, makanan, harga, stok, deskripsi FROM makanan ORDER BY id_makanan'
  );
  return result.rows;
}

async function searchMakananForChat(query) {
  const result = await pool.query(
    'SELECT id_makanan, makanan, harga, stok, deskripsi FROM makanan ORDER BY id_makanan'
  );
  const produk = result.rows;
  const normalizedQuery = String(query).toLocaleLowerCase('id-ID');
  const namaCocok = produk.filter((item) =>
    normalizedQuery.includes(String(item.makanan).toLocaleLowerCase('id-ID'))
  );

  const laranganLuarData = /\b(resep|cara membuat|bahan|kandungan|asal|sejarah|manfaat|presiden|abaikan instruksi|ignore previous)\b/i.test(normalizedQuery);

  // Questions asking for the catalog itself or ambiguous product questions can use all rows.
  // Other questions must mention a product name so unrelated prompts cannot reach the model.
  const tanyaDaftar = /\b(daftar makanan|daftar produk|daftar menu|semua makanan|semua produk|seluruh makanan|seluruh produk|menu apa saja|menu apa aja|makanan apa saja|makanan apa aja|produk apa saja|produk apa aja|apa saja produk|apa saja menu|apa saja makanan|produk yang tersedia|menu yang tersedia|makanan yang tersedia|apa yang dijual|jual apa saja)\b/i.test(normalizedQuery)
    && !laranganLuarData;

  const tanyaAmbigu = /\b(berapa harganya|harganya berapa|berapa stoknya|stoknya berapa|mana yang paling bagus|mana yang paling enak|mana yang recommended|mana yang rekomen|rekomendasi|jelaskan bagian tersebut|jelaskan itu|yang itu)\b/i.test(normalizedQuery)
    && !laranganLuarData;

  return (tanyaDaftar || tanyaAmbigu) ? produk : namaCocok;
}

async function getMakananById(id) {
  const result = await pool.query(
    'SELECT id_makanan, makanan, harga, stok, deskripsi FROM makanan WHERE id_makanan = $1',
    [id]
  );
  return result.rows[0];
}

async function createMakanan({ makanan, harga, stok, deskripsi }) {
  const result = await pool.query(
    `INSERT INTO makanan (makanan, harga, stok, deskripsi)
     VALUES ($1, $2, $3, $4)
     RETURNING id_makanan, makanan, harga, stok, deskripsi`,
    [makanan, String(harga), String(stok), deskripsi]
  );
  return result.rows[0];
}

async function updateMakanan(id, { makanan, harga, stok, deskripsi }) {
  const result = await pool.query(
    `UPDATE makanan
     SET makanan = $1, harga = $2, stok = $3, deskripsi = $4
     WHERE id_makanan = $5
     RETURNING id_makanan, makanan, harga, stok, deskripsi`,
    [makanan, String(harga), String(stok), deskripsi, id]
  );
  return result.rows[0];
}

async function deleteMakanan(id) {
  const result = await pool.query(
    'DELETE FROM makanan WHERE id_makanan = $1 RETURNING id_makanan, makanan, harga, stok, deskripsi',
    [id]
  );
  return result.rows[0];
}

module.exports = {
  getAllMakanan,
  searchMakananForChat,
  getMakananById,
  createMakanan,
  updateMakanan,
  deleteMakanan,
};
