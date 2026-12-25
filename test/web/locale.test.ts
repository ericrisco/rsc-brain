import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { ApiError } from '../../web/src/api/client.ts'
import { confirmProblem } from '../../web/src/lib/backups.ts'
import { preferredLocale, setLocale } from '../../web/src/locale.ts'
import { localizeMessage, T } from '../../web/src/text.ts'

afterEach(() => setLocale('en'))

test('uses the first supported browser language and accepts regional variants', () => {
  assert.equal(preferredLocale(['en-US', 'es']), 'en')
  assert.equal(preferredLocale(['fr', 'es-MX', 'en']), 'es')
  assert.equal(preferredLocale(['et', 'fr']), 'en')
})

test('keeps names, command identifiers and confirmation text literal in Spanish', () => {
  setLocale('es')
  assert.equal(confirmProblem('', 'Home'), 'Escribe el nombre de esta instalación: Home')
  assert.equal(T.proposals.byline(null, 'Search'), 'Search')
  assert.equal(localizeMessage('constructor'), 'constructor')
  assert.equal(
    localizeMessage(
      'Eric changed the outgoing mail on 2026-12-24 10:00 UTC: it now goes through smtp.example.com. Whoever runs that server can read every link for a new password. If you did not expect it, look at the mail settings of the administration.',
    ),
    'Eric cambió el correo de salida el 2026-12-24 10:00 UTC: ahora pasa por smtp.example.com. Quien lleva ese servidor puede leer cualquier enlace para una contraseña nueva. Si no lo esperabas, mira los ajustes del correo en Administración.',
  )
  assert.equal(
    localizeMessage(
      'Eric removed the outgoing mail on 2026-12-24 10:00 UTC: nothing is sent until it is set up again. If you did not expect it, look at the mail settings of the administration.',
    ),
    'Eric quitó el correo de salida el 2026-12-24 10:00 UTC: no se envía nada hasta que se vuelva a configurar. Si no lo esperabas, mira los ajustes del correo en Administración.',
  )
  // What administrators are told of each other.
  for (const [en, es] of [
    ['Eric made you an administrator.', 'Eric te ha dado derechos de administrador.'],
    ['Eric took your administrator rights away.', 'Eric te ha quitado los derechos de administrador.'],
    [
      'Eric deactivated your account, which has administrator rights.',
      'Eric desactivó tu cuenta, que tiene derechos de administrador.',
    ],
    [
      'Eric reactivated your account, which has administrator rights.',
      'Eric reactivó tu cuenta, que tiene derechos de administrador.',
    ],
    ['Eric gave up being an administrator.', 'Eric ha dejado de ser administrador.'],
    ['Eric made Ana an administrator.', 'Eric ha dado derechos de administrador a Ana.'],
    ["Eric took Ana's administrator rights away.", 'Eric ha quitado los derechos de administrador a Ana.'],
    ['Eric deactivated Ana, an administrator.', 'Eric desactivó a Ana, que es administrador.'],
    ['Eric reactivated Ana, an administrator.', 'Eric reactivó a Ana, que es administrador.'],
    [
      'Eric joined as an administrator, invited by Ana, and curates one, two.',
      'Eric ha entrado como administrador, por invitación de Ana, y cura one, two.',
    ],
    [
      'Eric joined as an administrator, invited by Ana.',
      'Eric ha entrado como administrador, por invitación de Ana.',
    ],
  ])
    assert.equal(localizeMessage(String(en)), es)
  for (const [en, es] of [
    ['Send the invitation again from People.', 'Reenvía la invitación desde Personas.'],
    [
      'Ask an administrator to send the invitation again.',
      'Pide a un administrador que reenvíe la invitación.',
    ],
  ])
    assert.equal(
      localizeMessage(
        `Bad had the link of the invitation of m@example.com and may no longer have it, so that link stopped working. ${en}`,
      ),
      `Bad tenía el enlace de la invitación de m@example.com y ya no puede tenerlo, así que ese enlace ha dejado de funcionar. ${es}`,
    )
  assert.equal(
    T.home.welcome([
      { name: 'Sales', role: 'reader' },
      { name: 'Home', role: 'curator' },
    ]),
    'Te damos la bienvenida. Formas parte de Sales como lector y Home como curador.',
  )
  assert.equal(T.home.welcome([]), 'Te damos la bienvenida. Tu cuenta está lista.')
  assert.equal(T.settings.removeFrom('One from Two', 'Home'), 'Quitar a One from Two de Home')
  assert.match(T.health.askEverything('home'), /brain_health.*brain_propose.*brain_health_ok/)
})

test('formats Spanish counts, grammatical branches and dates without breaking English output', () => {
  setLocale('es')
  assert.equal(T.home.size(1, 1), '1 página · 1 entrada')
  assert.equal(T.overview.useSays(1, T.overview.inRange[7] as string), '1 consulta en los últimos 7 días.')
  assert.equal(T.overview.growthSays(1234), 'La wiki tiene 1.234 páginas.')
  assert.equal(T.graph.count(5000, 5000), '5.000 páginas')
  assert.equal(T.search.results(2, false), '2 resultados')
  assert.match(T.activity.newWaiting('24'), /24 eventos nuevos/)
  assert.equal(T.dateTime(''), 'Fecha no válida')
  setLocale('en')
  assert.equal(T.home.size(1, 1), '1 page · 1 entry')
})

test('already received errors track the selected language and preserve the machine-readable source', () => {
  const why = 'A password has 12 to 200 characters.'
  const err = new ApiError(400, 'invalid', why, 'Try again.', undefined, {
    problems: [{ op: 2, message: 'There is no entry "Home" in this brain.' }],
  })
  setLocale('es')
  assert.equal(err.rawMessage, why)
  assert.equal(err.message, 'La contraseña debe tener entre 12 y 200 caracteres.')
  assert.equal(err.howToProceed, 'Vuelve a intentarlo.')
  assert.equal(err.problems[0]?.message, 'No existe la entrada «Home» en este cerebro.')
  assert.equal(
    localizeMessage('Only the author of a proposal can replace it.'),
    'Solo quien creó una propuesta puede reemplazarla.',
  )
  setLocale('en')
  assert.equal(err.message, why)
})

test('explains known refusals and keeps unfamiliar server details and recovery instructions intact', () => {
  setLocale('es')
  const duplicate = new ApiError(
    409,
    'brain_exists',
    'A brain named "home" already exists.',
    'Choose another name.',
  )
  assert.equal(duplicate.message, 'Ya existe un cerebro con la dirección «home».')
  assert.equal(duplicate.howToProceed, 'Elige otro nombre.')
  const unknown = new ApiError(503, 'future_error', 'Counter 43, ref abcd.', 'Give abcd to the operator.')
  assert.equal(
    unknown.message,
    'No se pudo completar la solicitud. Detalle del servidor: Counter 43, ref abcd.',
  )
  assert.equal(unknown.howToProceed, 'Indicaciones del servidor: Give abcd to the operator.')
  const importRefusal = new ApiError(
    409,
    'brain_not_empty',
    'This brain already has pages, entries or proposals; an import goes only into an empty brain. Nothing was changed.',
    'Create a new brain and import into it.',
  )
  assert.match(importRefusal.message, /La importación necesita un cerebro vacío/)
  assert.equal(importRefusal.howToProceed, 'Crea un cerebro nuevo e importa el archivo en él.')
})
