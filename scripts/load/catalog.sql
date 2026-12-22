-- A synthetic English catalog the size of production's: 200 sets, 21,500 Printings, 34,400 Editions, two generations and
-- prices. It copies row counts and column widths, not card data, so query plans and costs come out alike.
\set ON_ERROR_STOP on
SET session_replication_role=replica; -- rows are written whole; the derivation triggers would redo them one by one
INSERT INTO catalog_run(id,phase,outcome,enumerated_count,fetched_count,validated_count,finished_at) VALUES(md5('run')::uuid,'complete','succeeded',21500,21500,21500,now());
INSERT INTO catalog_generation(id,imported_at,source_count,raw_gzip,raw_sha256)
  SELECT md5('g'||g)::uuid,now()-make_interval(days=>2-g),21500,decode(repeat('00',64),'hex'),repeat('0',64) FROM generate_series(1,2) g;
INSERT INTO catalog_generation_set(generation_id,set_id,release_date,series_id,series_name)
  SELECT md5('g'||g)::uuid,'ls'||s,date '1999-01-09'+s*50,'series'||s/12,'Series '||s/12 FROM generate_series(1,2) g,generate_series(0,199) s;
INSERT INTO catalog_generation_set_count(generation_id,set_id,official,total) SELECT md5('g'||g)::uuid,'ls'||s,100,108 FROM generate_series(1,2) g,generate_series(0,199) s;
CREATE TEMP TABLE names AS SELECT row_number() OVER () AS n, trim(b||s) AS name, k AS kind FROM (VALUES
  ('Pikachu','pokemon'),('Charizard','pokemon'),('Charmander','pokemon'),('Mewtwo','pokemon'),('Mew','pokemon'),('Eevee','pokemon'),('Gardevoir','pokemon'),
  ('Snorlax','pokemon'),('Lucario','pokemon'),('Gengar','pokemon'),('Umbreon','pokemon'),('Sylveon','pokemon'),('Dragonite','pokemon'),('Rayquaza','pokemon'),
  ('Greninja','pokemon'),('Ralts','pokemon'),('Boss''s Orders','trainer'),('Ultra Ball','trainer'),('Nest Ball','trainer'),('Rare Candy','trainer'),
  ('Professor','trainer'),('Switch','trainer'),('Trainer Card','trainer'),('Fire Energy','energy'),('Water Energy','energy')) v(b,k),
  (SELECT CASE WHEN i=0 THEN '' WHEN i%4=0 THEN ' ex' WHEN i%4=1 THEN ' V' ELSE '' END||CASE WHEN i>3 THEN ' '||substr(md5(i::text),1,5) ELSE '' END AS s FROM generate_series(0,179) i) x;
CREATE TEMP TABLE cards AS SELECT p, md5('p'||p)::uuid AS printing_id, 'ls'||((p-1)/108) AS set_id, 'Load Set '||((p-1)/108) AS set_name, ((p-1)%108+1)::text AS number,
  n.name, n.kind, md5('i'||n.n)::uuid AS identity_id, n.n AS name_no, regexp_replace(lower(n.name),'[^a-z0-9]','','g') AS key
  FROM generate_series(1,21500) p JOIN names n ON n.n=1+(p*7919)%4500;
INSERT INTO catalog_identity(id,language,identity_key,display_name) SELECT DISTINCT ON (identity_id) identity_id,'en',name||' '||name_no,name FROM cards;
INSERT INTO catalog_printing(id,source,source_id,language,identity_id,public_ref) SELECT printing_id,'tcgdex',set_id||'-'||number,'en',identity_id,md5('rp'||p)||left(md5('sp'||p),16) FROM cards;
INSERT INTO catalog_printing_display(printing_id,display_name,set_id,set_name,collector_number,image_url)
  SELECT printing_id,name,set_id,set_name,number,'https://assets.tcgdex.net/en/ls/'||set_id||'/'||number FROM cards;
INSERT INTO catalog_generation_printing(generation_id,printing_id,source_id,set_id,set_name,collector_number,display_name,search_name,image_url,source_fingerprint,basic_energy,tombstoned)
  SELECT md5('g'||g)::uuid,printing_id,set_id||'-'||number,set_id,set_name,number,name,lower(name),'https://assets.tcgdex.net/en/ls/'||set_id||'/'||number,
    md5(p::text)||md5('f'||p),'not_basic',false FROM cards,generate_series(1,2) g;
