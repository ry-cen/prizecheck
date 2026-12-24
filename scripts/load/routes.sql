-- What `load_test.py routes` needs beyond seed.sql: empty collectors, friends, copies for trade, wants, near-you settings,
-- cards in Decks and open reports. Loans, Trades, publications, invites and imports are made through the API instead
-- (flows.py SEED), because they write projections and threads. Never run against a real database.
\set ON_ERROR_STOP on
INSERT INTO "user"(id,name,email,"emailVerified") SELECT 'load-'||n,'Load '||n,'load-'||n||'@example.test',true FROM generate_series(501,520) n;
INSERT INTO session(id,"expiresAt",token,"updatedAt","userId") SELECT 'load-'||n,now()+interval '30 days','load-token-'||n,now(),'load-'||n FROM generate_series(501,520) n;
CREATE TEMP TABLE active AS SELECT n,'load-'||n AS me,'load-'||(1+n%100) AS friend,'load-'||(1+(n+49)%100) AS stranger FROM generate_series(1,100) n;
INSERT INTO friendship(user_low,user_high,state,requested_by)
  SELECT least(a COLLATE "C",b COLLATE "C"),greatest(a COLLATE "C",b COLLATE "C"),'accepted',a
  FROM (SELECT 'load-'||n AS a,'load-'||(1+(n+k-1)%100) AS b FROM generate_series(1,100) n,generate_series(1,3) k) pair;
UPDATE location SET for_trade=true WHERE name='Binder 1' AND owner_id LIKE 'load-%';
UPDATE collector_profile SET open_to_cash_offers=true WHERE user_id LIKE 'load-%';
INSERT INTO discovery_setting(user_id,enabled,zip,lat,lon) SELECT me,true,z.zip,z.lat,z.lon FROM active
  JOIN (SELECT *,row_number() OVER (ORDER BY abs(lat-37.77)+abs(lon+122.42),zip) AS r FROM zip_centroid) z ON z.r=1+active.n%40;
INSERT INTO trade_want(owner_id,edition_id,quantity)
  SELECT DISTINCT ON (me,edition_id) me,edition_id,2 FROM active CROSS JOIN LATERAL (
    (SELECT h.edition_id FROM holding h JOIN location l ON l.id=h.location_id WHERE h.owner_id=friend AND l.name='Binder 1' ORDER BY h.edition_id LIMIT 20) UNION
    (SELECT h.edition_id FROM holding h JOIN location l ON l.id=h.location_id WHERE h.owner_id=stranger AND l.name='Binder 1' ORDER BY h.edition_id LIMIT 10)) w;
INSERT INTO trade_accept(owner_id,edition_id,rule) SELECT owner_id,edition_id,'printing' FROM
  (SELECT *,row_number() OVER (PARTITION BY owner_id ORDER BY edition_id) AS r FROM trade_want) w WHERE r<=5;
INSERT INTO missing_card_report(reporter_id,kind,set_name,collector_number,english_name,status)
  SELECT me,'printing','Load Set 9999',k::text,'Load Card '||k,(ARRAY['pending','needs_info'])[k] FROM active,generate_series(1,2) k;
INSERT INTO catalog_metadata_report(reporter_id,target,issue,printing_id,status) SELECT me,'live','incorrect',md5('p'||(n*10+k))::uuid,(ARRAY['pending','needs_info'])[k]
  FROM active,generate_series(1,2) k;
INSERT INTO scanner_index(sha256,model_id,catalog_revision,inputs_digest,count,inputs_count,bytes)
  VALUES(repeat('0',64),'dinov2s-int8-c179f8f7-p1',5,repeat('0',64),21500,21500,decode(repeat('00',4096),'hex'));
UPDATE owner_binding SET user_id='load-500'; -- the owner sees more, so it is nobody the routes use
SET session_replication_role=replica; -- the Deck List triggers would add a line for each copy
-- The newest synthetic sets become real Standard ones, and each first Deck 60 legal cards from them, so it can be published.
CREATE TEMP TABLE standard AS SELECT 'ls'||(183+n) AS was,id FROM unnest(ARRAY['sv05','sv06','sv06.5','sv07','sv08','sv08.5','sv09','sv10','sv10.5b','sv10.5w','me01','me02',
  'me02.5','me03','me04']) WITH ORDINALITY s(id,n);
