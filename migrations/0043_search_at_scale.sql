-- Spec rsc-brain-search-at-scale: numbers are found as they are written, Catalan is read like Spanish and English, and
-- what a page says in its title can count more than what it says in its text. As in 0025, every call names its schema,
-- so a pg_dump copy fills the generated columns again when it is restored; and every function is IMMUTABLE.

-- A text with its signs as spaces, so «18/2026», «v0.9.0» or «example.com» are read as their parts, one after the other.
-- «l·l» is one letter in Catalan.
CREATE FUNCTION public.brain_split(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.replace($1, 'ŀ', 'l·'),
                 '([lL])·(?=[lL])', '\1', 'g'), '[!-/:-@[-`{-~·’‘“”«»…–—¿¡ºª]', ' ', 'g') $$;

-- The Catalan forms, each marked with «~»: a Catalan stem is often a word of another language («sanció» gives «san»).
-- The stemmer needs the accents, so it reads the text with them and they are taken off its answer. Before it, what it
-- misses: words that only join others go; plurals («jardins», «preus») as their singular; «sancio», written without its
-- accent, as «sanció». Numbers have no forms.
CREATE FUNCTION public.brain_catalan(text) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT pg_catalog.replace(' ' || pg_catalog.translate(pg_catalog.to_tsvector('pg_catalog.catalan',
      pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.translate(
        pg_catalog.lower(pg_catalog.regexp_replace(public.brain_split(pg_catalog.normalize($1)), '[0-9]+', ' ', 'g')),
        'ÀÁÈÉÍÏÒÓÚÜÇ', 'àáèéíïòóúüç'),
        '(^|\s)(?:a|al|allò|als|amb|aquest|aquesta|aquestes|aquests|això|cada|com|d|de|del|dels|des|el|ell|ella|elles|ells|els|en|encara|ens|entre|era|es|ha|han|hi|ho|i|l|la|les|li|me|mi|molt|més|n|no|o|on|pel|pels|per|perquè|però|qual|quals|quan|quant|quanta|quantes|quants|que|qui|quin|quina|quines|quins|què|s|se|sense|ser|seu|seus|seva|seves|si|sobre|som|són|també|te|un|una|unes|uns|va|és)(?=\s|$)', '\1', 'g'),
        '([aeiou])ns(?=\s|$)|([aeio]u)s(?=\s|$)', '\1\2', 'g'),
        'io(?=\s|$)', 'ió', 'g'))::text,
      'àáèéíïòóúüç', 'aaeeiioouuc'), ' ''', ' ''~')::pg_catalog.tsvector $$;

