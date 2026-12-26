-- Riftbound's synthetic Catalog and collectors, in its own database. The Catalog has the real one's size on 2026-12-24
-- (1,713 Printings of about 1,090 cards); half have a second Edition. No collector could own 2,000 or 10,000 different
-- Editions of it, so here those are Holdings: the same Edition in several Locations. Never run against a real database.
\set ON_ERROR_STOP on
SELECT setseed(0.42);
SET session_replication_role=replica; -- rows are written whole, as in catalog.sql
INSERT INTO catalog_generation(id,source_count,raw_gzip,raw_sha256) VALUES(md5('g')::uuid,1713,decode(repeat('00',64),'hex'),repeat('0',64));
CREATE TEMP TABLE sets AS SELECT * FROM (VALUES(0,'24344','Origins'),(1,'24519','Spiritforged'),(2,'24560','Unleashed'),(3,'24698','Vendetta'),
  (4,'24819','Radiance'),(5,'24439','Origins: Proving Grounds'),(6,'24343','Promos')) s(n,id,name);
CREATE TEMP TABLE names AS SELECT row_number() OVER () AS n, who||', '||title AS name FROM
  unnest(ARRAY['Kai''Sa','Jinx','Ahri','Teemo','Volibear','Yasuo','Lee Sin','Garen','Darius','Viktor','Annie','Lux','Irelia','Ezreal','Miss Fortune','Leona',
    'Sett','Fiora','Draven','Azir','Jax','Ornn','Rumble','Lucian','Sivir','Renata','Vex','Poppy','Master Yi','Diana']) who,
  unnest(ARRAY['Loose Cannon','Daughter of the Void','Nine-Tailed Fox','Swift Scout','Relentless Storm','Unforgiven','Blind Monk','Might of Demacia',
    'Hand of Noxus','Herald','Dark Child','Lady of Luminosity','Blade Dancer','Prodigal Explorer','Bounty Hunter','Radiant Dawn','The Boss','Grand Duelist',
    'Glorious Executioner','Emperor','Grandmaster','Mountain Smith','Mechanized Menace','Purifier','Battle Mistress','Chem-Baroness','Gloomist',
    'Keeper of the Hammer','Wuju Bladesman','Scorn of the Moon','Undaunted','Rebel','Vigilant','Ascendant','Exile','Wanderer','Champion']) title LIMIT 1090;
CREATE TEMP TABLE cards AS SELECT p,md5('p'||p)::uuid AS printing_id,md5('i'||n.n)::uuid AS identity_id,n.n AS name_no,s.id AS set_id,s.name AS set_name,
  lpad((1+p/7)::text,3,'0')||'/298' AS number, n.name||CASE WHEN p>1090 THEN ' (Alternate Art)' ELSE '' END AS name,
  (ARRAY['Unit','Spell','Gear','Champion Unit','Rune','Legend','Battlefield','Signature Spell'])[1+n.n%8] AS card_type,
  (ARRAY['Fury','Calm','Mind','Body','Chaos','Order'])[1+n.n%6] AS domain
  FROM generate_series(1,1713) p JOIN names n ON n.n=1+(p-1)%1090 JOIN sets s ON s.n=p%7;
INSERT INTO catalog_identity(id,identity_key,display_name) SELECT DISTINCT ON (n) md5('i'||n)::uuid,lower(name),name FROM names;
INSERT INTO catalog_printing(id,source,source_id,identity_id) SELECT printing_id,'tcgcsv',(600000+p)::text,identity_id FROM cards;
INSERT INTO catalog_printing_display(printing_id,display_name,set_id,set_name,collector_number) SELECT printing_id,name,set_id,set_name,number FROM cards;
INSERT INTO catalog_generation_printing(generation_id,printing_id,source_id,set_id,set_name,collector_number,display_name,search_name,source_fingerprint)
  SELECT md5('g')::uuid,printing_id,(600000+p)::text,set_id,set_name,number,name,lower(name),md5(p::text)||md5('f'||p) FROM cards;
INSERT INTO riftbound_card_facts(printing_id,card_types,domains,energy_cost,power_cost,domains_recorded,tags,is_unique,might,rarity,rules_source)
  SELECT printing_id,ARRAY[card_type],CASE card_type WHEN 'Legend' THEN ARRAY['Calm','Fury'] ELSE ARRAY[domain] END,CASE WHEN card_type IN ('Rune','Legend','Battlefield') THEN NULL ELSE name_no%9 END,
    CASE WHEN card_type IN ('Rune','Legend','Battlefield') THEN NULL ELSE name_no%4 END,true,ARRAY['Tag '||name_no%40],false,name_no%8,(ARRAY['Common','Uncommon','Rare','Epic'])[1+p%4],
    '[ACTION] '||repeat('Give a friendly unit +2 Might this turn.<br>',6) FROM cards WHERE p%100<>0; -- a few cards have no facts
