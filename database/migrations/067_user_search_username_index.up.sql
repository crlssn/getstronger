-- Searching for people matches the query against the name and the handle, but
-- only the name was indexed for it (013, 037). A btree cannot answer
-- LIKE '%q%', so the handle half of the OR was unindexable, and one
-- unindexable branch costs the other its index too: Postgres read the whole
-- users table for every search. The trigram index makes both halves
-- answerable, and the planner reaches them through a BitmapOr.
--
-- idx_users_username_lower stays: it enforces uniqueness, which this does not.
CREATE INDEX idx_users_username_trgm ON public.users USING gin (username gin_trgm_ops);
