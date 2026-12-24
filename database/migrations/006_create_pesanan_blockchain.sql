CREATE TABLE IF NOT EXISTS pesanan_blockchain (
  id_block BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  block_index BIGINT NOT NULL UNIQUE CHECK (block_index > 0),
  kode_pesanan VARCHAR(16) NOT NULL,
  event_type VARCHAR(32) NOT NULL CHECK (event_type IN ('ORDER_CREATED', 'STATUS_UPDATED')),
  payload JSONB NOT NULL,
  payload_hash CHAR(64) NOT NULL,
  previous_hash CHAR(64) NOT NULL,
  nonce INTEGER NOT NULL DEFAULT 0 CHECK (nonce >= 0),
  timestamp_iso VARCHAR(40) NOT NULL,
  block_hash CHAR(64) NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS pesanan_blockchain_kode_idx
  ON pesanan_blockchain (kode_pesanan, block_index ASC);
