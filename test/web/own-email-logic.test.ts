// What the web says before it sends another email to sign in with, or another address of the installation (spec
// own-email-and-address, D3, D8, D9): the same rules as the server, in words for a person, and what each change brings.
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { nameOf, hasHidden as serverHides } from '../../src/core/invisible.ts'
import { emailOf } from '../../src/domain/guards.ts'
import { addressOf } from '../../src/domain/installation.ts'
import {
  addressElsewhere,
  addressKept,
  addressProblem,
  addressWarning,
  type InstallationRead,
  installationSave,
} from '../../web/src/lib/admin.ts'
import { hasHidden } from '../../web/src/lib/invisible.ts'
import { emailProblem, nameProblem } from '../../web/src/lib/profile.ts'
import { setLocale } from '../../web/src/locale.ts'

const READ = { name: 'Acme', publicUrl: 'https://old.example.com' } as InstallationRead
const serverSays = (v: string) => {
  try {
    return addressOf(v)
  } catch {
    return null
  }
}

describe('the address, before it is sent', () => {
  afterEach(() => setLocale('en'))

  it('refuses what the server refuses and nothing else, and keeps it written as the server does', () => {
    for (const t of [
      '',
      '  ',
      'brain.example.com',
      'localhost:8090',
      'javascript:alert(1)',
      'ftp://brain.example.com',
      'https://ana:secret@brain.example.com',
      'https://brain.example.com/admin/branding',
      'https://brain.example.com?',
      'https://brain.example.com?x=1',
      'https://brain.example.com#x',
      'https://brain.example.com:99999',
      'https://$(id).example.com',
      `https://${'a'.repeat(300)}.com`,
      'https://brain.example.com',
      ' HTTPS://Brain.Example.COM/ ',
      'https://brain.example.com:443',
      'https://brain.example.com:8443',
      'https://cerebro.españa.example',
      'http://localhost:8090',
      'http://192.168.1.20:8090',
    ]) {
      const server = serverSays(t)
      assert.equal(addressProblem(t) === null, server !== null, `${t}: ${addressProblem(t)}`)
      if (server) assert.equal(addressKept(t), server)
    }
  })

  it('a page copied from the browser: says which part to keep; a password in it: to take it out', () => {
    assert.match(
      String(addressProblem('https://brain.example.com/admin/branding')),
      /https:\/\/brain\.example\.com\.$/,
    )
    assert.match(String(addressProblem('https://ana:secret@brain.example.com')), /password/)
    assert.doesNotMatch(String(addressProblem('https://ana:secret@brain.example.com')), /secret/)
    setLocale('es')
    assert.match(String(addressProblem('https://brain.example.com/admin/branding')), /^Solo el principio/)
  })

  it('warns of one that is not encrypted, or that opens on this computer only', () => {
    assert.equal(addressWarning('https://brain.example.com'), null)
    assert.match(String(addressWarning('http://brain.example.com')), /not encrypted/)
    assert.match(String(addressWarning('http://localhost:8090')), /only on this computer/)
    assert.match(String(addressWarning('https://127.0.0.1')), /only on this computer/)
  })

  it('D9: says it when the page was opened at another one, whatever its path or capitals', () => {
    assert.equal(addressElsewhere('https://old.example.com', 'https://old.example.com'), false)
    assert.equal(addressElsewhere('https://old.example.com/brain', 'https://old.example.com'), false)
    assert.equal(addressElsewhere('https://old.example.com', 'https://new.example.com'), true)
    assert.equal(addressElsewhere('https://old.example.com', 'http://old.example.com'), true)
    assert.equal(addressElsewhere('https://old.example.com', 'https://old.example.com:8443'), true)
    assert.equal(addressElsewhere(null, 'https://new.example.com'), true)
  })

  it('a save sends it beside what was read', () => {
    assert.deepEqual(installationSave(READ, { publicUrl: ' https://New.example.com/ ' }), {
      base: { publicUrl: 'https://old.example.com' },
      publicUrl: 'https://new.example.com',
    })
    assert.deepEqual(installationSave(READ, { publicUrl: 'https://old.example.com/' }), {
      base: { publicUrl: 'https://old.example.com' },
    })
  })
})

describe('the email, before it is sent', () => {
  it('asks for one, and for another than there is', () => {
    for (const t of ['', '  ', 'ana', 'ana@example', 'a@b.com, c@d.com'])
      assert.match(String(emailProblem(t, 'ana@example.com')), /Type an email/)
    assert.match(String(emailProblem(' ANA@example.com ', 'ana@example.com')), /already/)
    assert.equal(emailProblem('Ana.New@example.com', 'ana@example.com'), null)
  })
})

describe('a name and an email, before they are sent', () => {
  afterEach(() => setLocale('en'))
  // Every character of the first plane and the tags, alone and in the middle of a word.
  const all = Array.from({ length: 0x10000 }, (_, i) => String.fromCharCode(i)).concat(
    Array.from({ length: 0x80 }, (_, i) => String.fromCodePoint(0xe0000 + i)),
  )

  it('the web and the server hide the same characters', () => {
    for (const c of all)
      for (const t of [c, `A${c}da`, `\u06cc${c}\u0631`, `\u{1f469}${c}\u{1f4bb}`])
        assert.equal(hasHidden(t), serverHides(t), c.codePointAt(0)?.toString(16))
  })

  it('refuses what the server refuses and nothing else', () => {
    const names = [
      '',
      '  ',
      'Ana',
      'x'.repeat(80),
      'x'.repeat(81),
      '\u0301',
      '\u3164',
      '李',
      '\u{1f469}\u200d\u{1f4bb}',
      '…',
    ]
    for (const t of [...names, ...all.flatMap((c) => [c, `A${c}da`])])
      assert.equal(nameProblem(t) === null, nameOf(t) !== null, JSON.stringify(t))
    for (const c of all) {
      const e = `a${c}b@example.com`
      if (emailOf(e) === null || serverHides(e.trim())) continue
      assert.equal(emailProblem(e, null), null, JSON.stringify(e))
    }
    for (const c of ['\u00ad', '\u200b', '\u3164', '\u2800'])
      assert.notEqual(emailProblem(`ana${c}@example.com`, null), null)
  })

  it('a name with characters nobody sees is told so, in both languages', () => {
    assert.match(String(nameProblem('A\u200bda')), /nobody can see/)
    setLocale('es')
    assert.match(String(nameProblem('A\u200bda')), /no se ven/)
  })
})