INSERT INTO catalog_printing_metadata(printing_id,source_record,category,elemental_types)
  SELECT printing_id,jsonb_build_object('id',set_id||'-'||number,'name',name,'set',jsonb_build_object('id',set_id,'name',set_name),'attacks',repeat('synthetic attack text ',40)),initcap(kind),ARRAY['Fire'] FROM cards;
INSERT INTO catalog_derived_attribute(printing_id,rules_version,regulation_mark,card_kind,basic_energy,types,rule_box,ace_spec,radiant,prism_star,basic_pokemon,trainer_type)
  SELECT printing_id,3,CASE WHEN p>17000 THEN (ARRAY['G','H','I'])[1+p%3] END,kind,kind='energy',CASE WHEN kind='pokemon' THEN ARRAY['Fire'] ELSE '{}' END,false,false,false,false,kind='pokemon',CASE WHEN kind='trainer' THEN 'item' END FROM cards;
INSERT INTO catalog_derived_reprint_group(printing_id,group_id,text_key,rules_version) SELECT printing_id,md5('r'||key)::uuid,md5(key)||md5(key),2 FROM cards WHERE kind<>'energy';
INSERT INTO catalog_reprint_group_membership(printing_id,group_id) SELECT printing_id,group_id FROM catalog_derived_reprint_group;
CREATE TEMP TABLE prints AS SELECT p,v,p*10+v AS product,md5('e'||p||'-'||v)::uuid AS edition_id,printing_id,name,number,(ARRAY['normal','reverse'])[v] AS finish,(ARRAY['Normal','Reverse Holofoil'])[v] AS sub_type
  FROM cards,generate_series(1,2) v WHERE v=1 OR p%5<3;
INSERT INTO catalog_edition(id,printing_id,descriptor_key,descriptor,public_ref) SELECT edition_id,printing_id,'{"size": "standard", "type": "'||finish||'"}',jsonb_build_object('size','standard','type',finish),md5('re'||p||v)||left(md5('se'||p||v),16) FROM prints;
INSERT INTO catalog_generation_edition(generation_id,edition_id,printing_id,active) SELECT md5('g'||g)::uuid,edition_id,printing_id,true FROM prints,generate_series(1,2) g;
INSERT INTO catalog_edition_metadata(edition_id,printing_id,mapping_revision,mapping_state,mapping_basis,matching_activation_id,accepted_fingerprint,accepted_projection,auto_closed,product_id,quote_variant,source_variant,mapping_evidence)
  SELECT edition_id,printing_id,2,'verified','matching_rule',md5('rule')::uuid,md5('f'||product)||md5('g'||product),md5('h'||product)||md5('i'||product),true,product,finish,jsonb_build_object('size','standard','type',finish),jsonb_build_object('variant_evidence',repeat('synthetic evidence ',30)) FROM prints;
INSERT INTO tcgplayer_product(product_id,group_id,name,number,number_key,image_count,seen_at,source_updated_at) SELECT product,1+p/108,name,number,number,1,now(),now() FROM prints;
INSERT INTO tcgplayer_price(product_id,sub_type_name,market_price,low_price,mid_price,high_price,seen_at,source_updated_at) SELECT product,s,0.36+p%50,0.09,0.4,19,now(),now() FROM prints,unnest(ARRAY[sub_type,'Holofoil']) s;
INSERT INTO edition_price_binding(edition_id,product_id,mapping_revision,sub_type_name) SELECT edition_id,product,2,sub_type FROM prints WHERE p%10<9;
INSERT INTO price_import(started_at,finished_at,outcome,source_updated_at) VALUES(now()-interval '4 minutes',now(),'imported',now());
INSERT INTO catalog_state(singleton,active_generation,revision,last_success) VALUES(true,md5('g2')::uuid,5,now())
  ON CONFLICT(singleton) DO UPDATE SET active_generation=excluded.active_generation,revision=5,last_success=now();
RESET session_replication_role;
ANALYZE;
