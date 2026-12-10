-- Ascend review fix I2: default privileges for objects created later by `postgres`.
--
-- Postgres grants EXECUTE on every new function to PUBLIC by default. That default is global, so it
-- can only be revoked with a global (not per-schema) ALTER DEFAULT PRIVILEGES. After this, new
-- functions created by `postgres` are executable only by their owner until a migration grants them.
alter default privileges for role postgres revoke execute on functions from public;

-- Supabase's per-schema "grant all to anon, authenticated" defaults were revoked in 0002; also drop
-- any global ones, so new tables/sequences/functions in any schema start with no client access.
alter default privileges for role postgres revoke all on tables from anon, authenticated;
alter default privileges for role postgres revoke all on sequences from anon, authenticated;
alter default privileges for role postgres revoke execute on functions from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated;

-- The service role keeps working on new objects (Edge Functions, scripts).
alter default privileges for role postgres in schema public grant all on tables to service_role;
alter default privileges for role postgres in schema public grant all on sequences to service_role;
alter default privileges for role postgres in schema public grant execute on functions to service_role;
