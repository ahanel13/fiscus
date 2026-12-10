-- Finnhub quotes US listings, in US dollars, and never said so: its closes were recorded with no
-- currency, so a security in another currency with the same ticker was valued at them (#586). They
-- are USD; the worker records them so from now on.
UPDATE prices SET currency = 'USD' WHERE provider = 'finnhub' AND currency IS NULL;
