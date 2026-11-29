ALTER TABLE pesanan
  ALTER COLUMN makanan TYPE TEXT;

ALTER TABLE pesanan
  ADD COLUMN IF NOT EXISTS catatan TEXT,
  ADD COLUMN IF NOT EXISTS metode_pembayaran VARCHAR(24) NOT NULL DEFAULT 'COD',
  ADD COLUMN IF NOT EXISTS bukti_pembayaran TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'pesanan_metode_pembayaran_check'
  ) THEN
    ALTER TABLE pesanan ADD CONSTRAINT pesanan_metode_pembayaran_check
      CHECK (metode_pembayaran IN ('COD', 'Transfer ATM'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'pesanan_bukti_atm_check'
  ) THEN
    ALTER TABLE pesanan ADD CONSTRAINT pesanan_bukti_atm_check
      CHECK (
        metode_pembayaran = 'COD'
        OR (bukti_pembayaran IS NOT NULL AND length(btrim(bukti_pembayaran)) > 0)
      );
  END IF;
END $$;
