-- Spec rsc-brain-search-at-scale: numbers are found as they are written, Catalan is read like Spanish and English, and
-- what a page says in its title can count more than what it says in its text. As in 0025, every call names its schema,
-- so a pg_dump copy fills the generated columns again when it is restored; and every function is IMMUTABLE.

-- A text as the words of a search are read (src/domain/search-words.ts): «m²» as «m2», «30º» and «30.º» as «30o».
CREATE FUNCTION public.brain_same(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT pg_catalog.normalize(pg_catalog.regexp_replace($1, '([0-9])\.(?=[ºª])', '\1', 'g'), 'NFKC') $$;

-- A text with its signs as spaces, so «18/2026», «v0.9.0» or «example.com» are read as their parts, one after the other.
-- They are written here and not left to the parser, which in some locales takes them for letters. The minus of a number
-- stays: «-20» is not «20». «l·l» is one letter in Catalan.
CREATE FUNCTION public.brain_split(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT pg_catalog.replace(pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.regexp_replace($1,
                 '([lL])·(?=[lL])', '\1', 'g'), '(^|[\s(])-(?=[0-9])', E'\\1\uE001', 'g'),
                 '[!-/:-@[-`{-¿×÷\u2000-\u2BFF\u3000-\u3004\u3008-\u3020\uFE10-\uFE6F\U0001F000-\U0001FAFF]', ' ', 'g'), E'\uE001', '-') $$;

