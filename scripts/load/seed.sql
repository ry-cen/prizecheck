-- Synthetic collectors for a load test: 500 accounts with a session, Locations, four Decks and Holdings drawn from the
-- active catalog. 70% own 300 Editions, 25% own 2,000 and 5% own 10,000. Never run against a real database.
\set ON_ERROR_STOP on
SELECT setseed(0.42);
INSERT INTO "user"(id,name,email,"emailVerified") SELECT 'load-'||n,'Load '||n,'load-'||n||'@example.test',true FROM generate_series(1,500) n;
INSERT INTO session(id,"expiresAt",token,"updatedAt","userId") SELECT 'load-'||n,now()+interval '29 days','load-token-'||n,now(),'load-'||n FROM generate_series(1,500) n;
INSERT INTO owner_binding(singleton,user_id) VALUES(true,'load-1') ON CONFLICT DO NOTHING;
INSERT INTO location(id,owner_id,name,kind) SELECT gen_random_uuid(),'load-'||n,'Binder '||b,'storage_leaf' FROM generate_series(1,500) n, generate_series(1,6) b;
INSERT INTO location(id,owner_id,name,kind) SELECT gen_random_uuid(),'load-'||n,'Deck '||b,'deck' FROM generate_series(1,500) n, generate_series(1,4) b;
SET session_replication_role=replica; -- the per-row guards check rules this data keeps by construction
CREATE TEMP TABLE pool AS SELECT edition_id, row_number() OVER (ORDER BY random()) AS r
  FROM catalog_generation_edition WHERE generation_id=(SELECT active_generation FROM catalog_state);
CREATE UNIQUE INDEX ON pool(r);
CREATE TEMP TABLE leaves AS SELECT owner_id,id,row_number() OVER (PARTITION BY owner_id ORDER BY name)-1 AS leaf FROM location WHERE kind='storage_leaf' AND owner_id LIKE 'load-%';
INSERT INTO holding(owner_id,location_id,edition_id,quantity,version)
  SELECT 'load-'||n, l.id, p.edition_id, 1+(i%4), 1
  FROM generate_series(1,500) n
  CROSS JOIN LATERAL generate_series(1, CASE WHEN n%20=0 THEN 10000 WHEN n%4=1 THEN 2000 ELSE 300 END) i
  JOIN pool p ON p.r = 1+((n*7919+i) % (SELECT count(*) FROM pool))
  JOIN leaves l ON l.owner_id='load-'||n AND l.leaf=i%7;
INSERT INTO deck_list_line(owner_id,deck_id,edition_id,quantity)
  SELECT d.owner_id,d.id,p.edition_id,1+(i%4) FROM (SELECT owner_id,id,row_number() OVER (ORDER BY id) AS n FROM location WHERE kind='deck' AND owner_id LIKE 'load-%') d
  CROSS JOIN generate_series(1,22) i JOIN pool p ON p.r=1+((d.n*104729+i*31) % (SELECT count(*) FROM pool));
RESET session_replication_role;
-- Every Printing's art points at one stored 16 KB file, so art requests do real work and none goes upstream.
INSERT INTO art_object(printing_id,size,source_url,storage_key,sha256,content_type,byte_size)
  SELECT a.printing_id,s.size,CASE s.size WHEN 'small' THEN a.low_image_url ELSE a.high_image_url END,'load/card',:'art_sha','image/webp',16384
  FROM catalog_printing_art a CROSS JOIN (VALUES('small'),('large')) s(size)
  WHERE CASE s.size WHEN 'small' THEN a.low_image_url ELSE a.high_image_url END IS NOT NULL
  ON CONFLICT (printing_id,size) DO UPDATE SET source_url=excluded.source_url,storage_key=excluded.storage_key,sha256=excluded.sha256;
ANALYZE;
