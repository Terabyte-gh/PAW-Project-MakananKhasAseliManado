ALTER TABLE pesanan
  ADD COLUMN IF NOT EXISTS alasan_penolakan TEXT;

DO $$
DECLARE
  constraint_rec RECORD;
BEGIN
  FOR constraint_rec IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'pesanan'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE pesanan DROP CONSTRAINT IF EXISTS %I', constraint_rec.conname);
  END LOOP;

  ALTER TABLE pesanan ADD CONSTRAINT pesanan_status_check
    CHECK (status IN ('Baru', 'Diproses', 'Selesai', 'Ditolak'));
END $$;
