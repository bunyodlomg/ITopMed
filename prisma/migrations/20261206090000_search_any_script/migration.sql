-- Search in either alphabet: "Алишер" finds "Alisher" and the other way round.
-- itm_search_key() is the SQL twin of searchText() in src/lib/search-text.ts:
-- Cyrillic (Uzbek and Russian) written in Latin letters, apostrophes dropped,
-- spelling variants folded (x/h, c/k/q, ph/f), punctuation turned into spaces.
-- Upper-case Cyrillic is mapped explicitly so the result does not depend on the
-- database's character classification (lc_ctype).
CREATE OR REPLACE FUNCTION itm_search_key(t text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT AS $fn$
  SELECT btrim(regexp_replace(regexp_replace(
    translate(replace(lower(
      translate(
        replace(replace(replace(replace(replace(replace(replace(
        replace(replace(replace(replace(replace(replace(replace(t,
          'ё', 'yo'), 'Ё', 'Yo'), 'ц', 'ts'), 'Ц', 'Ts'), 'ч', 'ch'), 'Ч', 'Ch'), 'ш', 'sh'),
          'Ш', 'Sh'), 'щ', 'sh'), 'Щ', 'Sh'), 'ю', 'yu'), 'Ю', 'Yu'), 'я', 'ya'), 'Я', 'Ya'),
        'абвгғдежзийкқлмнопрстуўфхҳыэАБВГҒДЕЖЗИЙКҚЛМНОПРСТУЎФХҲЫЭъьЪЬ''`ʻʼ‘’',
        'abvggdejziykqlmnoprstuofxhieabvggdejziykqlmnoprstuofxhie'
      )), 'ph', 'f'), 'xcq', 'hkk'),
    '[^a-z0-9.,%/ ]+', ' ', 'g'), '\s+', ' ', 'g'))
$fn$;

GRANT EXECUTE ON FUNCTION itm_search_key(text) TO itopmed_app, itopmed_platform, itopmed_portal;

-- Patient names are searched by this key (trigram index for LIKE and similarity()).
CREATE INDEX "Patient_name_key_trgm" ON "Patient"
  USING gin ((itm_search_key("lastName" || ' ' || "firstName" || ' ' || coalesce("middleName", ''))) gin_trgm_ops);
