// What the web says before it sends another email to sign in with, or another address of the installation (spec
// own-email-and-address, D3, D8, D9): the same rules as the server, in words for a person, and what each change brings.
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { addressOf } from '../../src/domain/installation.ts'
import {
  addressElsewhere,
  addressKept,
  addressProblem,
  addressWarning,
  type InstallationRead,
  installationSave,
} from '../../web/src/lib/admin.ts'
import { emailProblem } from '../../web/src/lib/profile.ts'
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
