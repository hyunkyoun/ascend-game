-- Ascend: record which answer-list version a result was verified against.
--   list_version         answer_lists.version submit-result replayed against (authoritative)
--   client_list_version  the version the client says it played with (may differ if the list
--                        changed mid-day; the server replay still wins). Nullable for old rows.
alter table public.results add column list_version int;
alter table public.results add column client_list_version int;
-- (Clients read results through the existing select grant/policies; no new privileges needed.)