UPDATE catalog_generation_set SET set_id=id FROM standard WHERE set_id=was;
UPDATE catalog_generation_set_count SET set_id=id FROM standard WHERE set_id=was;
UPDATE catalog_generation_printing SET set_id=id FROM standard WHERE set_id=was;
UPDATE catalog_printing_display SET set_id=id FROM standard WHERE set_id=was;
CREATE TEMP TABLE legal AS SELECT edition_id,row_number() OVER (ORDER BY md5(name))-1 AS r FROM (SELECT DISTINCT ON (p.search_name) p.search_name AS name,e.edition_id
  FROM catalog_derived_attribute a JOIN catalog_generation_printing p USING(printing_id) JOIN catalog_generation_edition e USING(generation_id,printing_id)
  WHERE a.regulation_mark IN ('H','I') AND p.set_id IN (SELECT id FROM standard) AND a.card_kind<>'energy' AND p.generation_id=(SELECT active_generation FROM catalog_state) ORDER BY p.search_name,e.edition_id) one;
INSERT INTO catalog_rule_activation(id,kind,version,code_digest,reviewer_id,evidence_url,reason,clock_revision)
  VALUES(md5('live')::uuid,'live_derivation',1,repeat('0',64),'load-1','https://example.test/','Load test',1);
UPDATE catalog_printing_metadata m SET live_state='eligible',live_reason=NULL,live_basis='rule',live_activation_id=md5('live')::uuid,live_auto_closed=true,
  live_identity=jsonb_build_object('category',m.category,'name',d.display_name,'set_code','LSX','number',d.collector_number) FROM catalog_printing_display d WHERE d.printing_id=m.printing_id;
DELETE FROM deck_list_line WHERE deck_id IN (SELECT l.id FROM location l JOIN active ON me=l.owner_id WHERE l.name='Deck 1');
INSERT INTO deck_list_line(owner_id,deck_id,edition_id,quantity) SELECT me,l.id,c.edition_id,4 FROM active JOIN location l ON l.owner_id=me AND l.name='Deck 1'
  CROSS JOIN generate_series(1,15) i JOIN legal c ON c.r=(n*17+i)%(SELECT count(*) FROM legal);
-- What the Published Deck pages read about their cards. Queueing the whole Catalog would take the API over twenty minutes to write.
INSERT INTO catalog_public_outbox(target_kind,target_id,revision) SELECT 'edition',edition_id,greatest(public_revision,1) FROM catalog_edition_metadata WHERE edition_id IN (SELECT edition_id FROM legal)
  UNION SELECT 'printing',printing_id,greatest(public_revision,1) FROM catalog_printing_metadata WHERE printing_id IN (SELECT printing_id FROM legal JOIN catalog_edition e ON e.id=edition_id);
INSERT INTO holding(owner_id,location_id,edition_id,quantity,version) SELECT owner_id,deck_id,edition_id,quantity+(n<3)::int,1 FROM -- most of the first Deck, two cards over
  (SELECT d.*,row_number() OVER (PARTITION BY d.deck_id ORDER BY d.edition_id) AS n FROM deck_list_line d JOIN location l ON l.id=d.deck_id AND l.name='Deck 1') d WHERE n<12;
INSERT INTO catalog_edition_replacement(edition_id,replacement_edition_id,reviewer_id,evidence_url,reason)
  SELECT DISTINCT ON (edition_id) edition_id,md5('e'||n||'-1')::uuid,'load-1','https://example.test/','Load test' FROM active CROSS JOIN LATERAL
    (SELECT h.edition_id FROM holding h JOIN location l ON l.id=h.location_id WHERE h.owner_id=me AND l.name='Binder 3' ORDER BY md5(h.edition_id||me) LIMIT 1) h
  WHERE edition_id<>md5('e'||n||'-1')::uuid;
RESET session_replication_role;
ALTER SYSTEM SET autovacuum=off; -- its CPU would land in some route's cost; both sides read the same tables either way
SELECT pg_reload_conf();
VACUUM ANALYZE;
