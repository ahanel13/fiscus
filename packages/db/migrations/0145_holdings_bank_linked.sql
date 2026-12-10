-- An account that has synced from a bank isn't valued from its holdings, also once disconnected
-- (#587): the days valued so far stay as entered balances, as linking keeps them from now on.
UPDATE balance_snapshots b SET source = 'manual', updated_at = now()
-- Compared as text: the value was added by 0138, maybe in this same transaction.
WHERE b.source::text = 'holdings' AND EXISTS (
  SELECT 1 FROM accounts a WHERE a.id = b.account_id AND (a.connection_id IS NOT NULL OR EXISTS (
    SELECT 1 FROM balance_snapshots p WHERE p.account_id = a.id AND p.source = 'provider')));
