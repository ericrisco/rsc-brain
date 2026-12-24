// The words of the sign-in and consent pages of the standard sign-in, in English and Spanish (e2e finding F19:
// the consent page was English only). The server draws these pages without the web's script, so it picks the
// language itself: the one the web remembers (the `rscb_locale` cookie the web sets when a person picks a
// language), else the first of the browser's languages it knows, else English.

export type PageLocale = 'en' | 'es'

export function pageLocale(headers: Record<string, string | string[] | undefined>): PageLocale {
  const cookie = String(headers.cookie ?? '')
  const chosen = /(?:^|;\s*)rscb_locale=(en|es)(?:;|$)/.exec(cookie)?.[1]
  if (chosen === 'en' || chosen === 'es') return chosen
  const accept = String(headers['accept-language'] ?? '')
  const ranked = accept
    .split(',')
    .map((part, i) => {
      const [tag = '', ...params] = part.trim().split(';')
      const q = Number(
        params
          .find((p) => p.trim().startsWith('q='))
          ?.trim()
          .slice(2) ?? '1',
      )
      return { base: tag.trim().toLowerCase().split('-')[0] ?? '', q: Number.isFinite(q) ? q : 0, i }
    })
    .filter((x) => x.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i)
  for (const x of ranked) if (x.base === 'en' || x.base === 'es') return x.base
  return 'en'
}

type Words = {
  doorWords: string
  cannotConnectTitle: string
  cannotConnect: string
  nothingShared: string
  updatingTitle: string
  updating: (name: string) => string
  tryAgainIn: (name: string, seconds: number) => string
  tryAgain: string
  nothingChanged: string
  signInTitle: string
  signInToConnect: string
  wantsToConnect: string
  signInFirst: string
  email: string
  password: string
  code: string
  codeOnlyIf: string
  signIn: string
  formExpired: string
  connectTitle: string
  connect: (app: string) => string
  declared: string
  approveOnlyIf: string
  noBrains: string
  youAre: (role: string) => string
  asksRead: string
  asksReadWrite: string
  neverMore: string
  brainsLegend: string
  allBrains: string
  allBrainsHint: string
  orThese: string
  permission: string
  read: string
  readWrite: string
  signedInAs: (name: string) => string
  endAnyTime: string
  deny: string
  approve: string
  thisComputer: string
  sessionEnded: string
  notFromPage: string
  roles: Record<string, string>
  // Known refusals, by what the server says in English.
  messages: Record<string, string>
}

const en: Words = {
  doorWords: 'Everything your team and your agents know, in one brain.',
  cannotConnectTitle: 'Cannot connect',
  cannotConnect: 'This app cannot connect',
  nothingShared: "Nothing was shared. Close this page and check the app's settings.",
  updatingTitle: 'Updating',
  updating: (name) => `${name} is updating`,
  tryAgainIn: (name, s) => `${name} is updating. Try again in ${s} seconds.`,
  tryAgain: 'Try again',
  nothingChanged: 'Nothing was changed.',
  signInTitle: 'Sign in',
  signInToConnect: 'Sign in to connect',
  wantsToConnect: 'wants to connect to your brains.',
  signInFirst: 'Sign in first.',
  email: 'Email',
  password: 'Password',
  code: 'Code from your authenticator app',
  codeOnlyIf: '(only if you set one up)',
  signIn: 'Sign in',
  formExpired: 'This form expired. Sign in again.',
  connectTitle: 'Connect an app',
  connect: (app) => `Connect “${app}”?`,
  declared: 'This name is declared by the app, not verified. After you approve, you go back to',
  approveOnlyIf: 'Approve only if you started this from that app.',
  noBrains: 'You are not a member of any brain yet.',
  youAre: (role) => `you are ${role}`,
  asksRead: 'It asks to read your brains.',
  asksReadWrite: 'It asks to read your brains and to write to them.',
  neverMore: 'It never does more than your role in each brain allows.',
  brainsLegend: 'Brains it can reach',
  allBrains: 'All my brains, including ones I create or join later',
  allBrainsHint:
    'It reaches each brain you are a member of at the time, with your role there. It never reaches a brain you are not in. Without this, a brain you create later needs a new sign-in.',
  orThese: 'Or only these:',
  permission: 'Permission',
  read: 'Read',
  readWrite: 'Read and write (the journal, and proposals to the wiki)',
  signedInAs: (name) => `Signed in as ${name}.`,
  endAnyTime: 'You can end this connection any time in your profile, under “Connected apps”.',
  deny: 'Deny',
  approve: 'Approve',
  thisComputer: '(this computer)',
  sessionEnded: 'Your session ended. Start the connection again from the app.',
  notFromPage: 'This approval did not come from the consent page. Start again from the app.',
  roles: { curator: 'curator', contributor: 'contributor', reader: 'reader' },
  messages: {},
}