-- The Catalan forms, each marked with «~»: a Catalan stem is often a word of another language («sanció» gives «san»).
-- The stemmer needs the accents, so it reads the text with them and they are taken off its answer. Before it, what it
-- misses: words that only join others go; plurals («jardins», «preus») as their singular; «sancio», written without its
-- accent, as «sanció». What has a figure has no forms («covid19» is not «covid»). Nor has what is longer than any word: with its mark it would be too long to
-- be kept, and nothing could be saved with it.
CREATE FUNCTION public.brain_catalan(text) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT pg_catalog.replace(' ' || pg_catalog.translate(pg_catalog.to_tsvector('pg_catalog.catalan',
      pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.translate(
        pg_catalog.lower(pg_catalog.regexp_replace(CASE WHEN $1 ~ '\S{250}' THEN pg_catalog.regexp_replace($1, '\S{250,}', ' ', 'g')
                                                        ELSE $1 END, '\S*[0-9]\S*', ' ', 'g')),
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

-- The numbers written as an order («30o», «30a», «1r», «3rd») or with a minus («-20»), each also as the number alone, marked
-- with «%», in the same place: a word of a search finds them by it, and a phrase or what is excluded reads them as they
-- are written.
CREATE FUNCTION public.brain_loose(tsvector) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT coalesce(pg_catalog.string_agg('''%' || coalesce(m[1], m[2]) || ''':' || m[3], ' '), '')::pg_catalog.tsvector
          FROM pg_catalog.regexp_matches($1::text,
                 '''(?:-([0-9]{1,20})[a-z]{0,2}|([0-9]{1,20})(?:er|st|nd|rd|th|ro|do|to|mo|vo|no|ra|da|ta|ma|va|na|r|n|t|e|a|o))'':([0-9,]+)', 'g') m $$;

-- Two readings of the same text, one over the other (what `||` does not do: it puts the second after the first).
CREATE FUNCTION public.brain_over(tsvector, tsvector) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT CASE WHEN pg_catalog.length($2) = 0 THEN $1 ELSE ($1::text || ' ' || $2::text)::pg_catalog.tsvector END $$;

-- A text read plain. After each reading goes a word nobody writes, taken off at the end: without it, the last word of a
-- reading would come right before the first of the next one, and «Mar Sol» would have the phrase «sol mar».
CREATE FUNCTION public.brain_plain(text) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT pg_catalog.to_tsvector('pg_catalog.simple', public.brain_split(public.brain_unaccent($1)) || ' q0gap0q') $$;

-- A text read plain, in Spanish, in English and in Catalan, one reading after another, and its numbers.
CREATE FUNCTION public.brain_read(text) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT CASE WHEN x.t ~* '[0-9][a-z]{1,2}\M|-[0-9]' THEN public.brain_over(x.v, public.brain_loose(x.v)) ELSE x.v END
            || pg_catalog.to_tsvector('pg_catalog.spanish', x.t) || pg_catalog.to_tsvector('pg_catalog.english', x.t)
            || public.brain_catalan(x.c) || public.brain_numbers(x.s)
          FROM (SELECT y.*, pg_catalog.to_tsvector('pg_catalog.simple', y.t) AS v
                  FROM (SELECT z.s, public.brain_split(z.s) AS c, public.brain_split(public.brain_unaccent(z.s)) || ' q0gap0q' AS t
                          FROM (SELECT public.brain_same($1) AS s OFFSET 0) z OFFSET 0) y OFFSET 0) x $$;

CREATE OR REPLACE FUNCTION public.brain_tsv(text) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT pg_catalog.ts_delete(public.brain_read($1), 'q0gap0q') $$;

-- The same words again, marked with «^» and with no place, for the title, the address (or topic) and the tags: so the
-- index alone says which rows have a word there, which are few and the ones that may go first.
CREATE FUNCTION public.brain_top(tsvector) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT pg_catalog.array_to_tsvector(ARRAY(
                 SELECT '^' || l FROM pg_catalog.unnest(pg_catalog.tsvector_to_array($1)) l WHERE pg_catalog.octet_length(l) <= 2000)) $$;

-- Where a word is: A in the title, B in the address (or topic) and the tags, C in the summary, D in the text. What a tsvector
-- holds has a limit, and a long text of rare signs may go over it once it is read in every way. No text may keep what is
-- saved from being saved, nor a database from being updated: the text is then read in fewer ways, or not to its end.
-- Only the first 200 characters of a title count as one, up to a whole word: a longer one says as much as a text, and
-- all of it counting as title would put its page before those that are about what is asked. It is read whole too, as text.
CREATE FUNCTION public.brain_rows_tsv(title text, names text, summary text, body text) RETURNS tsvector
  LANGUAGE plpgsql IMMUTABLE
AS $$
DECLARE
  long boolean := pg_catalog.length(title) > 200;
  top tsvector := pg_catalog.setweight(public.brain_read(CASE WHEN long
                      THEN coalesce(pg_catalog.substring(title, '^.{1,200}(?=\s)'), pg_catalog.left(title, 200)) ELSE title END), 'A')
                  || pg_catalog.setweight(public.brain_read(names), 'B');
  marks tsvector := public.brain_top(top);
BEGIN
  top := top || pg_catalog.setweight(public.brain_read(summary), 'C');
  IF long THEN
    top := top || public.brain_read(title);
  END IF;
  FOR way IN 1..4 LOOP
    BEGIN
      RETURN pg_catalog.ts_delete(top || CASE way
          WHEN 1 THEN public.brain_read(body)
          WHEN 2 THEN public.brain_plain(body) || public.brain_read(pg_catalog.left(body, 10000))
          WHEN 3 THEN public.brain_plain(body)
          ELSE public.brain_plain(pg_catalog.left(body, 10000)) END, 'q0gap0q') || marks;
    EXCEPTION WHEN program_limit_exceeded THEN
      NULL;
    END;
  END LOOP;
  RETURN pg_catalog.ts_delete(top, 'q0gap0q') || marks;
END
$$;

CREATE OR REPLACE FUNCTION public.brain_entry_tsv(topic text, title text, content text, tags text[]) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL UNSAFE
  AS $$ SELECT public.brain_rows_tsv(title, coalesce(pg_catalog.replace(topic, '/', ' '), '') || ' '
                 || coalesce(pg_catalog.array_to_string(tags, ' '), ''), '', content) $$;

CREATE OR REPLACE FUNCTION public.brain_page_tsv(address text, title text, summary text, body text, tags text[]) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL UNSAFE
  AS $$ SELECT public.brain_rows_tsv(title, pg_catalog.replace(address, '/', ' ') || ' '
                 || coalesce(pg_catalog.array_to_string(tags, ' '), ''), summary, body) $$;

-- One word of a search in every form it is stored in: a number with signs inside only as one piece (its parts are words
-- of their own); a Catalan stem only when it has three letters or more; and a number also as an order or with a minus.
-- Without `loose`, as it is written, plain, in Spanish and in English.
CREATE FUNCTION public.brain_forms(word text, loose boolean) RETURNS SETOF text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ WITH ls AS (SELECT l FROM pg_catalog.unnest(pg_catalog.tsvector_to_array(public.brain_tsv(word))) l)
        SELECT l FROM ls
         WHERE CASE WHEN EXISTS (SELECT 1 FROM ls n WHERE pg_catalog.left(n.l, 1) = '#') THEN pg_catalog.left(l, 1) = '#'
                    WHEN pg_catalog.left(l, 1) = '~' THEN loose AND pg_catalog.length(l) > 3
                    ELSE loose OR pg_catalog.left(l, 1) <> '%' END
        UNION
        SELECT CASE WHEN pg_catalog.left(l, 1) = '%' THEN pg_catalog.substr(l, 2) ELSE '%' || l END FROM ls
         WHERE loose AND l ~ '^%?[0-9]{1,20}$' AND NOT EXISTS (SELECT 1 FROM ls n WHERE pg_catalog.left(n.l, 1) = '#') $$;

CREATE FUNCTION public.brain_word(word text, loose boolean DEFAULT true) RETURNS tsquery
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT pg_catalog.string_agg(pg_catalog.quote_literal(l), '|')::pg_catalog.tsquery FROM public.brain_forms(word, loose) l $$;

-- A number written in another way than in the word («30» for «30a», «30a» for «30»), to rank it apart: nothing for other words.
CREATE FUNCTION public.brain_other(word text) RETURNS tsquery
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT pg_catalog.string_agg(pg_catalog.quote_literal(l), '|')::pg_catalog.tsquery
          FROM (SELECT l FROM public.brain_forms(word, true) l EXCEPT SELECT l FROM public.brain_forms(word, false) l) x
         WHERE pg_catalog.left(l, 1) NOT IN ('~', '#') $$;

-- What has any of `words` anywhere, or any of `tops` in its title, its address (or topic) or its tags.
CREATE FUNCTION public.brain_any(words text[], tops text[]) RETURNS tsquery
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT pg_catalog.string_agg(pg_catalog.quote_literal(x.l), '|')::pg_catalog.tsquery
          FROM (SELECT l FROM pg_catalog.unnest(words) w, public.brain_forms(w, true) l
                UNION SELECT '^' || l FROM pg_catalog.unnest(tops) w, public.brain_forms(w, true) l) x $$;

-- A phrase: its words in a row, as they are written, read plain, in Spanish or in English.
CREATE FUNCTION public.brain_phrase(phrase text) RETURNS tsquery
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT pg_catalog.phraseto_tsquery('pg_catalog.simple', x.t) || pg_catalog.phraseto_tsquery('pg_catalog.spanish', x.t)
            || pg_catalog.phraseto_tsquery('pg_catalog.english', x.t)
          FROM (SELECT public.brain_split(public.brain_unaccent(public.brain_same(phrase))) AS t OFFSET 0) x $$;

-- What may have any of the words and every phrase: each word of a phrase once, in any order. What the index looks for before
-- the phrases are read in each row: in the index, a phrase of three hundred words costs as many looks for every row.
CREATE FUNCTION public.brain_may(any_words text[], phrases text[]) RETURNS tsquery
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT CASE WHEN x.w IS NULL THEN x.p WHEN x.p IS NULL THEN x.w ELSE x.w && x.p END
          FROM (SELECT public.brain_any(any_words, '{}') AS w,
                  (SELECT pg_catalog.string_agg('(' || z.q::text || ')', '&')::pg_catalog.tsquery
                     FROM (SELECT pg_catalog.plainto_tsquery('pg_catalog.simple', y.t)
                                  || pg_catalog.plainto_tsquery('pg_catalog.spanish', y.t)
                                  || pg_catalog.plainto_tsquery('pg_catalog.english', y.t) AS q
                             FROM (SELECT (SELECT pg_catalog.string_agg(DISTINCT u, ' ') FROM pg_catalog.regexp_split_to_table(
                                             public.brain_split(public.brain_unaccent(public.brain_same(f))), '\s+') u) AS t
                                     FROM pg_catalog.unnest(phrases) f OFFSET 0) y OFFSET 0) z
                    WHERE pg_catalog.numnode(z.q) > 0) AS p OFFSET 0) x $$;

-- A number and the word next to it («article 30»), the number as an order too.
CREATE FUNCTION public.brain_pair(pair text) RETURNS tsquery
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT public.brain_phrase(pair) || pg_catalog.string_agg(
                 (SELECT '(' || pg_catalog.string_agg(pg_catalog.quote_literal(l), '|') || ')' FROM public.brain_forms(w, true) l
                   WHERE pg_catalog.left(l, 1) NOT IN ('~', '#')), '<->' ORDER BY i)::pg_catalog.tsquery
          FROM pg_catalog.regexp_split_to_table(pg_catalog.btrim(public.brain_split(public.brain_same(pair))), '\s+')
                 WITH ORDINALITY x(w, i) $$;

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
-- depends on where it is (`places`: D, C, B, A) and grows little when it is repeated. The weight is that of the word at the
-- top (A, B); `below` is what part of it the word has in the summary and the text (C, D). A number written in another way
-- (`others`) counts three quarters. For each run of words (a number and
-- its neighbour, a phrase) that the row has, its weight, as said once in the title or in the text. And of two titles with
-- the same words, the one that says nothing else first. One function, so the words of a row are read from where they are
-- stored once, and so several processes can share the rows (a subquery that kept them would not let them).
CREATE FUNCTION public.brain_score(row_words tsvector, words tsquery[], others tsquery[], weights real[], below real[], pairs tsquery[],
                                   pair_weights real[], places real[]) RETURNS real
  LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE STRICT COST 500
AS $$
DECLARE
  v tsvector := row_words || ''::tsvector;
  title tsvector := pg_catalog.ts_filter(v, '{a}');
  q tsquery;
  i integer := 0;
  s real := 0;
  at real[];
BEGIN
  FOREACH q IN ARRAY words LOOP
    i := i + 1;
    at := ARRAY[places[1] * below[i], places[2] * below[i], places[3], places[4]];
    s := s + weights[i] * CASE WHEN others[i] IS NULL THEN pg_catalog.ts_rank(at, v, q)
      ELSE greatest(pg_catalog.ts_rank(at, v, q), 0.75 * pg_catalog.ts_rank(at, v, others[i])) END;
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
