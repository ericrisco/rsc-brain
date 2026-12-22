# Near-duplicate pairs (spec learning-memory B1, gate B)

Fixed before anything is measured against them (constitution P7, plan §11.6.2). Do not edit these files: if a
measure fails, it is written down and parked in the decision queue; the set is not adjusted.

## pairs.json — the 100 pairs of gate B

- 50 `paraphrase`: the same claim said twice.
  - 10 `normalized-equal`: only case, spaces, punctuation or list signs differ. All 10 must merge, with meaning search
    on or off (CA-B3).
  - 40 with other wording. None may merge. With meaning search on, the receipt of at least 30 must name the other text
    as close in meaning (with the 10 that merge, the 40 of 50 of CA-B3).
- 50 `distinct`: none may merge, with meaning search on or off (CA-B2).
  - 10 `decisive`: the same wording and one decisive datum changed — 4 numbers, 3 versions, 3 negations (field
    `decisive`). CA-B15.
  - 10 `same-topic`: the same subject, another claim.
  - 30 on different subjects.
- Types: `learning`, `decision`, `fact`, `note` and `step`, in English and Spanish. Each pair is of one type.

## opposites.json — 12 pairs that say the opposite with almost the same words

Added on 2026-12-22, after the last review: «PostgreSQL, not MySQL» and «MySQL, not PostgreSQL» are as close in meaning
as two paraphrases, and merging them lost the second. None may merge, with meaning search on or off. They are why a text
close in meaning is saved and only named in the receipt.

## tuning.json — the 20 pairs that choose the threshold

10 paraphrases and 10 distinct pairs (6 on the same topic), none of them in `pairs.json`. Only this set chooses the
threshold, by a rule written in the script before running it.

## The threshold

NEAR_SIMILARITY = 0.87

- Model: `nomic-embed-text` on a local Ollama (`ollama pull nomic-embed-text`), vectors of «title\ncontent»,
  normalised, compared by cosine.
- Date: 2026-11-26.
- Command: `node scripts/usage/t2-tune-near.ts` (Ollama at `http://localhost:11434`).
- Result on the tuning set: the farthest paraphrase at 0.8830, the closest distinct pair at 0.8501 (same topic);
  separable, so the threshold is the midpoint rounded to two decimals. 10/10 paraphrases at or above it, 0/10 distinct.
- With another model the threshold may not hold: the receipt then names more entries, or fewer. Nothing is lost by it.

Gate B (`scripts/usage/t2-pairs.ts`), with meaning off and on: 10/10 `normalized-equal` merge and nothing else does, so
no text is lost (0/40 other paraphrases, 0/50 `distinct`, 0/12 opposites). With meaning on and this model, at least 30 of
the 40 other paraphrases are named in the receipt.