const es: Words = {
  doorWords: 'Todo lo que saben tu equipo y tus agentes, en un solo cerebro.',
  cannotConnectTitle: 'No se puede conectar',
  cannotConnect: 'Esta aplicación no se puede conectar',
  nothingShared: 'No se ha compartido nada. Cierra esta página y revisa la configuración de la aplicación.',
  updatingTitle: 'Actualizando',
  updating: (name) => `${name} se está actualizando`,
  tryAgainIn: (name, s) => `${name} se está actualizando. Vuelve a intentarlo dentro de ${s} segundos.`,
  tryAgain: 'Volver a intentarlo',
  nothingChanged: 'No se ha cambiado nada.',
  signInTitle: 'Iniciar sesión',
  signInToConnect: 'Inicia sesión para conectar',
  wantsToConnect: 'quiere conectarse a tus cerebros.',
  signInFirst: 'Primero, inicia sesión.',
  email: 'Correo electrónico',
  password: 'Contraseña',
  code: 'Código de tu aplicación de autenticación',
  codeOnlyIf: '(solo si configuraste una)',
  signIn: 'Iniciar sesión',
  formExpired: 'Este formulario ha caducado. Vuelve a iniciar sesión.',
  connectTitle: 'Conectar una aplicación',
  connect: (app) => `¿Conectar «${app}»?`,
  declared:
    'Este nombre lo declara la propia aplicación; nadie lo ha verificado. Cuando lo apruebes, volverás a',
  approveOnlyIf: 'Apruébalo solo si lo has iniciado tú desde esa aplicación.',
  noBrains: 'Todavía no eres miembro de ningún cerebro.',
  youAre: (role) => `eres ${role}`,
  asksRead: 'Pide leer tus cerebros.',
  asksReadWrite: 'Pide leer tus cerebros y escribir en ellos.',
  neverMore: 'Nunca hará más de lo que te permite tu rol en cada cerebro.',
  brainsLegend: 'Cerebros a los que llega',
  allBrains: 'Todos mis cerebros, también los que cree o a los que me una más adelante',
  allBrainsHint:
    'Llega a cada cerebro del que seas miembro en ese momento, con tu rol en él. Nunca llega a un cerebro en el que no estés. Sin esta opción, un cerebro que crees más adelante pide volver a iniciar sesión.',
  orThese: 'O solo estos:',
  permission: 'Permiso',
  read: 'Leer',
  readWrite: 'Leer y escribir (el diario y propuestas para la wiki)',
  signedInAs: (name) => `Has iniciado sesión como ${name}.`,
  endAnyTime: 'Puedes cortar esta conexión cuando quieras en tu perfil, en «Aplicaciones conectadas».',
  deny: 'Denegar',
  approve: 'Aprobar',
  thisComputer: '(este ordenador)',
  sessionEnded: 'Tu sesión ha terminado. Vuelve a empezar la conexión desde la aplicación.',
  notFromPage:
    'Esta aprobación no viene de la página de consentimiento. Vuelve a empezar desde la aplicación.',
  roles: { curator: 'curador', contributor: 'colaborador', reader: 'lector' },
  messages: {
    'Choose at least one brain.': 'Elige al menos un cerebro.',
    'A chosen brain is not one of yours.': 'Uno de los cerebros elegidos no es tuyo.',
    'The email or the password is not right.': 'El correo o la contraseña son incorrectos.',
    'Check them, or reset your password.': 'Revísalos o restablece tu contraseña.',
    'This account asks for the code of its authenticator app.':
      'Esta cuenta pide el código de su aplicación de autenticación.',
    'Send "code" with the 6 digits.': 'Escribe los 6 dígitos del código.',
    'The code is not right, or was already used.': 'El código no es correcto o ya se ha usado.',
    'Wait for the next code and try again.': 'Espera al siguiente código y vuelve a intentarlo.',
    'Wait, then try again; or reset your password.':
      'Espera y vuelve a intentarlo, o restablece tu contraseña.',
    'This connection is not encrypted, so rsc-brain does not accept a password over it.':
      'Esta conexión no está cifrada, así que rsc-brain no acepta una contraseña por ella.',
    'Open rsc-brain over HTTPS (a domain with a certificate, or a tunnel), or on its local address from the same machine.':
      'Abre rsc-brain por HTTPS (un dominio con certificado o un túnel), o en su dirección local desde la misma máquina.',
  },
}

export const pageWords = (l: PageLocale): Words => (l === 'es' ? es : en)

// A refusal the server wrote in English, in the page's language when it is a known one; the rest stays as it is.
export function pageMessage(l: PageLocale, message: string): string {
  if (l === 'en') return message
  const known = es.messages[message]
  if (known) return known
  const braked =
    /^Too many failed attempts in a row\. Try again in (\d+) seconds \(at ([\d:]+) UTC\)\.$/.exec(message)
  if (braked)
    return `Demasiados intentos fallidos seguidos. Vuelve a intentarlo dentro de ${braked[1]} segundos (a las ${braked[2]} UTC).`
  return message
}
