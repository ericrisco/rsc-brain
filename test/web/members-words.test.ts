// What the web says about who manages a brain is true and whole (spec rsc-brain-members-and-days, its review): in
// English and in Spanish.
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { setLocale } from '../../web/src/locale.ts'
import { T } from '../../web/src/text.ts'

afterEach(() => setLocale('en'))

test('a brain left without a curator: only what the administration can do in the web is offered', () => {
  for (const slugs of [['a'], ['a', 'b'], ['a', 'b', 'c'], ['a', 'b', 'c', 'd']]) {
    setLocale('en')
    const en = T.admin.orphans(slugs)
    assert.doesNotMatch(en, /Members|settings/)
    assert.match(en, /no active curator now.*reactivating this account/)
    setLocale('es')
    const es = T.admin.orphans(slugs)
    assert.doesNotMatch(es, /Miembros|ajustes|curator/)
    assert.match(es, /sin curador activo.*reactivar esta cuenta/)
    for (const s of slugs) assert.match(es, new RegExp(`\\b${s}\\b`))
  }
})

test('the curators named are not passed off as all of them', () => {
  assert.equal(
    T.settings.membersCannot('Growth', ['Ana', 'Bo', 'Cy']),
    'Only curators of Growth (Ana, Bo, Cy) can change who is here.',
  )
  assert.equal(
    T.settings.membersCannot('Growth', ['Ana', 'Bo', 'Cy', 'Di', 'Ed']),
    'Only curators of Growth (Ana, Bo, Cy and 2 more) can change who is here.',
  )
  setLocale('es')
  assert.equal(
    T.settings.membersCannot('Growth', ['Ana', 'Bo', 'Cy', 'Di', 'Ed']),
    'Solo los curadores de Growth (Ana, Bo, Cy y 2 más) pueden cambiar quién está.',
  )
  assert.equal(
    T.settings.membersCannot('Growth', ['Ana']),
    'Solo los curadores de Growth (Ana) pueden cambiar quién está.',
  )
  assert.equal(
    T.settings.membersCannot('Growth', []),
    'Solo los curadores de Growth pueden cambiar quién está.',
  )
})

test('giving up the curator role says it also gives up the members', () => {
  assert.match(T.settings.demoteSelfLead('Growth', 'reader'), /its settings or its members/)
  setLocale('es')
  assert.match(T.settings.demoteSelfLead('Growth', 'reader'), /sus ajustes ni sus miembros/)
})
