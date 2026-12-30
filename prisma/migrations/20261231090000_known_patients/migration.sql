-- A person is recognised however the name is typed (letter case, alphabet, spelling variants).
-- itm_name_key() is the SQL twin of personNameKey() in src/lib/name-key.ts. Letters are mapped one by
-- one, so the result does not depend on the database's character classification (lc_ctype).
CREATE FUNCTION itm_name_key(t text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT AS $fn$
  SELECT btrim(regexp_replace(regexp_replace(regexp_replace(
    translate(
      replace(replace(replace(regexp_replace(
        replace(
          regexp_replace(lower(
            translate(
              replace(replace(replace(replace(replace(replace(replace(
              replace(replace(replace(replace(replace(replace(replace(t,
                'ё', 'yo'), 'Ё', 'yo'), 'ц', 'ts'), 'Ц', 'ts'), 'ч', 'ch'), 'Ч', 'ch'), 'ш', 'sh'),
                'Ш', 'sh'), 'щ', 'sh'), 'Щ', 'sh'), 'ю', 'yu'), 'Ю', 'yu'), 'я', 'ya'), 'Я', 'ya'),
              'абвгғдежзийкқлмнопрстуўфхҳыэАБВГҒДЕЖЗИЙКҚЛМНОПРСТУЎФХҲЫЭъьЪЬ''`ʻʼ‘’',
              'abvggdejziykqlmnoprstuofxhieabvggdejziykqlmnoprstuofxhie'
            )), '[^a-z0-9]+', ' ', 'g'),
          'ch', 'C'),
        'dj|zh', 'j', 'g'), 'kh', 'h'), 'gh', 'g'), 'ph', 'f'),
      'xcqwuC', 'hkkvoc'),
    'yo|ye', 'e', 'g'), 'iy|yi', 'i', 'g'), '(.)\1+', '\1', 'g'))
$fn$;
GRANT EXECUTE ON FUNCTION itm_name_key(text) TO itopmed_app, itopmed_platform, itopmed_portal;

-- Kept in the row and always up to date by itself, like "searchKey"; covered by the table's existing
-- policies and grants (the portal's column grants do not include it).
ALTER TABLE "Patient" ADD COLUMN "nameKey" text
  GENERATED ALWAYS AS (itm_name_key("lastName" || ' ' || "firstName" || ' ' || coalesce("middleName", ''))) STORED;
