# The evaluation set of the order by value (spec learning-memory, CA-D17)

Closed before the new order was written (constitution P7, plan §12): `set.ts`, `measure.ts` and `baseline.json` do not
change to make a version look better. If a search turns out to be badly put, it is written down here and it stays.

- **The brain.** A workshop's: 30 pages, 30 entries and 5 long texts (10 000 to 30 000 characters) written by hand, in
  Spanish with some English and Catalan, among 600 pages of the made-up company of `company-corpus.ts`.
- **The searches.** 60, each with the one page or entry that answers it. 15 say the words of the answer, 15 say none of
  them, 15 some, and 15 ask for what is said once, deep in a long text. In each group they go in turn to one half: `tune`
  sets the gate and the weight of meaning, `test` measures.
- **What is counted.** `hits`: how many have the answer among the first 5. `mrr`: one over the place of the answer
  among the first 10 (0 when it is not there), on average.
- **Meaning.** The provider of the tests knows the concepts of `CONCEPTS` and nothing else. It is much coarser than a
  real one: it says whether the machinery works, not how good a provider is.
- **`baseline.json`.** What rsc-brain 0.13.2 answered, search by search, before anything was changed.

Made by the same agent that wrote the order (spec, «Points to clarify»): a set from a real brain may replace it.
