// What the words of rsc-brain mean, on one screen (e2e Alex F41): a person who never used the product
// reads «journal», «proposal» or «Review later» and knows what each is and where it lives. Reachable from
// the side bar and from the keyboard help, in both languages.
import { T } from '../text.ts'

export const WEB_GUIDE = 'https://github.com/ericrisco/rsc-brain/blob/main/DOCS.md#using-the-web'

export function Words() {
  const w = T.words
  return (
    <>
      <div class="title-row">
        <h1 class="title">{w.title}</h1>
      </div>
      <p class="lead">{w.lead}</p>
      <dl class="glossary card pad">
        {w.items.map((item) => (
          <div key={item.term} class="glossary-item">
            <dt>{item.term}</dt>
            <dd>{item.says}</dd>
          </div>
        ))}
      </dl>
      <p>
        <a href={WEB_GUIDE} target="_blank" rel="noreferrer">
          {w.guide} →
        </a>
      </p>
    </>
  )
}