INSERT INTO catalog_edition(id,printing_id,descriptor_key,descriptor) SELECT md5('e'||p||f)::uuid,printing_id,'{"finish": "'||f||'"}',jsonb_build_object('finish',f)
  FROM cards,unnest(ARRAY['normal','foil']) f WHERE f='normal' OR p%2=0;
INSERT INTO catalog_generation_edition(generation_id,edition_id,printing_id) SELECT md5('g')::uuid,id,printing_id FROM catalog_edition;
-- One product in eleven has no price, and one row in 25 has no amount.
INSERT INTO riftbound_price(source_id,finish,market_price,seen_at,source_updated_at)
  SELECT (600000+p)::text,e.descriptor->>'finish',CASE WHEN p%25<>0 THEN 0.05+p%300/20.0 END,now(),now()
  FROM cards JOIN catalog_edition e USING(printing_id) WHERE p%11<>0;
UPDATE riftbound_price_state SET source_updated_at=now(),enabled=true;
UPDATE catalog_state SET active_generation=md5('g')::uuid,revision=1,last_success=now();

SET session_replication_role=DEFAULT; -- the owner and Deck triggers make profiles and Deck Lists
INSERT INTO inventory_owner(user_id) SELECT 'load-'||n FROM generate_series(1,520) n;
INSERT INTO location(id,owner_id,name,kind) SELECT gen_random_uuid(),'load-'||n,name,'storage_leaf' FROM generate_series(1,520) n,
  unnest(ARRAY['Unsorted','Binder 1','Binder 2','Binder 3','Binder 4','Binder 5','Binder 6']) name ON CONFLICT DO NOTHING;
INSERT INTO location(id,owner_id,name,kind) SELECT gen_random_uuid(),'load-'||n,'Deck '||b,'deck' FROM generate_series(1,500) n,generate_series(1,4) b;
SET session_replication_role=replica;
CREATE TEMP TABLE pool AS SELECT id AS edition_id,row_number() OVER (ORDER BY random()) AS r,count(*) OVER () AS size FROM catalog_edition;
CREATE UNIQUE INDEX ON pool(r);
CREATE TEMP TABLE leaves AS SELECT owner_id,id,row_number() OVER (PARTITION BY owner_id ORDER BY name)-1 AS leaf FROM location WHERE kind='storage_leaf';
INSERT INTO holding(owner_id,location_id,edition_id,quantity,version)
  SELECT 'load-'||n,l.id,p.edition_id,1+(i%4),1 FROM generate_series(1,500) n
  CROSS JOIN LATERAL generate_series(0,CASE WHEN n%20=0 THEN 10000 WHEN n%4=1 THEN 2000 ELSE 300 END-1) i
  JOIN pool p ON p.r=1+((n*7919+i)%p.size) JOIN leaves l ON l.owner_id='load-'||n AND l.leaf=(i+i/p.size)%7;
INSERT INTO deck_list_line(owner_id,deck_id,edition_id,quantity)
  SELECT d.owner_id,d.id,p.edition_id,1+(i%3) FROM (SELECT owner_id,id,row_number() OVER (ORDER BY owner_id,name) AS n FROM location WHERE kind='deck') d
  CROSS JOIN generate_series(1,22) i JOIN pool p ON p.r=1+((d.n*104729+i*31)%p.size);
-- Half of each first Deck's cards are in it, with one copy of two of them too many.
INSERT INTO holding(owner_id,location_id,edition_id,quantity,version) SELECT owner_id,deck_id,edition_id,quantity+(n<3)::int,1 FROM
  (SELECT d.*,row_number() OVER (PARTITION BY d.deck_id ORDER BY d.edition_id) AS n FROM deck_list_line d JOIN location l ON l.id=d.deck_id AND l.name='Deck 1') d WHERE n<12;
-- The largest collectors own every Edition. More copies of one Normal card than anyone owns give everybody something to buy.
UPDATE deck_list_line d SET quantity=40 FROM (SELECT DISTINCT ON (deck_id) deck_id,edition_id FROM deck_list_line JOIN location l ON l.id=deck_id AND l.name='Deck 1'
  JOIN catalog_edition e ON e.id=edition_id AND e.descriptor->>'finish'='normal' ORDER BY deck_id,edition_id DESC) one WHERE d.deck_id=one.deck_id AND d.edition_id=one.edition_id;
RESET session_replication_role;
VACUUM ANALYZE;