-- The numbers with signs inside, each also as one piece marked with «#», whatever the signs: «18/2026» and «18-2026»,
-- «v0.9.0» and «0.9.0».
CREATE FUNCTION public.brain_numbers(text) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT coalesce(pg_catalog.string_agg('''#' || pg_catalog.regexp_replace(
                 pg_catalog.translate(m[1], '/.:,_', '-----'), '^v(?=[0-9])', '') || ''':1', ' '), '')::pg_catalog.tsvector
          FROM pg_catalog.regexp_matches(pg_catalog.lower(public.brain_unaccent($1)),
                 '([a-z0-9]+(?:[-/.:,_][a-z0-9]+)+)', 'g') m
         WHERE m[1] ~ '[0-9]' AND pg_catalog.length(m[1]) <= 40 $$;

CREATE OR REPLACE FUNCTION public.brain_tsv(text) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT pg_catalog.to_tsvector('pg_catalog.simple', x.t) || pg_catalog.to_tsvector('pg_catalog.spanish', x.t)
            || pg_catalog.to_tsvector('pg_catalog.english', x.t) || public.brain_catalan($1) || public.brain_numbers($1)
          FROM (SELECT public.brain_split(public.brain_unaccent($1)) AS t) x $$;

-- Where a word is: A in the title, B in the address (or topic) and the tags, C in the summary, D in the text.
CREATE OR REPLACE FUNCTION public.brain_entry_tsv(topic text, title text, content text, tags text[]) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT pg_catalog.setweight(public.brain_tsv(title), 'A')
            || pg_catalog.setweight(public.brain_tsv(coalesce(pg_catalog.replace(topic, '/', ' '), '') || ' '
                 || coalesce(pg_catalog.array_to_string(tags, ' '), '')), 'B')
            || public.brain_tsv(content) $$;

CREATE OR REPLACE FUNCTION public.brain_page_tsv(address text, title text, summary text, body text, tags text[]) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT pg_catalog.setweight(public.brain_tsv(title), 'A')
            || pg_catalog.setweight(public.brain_tsv(pg_catalog.replace(address, '/', ' ') || ' '
                 || coalesce(pg_catalog.array_to_string(tags, ' '), '')), 'B')
            || pg_catalog.setweight(public.brain_tsv(summary), 'C')
            || public.brain_tsv(body) $$;

-- One word of a search in every form it is stored in: a number with signs inside only as one piece (its parts are words
-- of their own), and a Catalan stem only when it has three letters or more. Without `catalan`, the other forms.
CREATE FUNCTION public.brain_word(word text, catalan boolean DEFAULT true) RETURNS tsquery
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT pg_catalog.string_agg(pg_catalog.quote_literal(l), '|')::pg_catalog.tsquery
          FROM (SELECT pg_catalog.tsvector_to_array(public.brain_tsv(word)) AS ls) x, pg_catalog.unnest(ls) l
         WHERE CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.unnest(ls) n WHERE pg_catalog.left(n, 1) = '#')
                    THEN pg_catalog.left(l, 1) = '#'
                    ELSE pg_catalog.left(l, 1) <> '~' OR (catalan AND pg_catalog.length(l) > 3) END $$;

-- A phrase: its words in a row, read plain, in Spanish or in English.
CREATE FUNCTION public.brain_phrase(phrase text) RETURNS tsquery
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT pg_catalog.phraseto_tsquery('pg_catalog.simple', x.t) || pg_catalog.phraseto_tsquery('pg_catalog.spanish', x.t)
            || pg_catalog.phraseto_tsquery('pg_catalog.english', x.t)
          FROM (SELECT public.brain_split(public.brain_unaccent(phrase)) AS t) x $$;

-- A search: any of the words, every phrase, none of the excluded words (these not by their Catalan stem, which joins
-- words that are not the same). With nothing but excluded words, everything without them.
CREATE OR REPLACE FUNCTION public.brain_query(any_words text[], phrases text[], excluded text[]) RETURNS tsquery
  LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
AS $$
DECLARE
  part tsquery;
  result tsquery := NULL;
  w text;
BEGIN
  FOREACH w IN ARRAY any_words LOOP
    part := public.brain_word(w);
    IF part IS NOT NULL THEN
      result := CASE WHEN result IS NULL THEN part ELSE result || part END;
    END IF;
  END LOOP;
  FOREACH w IN ARRAY phrases LOOP
    part := public.brain_phrase(w);
    IF pg_catalog.numnode(part) > 0 THEN
      result := CASE WHEN result IS NULL THEN part ELSE result && part END;
    END IF;
  END LOOP;
  FOREACH w IN ARRAY excluded LOOP
    part := public.brain_word(w, false);
    IF part IS NOT NULL THEN
      result := CASE WHEN result IS NULL THEN !! part ELSE result && !! part END;
    END IF;
  END LOOP;
  RETURN result;
END
$$;

-- How well a row answers a search (src/domain/rarity.ts): for each word its weight times what ts_rank gives it, which
-- depends on where it is (`places`: D, C, B, A) and grows little when it is repeated; for each pair of neighbours that are
-- neighbours in the row too, its weight, as said once in the title or in the text; and of two titles with the same
-- words, the one that says nothing else first. One function, so the words of a row are read from where they are stored
-- once, and so several processes can share the rows (a subquery that kept them would not let them).
CREATE FUNCTION public.brain_score(row_words tsvector, words tsquery[], weights real[], pairs tsquery[],
                                   pair_weights real[], places real[]) RETURNS real
  LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE STRICT COST 500
AS $$
DECLARE
  v tsvector := row_words || ''::tsvector;
  title tsvector := pg_catalog.ts_filter(v, '{a}');
  q tsquery;
  i integer := 0;
  s real := 0;
BEGIN
  FOREACH q IN ARRAY words LOOP
    i := i + 1;
    s := s + weights[i] * pg_catalog.ts_rank(places, v, q);
  END LOOP;
  i := 0;
  FOREACH q IN ARRAY pairs LOOP
    i := i + 1;
    IF v @@ q THEN
      -- 0.6 is what ts_rank gives a word said once.
      s := s + pair_weights[i] * 0.6 * CASE WHEN title @@ q THEN places[4] ELSE places[1] END;
    END IF;
  END LOOP;
  RETURN s * (1 + 5.0 / (10 + pg_catalog.length(title)));
END
$$;

-- The columns are filled again with the functions as they are now, and their indexes with them.
ALTER TABLE public.entries ALTER COLUMN search SET EXPRESSION AS (public.brain_entry_tsv(topic, title, content, tags));
ALTER TABLE public.pages ALTER COLUMN search SET EXPRESSION AS (public.brain_page_tsv(address, title, summary, body, tags));
