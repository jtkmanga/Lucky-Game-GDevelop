\set ON_ERROR_STOP on
-- Synthetic recent-result payloads close to V2 size, not copied player data.
-- Sample inline size reported separately. Comparisons at fresh insert (not retention churn).
CREATE TEMP TABLE sampled AS SELECT n,
 jsonb_build_object('schema_version',2,'m',n,'payload',(SELECT string_agg(md5(n::text||':'||k),'' ORDER BY k) FROM generate_series(1,26) k)) AS body,
 decode(md5(n::text)||md5('context:'||n),'hex') AS digest FROM generate_series(1,24000) n;
SELECT pg_current_wal_insert_lsn() AS before_old \gset
BEGIN;
INSERT INTO study.old_result SELECT 'lab-match-'||n,body,digest FROM sampled;
INSERT INTO study.old_award SELECT 'lab-match-'||n,'player-'||n%4800,10 FROM sampled;
COMMIT;
SELECT pg_current_wal_insert_lsn() AS after_old \gset
BEGIN;
INSERT INTO study.size_ticket SELECT (n%64)::smallint,n,digest FROM sampled;
COMMIT;
SELECT pg_current_wal_insert_lsn() AS after_compact \gset
BEGIN;
INSERT INTO study.size_detail SELECT (n%64)::smallint,n,body FROM sampled;
INSERT INTO study.size_award SELECT (n%64)::smallint,n,n%4800,10 FROM sampled;
COMMIT;
SELECT pg_current_wal_insert_lsn() AS after_detail \gset
SELECT jsonb_build_object('rows',24000,'meanSyntheticJsonbBytes',(SELECT avg(pg_column_size(body)) FROM sampled),
 'oldWal',pg_wal_lsn_diff(:'after_old',:'before_old'),'ticketWal',pg_wal_lsn_diff(:'after_compact',:'after_old'),
 'detailAndAwardWal',pg_wal_lsn_diff(:'after_detail',:'after_compact'),
 'walLiveFilesBytes',(SELECT sum(size) FROM pg_ls_waldir()),
 'relations',(SELECT jsonb_object_agg(k,jsonb_build_object('heap',pg_relation_size(('study.'||k)::regclass),'indexes',pg_indexes_size(('study.'||k)::regclass),'total',pg_total_relation_size(('study.'||k)::regclass)))
              FROM unnest(ARRAY['old_result','old_award','size_ticket','size_detail','size_award']) k));
