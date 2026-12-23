// A made-up company's wiki in Catalan, Spanish and English, for measuring search at scale (spec rsc-brain-search-at-scale,
// CA5 and CA7): policies in sections, contracts, invoices, tickets, releases and minutes, thousands of them almost the
// same but for a number or a name. Page `i` is always the same page, whatever the size of the corpus, so a small slice
// (the tests) and 60 000 pages (scripts/search-quality.ts) share what the searches look for. Every name is invented.
// The searches were fixed before the ranking they measure was written: test/search/scale.test.ts pins both.

export type Page = { address: string; type: string; title: string; summary: string; body: string; age: number }
export type Search = { group: Group; q: string; expected: string }
export const GROUPS = ['number', 'form', 'rare', 'title', 'question', 'plain', 'long'] as const
export type Group = (typeof GROUPS)[number]
type Lang = 'ca' | 'es' | 'en'
const LANGS: Lang[] = ['ca', 'es', 'en']

// A number from 0 to 1 that depends only on its arguments.
function roll(...xs: (number | string)[]): number {
  let h = 2_166_136_261
  for (const c of xs.join('·')) {
    h ^= c.charCodeAt(0)
    h = Math.imul(h, 16_777_619)
  }
  h ^= h >>> 15
  h = Math.imul(h, 2_246_822_507)
  h ^= h >>> 13
  return (h >>> 0) / 4_294_967_296
}
const pick = <T>(xs: readonly T[], ...by: (number | string)[]): T =>
  xs[Math.floor(roll(...by) * xs.length)] as T
const at = <T>(xs: readonly T[], i: number): T => xs[i % xs.length] as T
const list = (s: string) => s.split('|').map((x) => x.trim())

const SUPPLIERS = list('Nord|Trami|Bris|Calder|Fusta|Gavi|Lumen|Marin|Pedra|Quart|Roure|Verd').flatMap((a) =>
  list('vall|tec|sol|com|nova|port|mar|gest').map((b) => a + b),
)
const SITES = list(
  'Vallbruna|Rocaplana|Montclar|Riudarca|Portvell|Serralta|Castellnou|Aiguafreda|Pinosol|Campoalto|Villaflor|Torrequemada|Westbrook|Harrowgate|Eastmere|Ashcombe|Millford',
)
const PRODUCTS = list('Orbita|Tessera|Quillon|Marbre|Sirocco|Halcyon|Fjordia|Nimbus|Pampol|Vireo')
// One page each says one of these, among words that are everywhere.
const RARE = list(
  'bergamota|zirconi|albercoc|calidoscopi|metrònom|pèndol|anemòmetre|safrà|cadira roja|vidre bufat|níspero|caleidoscopio|azafrán|péndulo|alambique|celosía|abedul|barómetro|ultramarino|brújula|theodolite|marzipan|gyroscope|saffron|limestone|kaleidoscope|bellows|cobalt|lanyard|turnstile',
)

// What a policy is about: as its title says it, and in another form of the word, as somebody asks for it.
const TOPICS: Record<Lang, [string, string][]> = {
  ca: list(
    'devolucions:devolució|inspeccions:inspecció|contractacions:contractació|formacions:formació|garantia:garanties|reclamacions:reclamació|viatges:viatge|vacances:vacança|subvencions:subvenció|reparació:reparacions|adquisicions:adquisició|avaluacions:avaluació|despeses:despesa|bestreta:bestretes|horaris:horari|teletreball:teletreballs|inventari:inventaris|transports:transport|assegurança:assegurances|descomptes:descompte|proveïdors:proveïdor|incidències:incidència|vehicles:vehicle|contrasenyes:contrasenya|acomiadaments:acomiadament|instal·lacions:instal·lació|residus:residu|comandes:comanda|permisos:permís|arxius:arxiu|visites:visita|donacions:donació|auditories:auditoria|uniformes:uniforme|traducció:traduccions|lloguers:lloguer|penalitzacions:penalització|nòmines:nòmina|certificats:certificat|embalatges:embalatge',
  ).map((x) => x.split(':') as [string, string]),
  es: list(
    'devoluciones:devolución|inspecciones:inspección|contrataciones:contratación|formación:formaciones|garantías:garantía|reclamaciones:reclamación|viajes:viaje|vacaciones:vacación|subvenciones:subvención|reparaciones:reparación|adquisición:adquisiciones|evaluaciones:evaluación|gastos:gasto|anticipos:anticipo|horarios:horario|teletrabajo:teletrabajos|inventarios:inventario|transporte:transportes|seguros:seguro|descuentos:descuento|proveedores:proveedor|incidencias:incidencia|vehículos:vehículo|contraseñas:contraseña|despidos:despido|instalaciones:instalación|residuos:residuo|pedidos:pedido|permisos:permiso|archivos:archivo|visitas:visita|donaciones:donación|auditorías:auditoría|uniformes:uniforme|traducciones:traducción|alquileres:alquiler|penalizaciones:penalización|nóminas:nómina|certificados:certificado|embalajes:embalaje',
  ).map((x) => x.split(':') as [string, string]),
  en: list(
    'refunds:refund|inspections:inspection|hiring:hire|training:trained|warranties:warranty|complaints:complaint|travel:travelling|holidays:holiday|grants:grant|repairs:repaired|purchases:purchasing|evaluations:evaluation|expenses:expense|advances:advance|schedules:scheduling|remote work:remote working|inventories:inventory|shipping:shipped|insurance:insurances|discounts:discount|suppliers:supplier|incidents:incident|vehicles:vehicle|passwords:password|dismissals:dismissal|installations:installation|waste:wasted|orders:order|permits:permit|archives:archiving|visits:visit|donations:donation|audits:auditing|uniforms:uniform|translations:translation|rentals:rental|penalties:penalty|payrolls:payroll|certificates:certificate|packaging:packages',
  ).map((x) => x.split(':') as [string, string]),
}
const DEPTS: Record<Lang, string[]> = {
  ca: list(
    'magatzem|compres|vendes|recursos humans|manteniment|màrqueting|finances|logística|qualitat|informàtica|recepció|producció',
  ),
  es: list(
    'almacén|compras|ventas|recursos humanos|mantenimiento|marketing|finanzas|logística|calidad|informática|recepción|producción',
  ),
  en: list(
    'warehouse|purchasing|sales|human resources|maintenance|marketing|finance|logistics|quality|IT|reception|production',
  ),
}
const NUMBERS = ['1', '2', '3', '4', '5', '6', '7', '7 bis', '8', '9', '10', '11']
// The sections of a policy: its title, what it says, and how somebody asks for it.
const SECTIONS: Record<Lang, [string, string, string][]> = {
  ca: [
    ['Objecte', 'Aquesta política fixa com es gestionen {t} al departament de {d} del centre de {s}.', 'de què tracta la política de {f} de {d} a {s}'],
    ['Àmbit', 'S’aplica a tot el personal de {d} que treballa a {s}, també als contractes temporals.', 'a qui s’aplica la política de {f} de {d} a {s}'],
    ['Terminis', 'El termini màxim és de {n} dies hàbils des que es rep la sol·licitud.', 'quin termini hi ha per a {f} al departament de {d} de {s}'],
    ['Aprovació', 'Cada cas l’aprova la persona responsable i, per sobre de {m} euros, també la direcció.', 'qui ha d’aprovar {f} a {d} del centre de {s}'],
    ['Documentació', 'Cal adjuntar el formulari signat i una còpia del comprovant original.', 'quins documents calen per a {f} de {d} a {s}'],
    ['Imports', 'L’import màxim per persona i any és de {m} euros, impostos inclosos.', 'quin import màxim tenen {f} de {d} a {s}'],
    ['Excepcions', 'Només la gerència pot autoritzar una excepció, sempre per escrit i amb motiu.', 'quines excepcions hi ha en {f} de {d} a {s}'],
    ['Urgències', 'En cas d’urgència es pot actuar abans i regularitzar-ho en {n} dies.', 'què fem en una urgència amb {f} de {d} a {s}'],
    ['Seguiment', 'Cada trimestre es revisa el registre i s’informa el comitè.', 'cada quan es revisen {f} de {d} a {s}'],
    ['Responsables', 'La coordinació correspon a la persona encarregada del departament.', 'qui coordina {f} de {d} a {s}'],
    ['Incompliments', 'Un incompliment greu es comunica a recursos humans i pot comportar una amonestació.', 'què passa si s’incompleix la política de {f} de {d} a {s}'],
    ['Vigència', 'Entra en vigor l’endemà de publicar-se i es revisa al cap de {n} mesos.', 'quan entra en vigor la política de {f} de {d} a {s}'],
  ],
  es: [
    ['Objeto', 'Esta política fija cómo se gestionan {t} en el departamento de {d} del centro de {s}.', 'de qué trata la política de {f} de {d} en {s}'],
    ['Ámbito', 'Se aplica a todo el personal de {d} que trabaja en {s}, también a los contratos temporales.', 'a quién se aplica la política de {f} de {d} en {s}'],
    ['Plazos', 'El plazo máximo es de {n} días hábiles desde que se recibe la solicitud.', 'qué plazo hay para {f} en el departamento de {d} de {s}'],
    ['Aprobación', 'Cada caso lo aprueba la persona responsable y, por encima de {m} euros, también la dirección.', 'quién tiene que aprobar {f} en {d} del centro de {s}'],
    ['Documentación', 'Hay que adjuntar el formulario firmado y una copia del comprobante original.', 'qué documentos hacen falta para {f} de {d} en {s}'],
    ['Importes', 'El importe máximo por persona y año es de {m} euros, impuestos incluidos.', 'qué importe máximo tienen {f} de {d} en {s}'],
    ['Excepciones', 'Solo la gerencia puede autorizar una excepción, siempre por escrito y con motivo.', 'qué excepciones hay en {f} de {d} en {s}'],
    ['Urgencias', 'En caso de urgencia se puede actuar antes y regularizarlo en {n} días.', 'qué hacemos en una urgencia con {f} de {d} en {s}'],
    ['Seguimiento', 'Cada trimestre se revisa el registro y se informa al comité.', 'cada cuánto se revisan {f} de {d} en {s}'],
    ['Responsables', 'La coordinación corresponde a la persona encargada del departamento.', 'quién coordina {f} de {d} en {s}'],
    ['Incumplimientos', 'Un incumplimiento grave se comunica a recursos humanos y puede suponer una amonestación.', 'qué pasa si se incumple la política de {f} de {d} en {s}'],
    ['Vigencia', 'Entra en vigor el día siguiente de publicarse y se revisa a los {n} meses.', 'cuándo entra en vigor la política de {f} de {d} en {s}'],
  ],
  en: [
    ['Purpose', 'This policy sets how {t} are handled in the {d} department of the {s} site.', 'what is the {f} policy of {d} at {s} about'],
    ['Scope', 'It applies to everyone in {d} who works at {s}, temporary contracts included.', 'who does the {f} policy of {d} at {s} apply to'],
    ['Deadlines', 'The deadline is {n} working days from the day the request is received.', 'what is the deadline for {f} in the {d} department at {s}'],
    ['Approval', 'Each case is approved by the person in charge and, above {m} euros, by the management too.', 'who has to approve {f} in {d} at the {s} site'],
    ['Paperwork', 'Attach the signed form and a copy of the original receipt.', 'which paperwork is needed for {f} of {d} at {s}'],
    ['Amounts', 'The highest amount per person and year is {m} euros, taxes included.', 'what is the highest amount for {f} of {d} at {s}'],
    ['Exceptions', 'Only the management may allow an exception, always in writing and with a reason.', 'which exceptions are there for {f} of {d} at {s}'],
    ['Emergencies', 'In an emergency it is possible to act first and put it in order within {n} days.', 'what do we do in an emergency with {f} of {d} at {s}'],
    ['Follow-up', 'The register is reviewed every quarter and the committee is told.', 'how often are {f} of {d} at {s} reviewed'],
    ['People in charge', 'Coordination belongs to the person who runs the department.', 'who coordinates {f} of {d} at {s}'],
    ['Breaches', 'A serious breach is reported to human resources and may lead to a warning.', 'what happens when the {f} policy of {d} at {s} is breached'],
    ['Validity', 'It comes into force the day after it is published and is reviewed after {n} months.', 'when does the {f} policy of {d} at {s} come into force'],
  ],
}
// What any page may say besides its own subject.
const FILL: Record<Lang, string[]> = {
  ca: list(
    'El departament de {d} guarda una còpia del document durant {n} anys.|La sol·licitud es fa amb el formulari de la intranet i es confirma per correu.|Qualsevol canvi s’ha de comunicar a la persona responsable abans de final de mes.|El proveïdor {p} ha de lliurar la documentació en el termini acordat.|Si falta alguna dada, la petició es retorna i el termini torna a començar.|La direcció del centre de {s} pot demanar un informe en qualsevol moment.|Els imports es revisen cada any segons el pressupost aprovat.|Vegeu també l’apartat {k} de la política {r}.|El comitè es reuneix el primer dimarts de cada mes amb els responsables de {d}.|Les factures es paguen a {n} dies un cop validades per finances.|El personal nou rep una sessió informativa durant la primera setmana.|Les dades personals es tracten només per a la gestió de {t}.|Els equips de {s} comparteixen el mateix calendari de treball.|Cal conservar el comprovant original i enviar-ne una còpia a finances.',
  ),
  es: list(
    'El departamento de {d} guarda una copia del documento durante {n} años.|La solicitud se hace con el formulario de la intranet y se confirma por correo.|Cualquier cambio se comunica a la persona responsable antes de final de mes.|El proveedor {p} tiene que entregar la documentación en el plazo acordado.|Si falta algún dato, la petición se devuelve y el plazo vuelve a empezar.|La dirección del centro de {s} puede pedir un informe en cualquier momento.|Los importes se revisan cada año según el presupuesto aprobado.|Véase también el apartado {k} de la política {r}.|El comité se reúne el primer martes de cada mes con los responsables de {d}.|Las facturas se pagan a {n} días una vez validadas por finanzas.|El personal nuevo recibe una sesión informativa durante la primera semana.|Los datos personales se tratan solo para la gestión de {t}.|Los equipos de {s} comparten el mismo calendario de trabajo.|Hay que conservar el comprobante original y enviar una copia a finanzas.',
  ),
  en: list(
    'The {d} department keeps a copy of the document for {n} years.|Requests are made with the form on the intranet and confirmed by mail.|Any change is told to the person in charge before the end of the month.|The supplier {p} has to deliver the paperwork within the agreed deadline.|If something is missing, the request is returned and the deadline starts again.|The management of the {s} site may ask for a report at any time.|Amounts are reviewed every year against the approved budget.|See also section {k} of policy {r}.|The committee meets on the first Tuesday of every month with the people in charge of {d}.|Invoices are paid {n} days after finance validates them.|New staff get an information session during their first week.|Personal data is used only to handle {t}.|The teams at {s} share the same work calendar.|Keep the original receipt and send a copy to finance.',
  ),
}
const L: Record<Lang, Record<string, string>> = {
  ca: { policy: 'Política {r} de {t}', section: 'Apartat', of: '{d} de {s}', contract: 'Contracte {r} amb {p}', invoice: 'Factura {i} de {p}', concept: 'Concepte: {t} per a {d} de {s}. Import total: {m} euros. Venciment a {n} dies.', ticket: '{i}: {x} a {d}', release: '{o} {v}', changes: 'Canvis de la versió {v} de {o}: {x}, i millores en {t}.', minutes: 'Acta del comitè de {d} de {s}, {y}', agreed: 'S’acorda revisar {t} abans de la propera reunió i encarregar-ho a {p}.', clause: 'Clàusula {k}. {p} presta els serveis de {t} al centre de {s} durant {n} mesos per {m} euros.' },
  es: { policy: 'Política {r} de {t}', section: 'Apartado', of: '{d} de {s}', contract: 'Contrato {r} con {p}', invoice: 'Factura {i} de {p}', concept: 'Concepto: {t} para {d} de {s}. Importe total: {m} euros. Vencimiento a {n} días.', ticket: '{i}: {x} en {d}', release: '{o} {v}', changes: 'Cambios de la versión {v} de {o}: {x}, y mejoras en {t}.', minutes: 'Acta del comité de {d} de {s}, {y}', agreed: 'Se acuerda revisar {t} antes de la próxima reunión y encargarlo a {p}.', clause: 'Cláusula {k}. {p} presta los servicios de {t} en el centro de {s} durante {n} meses por {m} euros.' },
  en: { policy: 'Policy {r} on {t}', section: 'Section', of: '{d}, {s}', contract: 'Contract {r} with {p}', invoice: 'Invoice {i} from {p}', concept: 'For: {t} for {d} at {s}. Total amount: {m} euros. Due in {n} days.', ticket: '{i}: {x} in {d}', release: '{o} {v}', changes: 'Changes in version {v} of {o}: {x}, and improvements in {t}.', minutes: 'Minutes of the {d} committee at {s}, {y}', agreed: 'It is agreed to review {t} before the next meeting and to give it to {p}.', clause: 'Clause {k}. {p} provides {t} services at the {s} site for {n} months for {m} euros.' },
}
const TROUBLES: Record<Lang, string[]> = {
  ca: list('no s’obre l’exportació|la pantalla queda en blanc|el correu no arriba|la impressora s’atura|es perd la sessió|l’informe surt duplicat|el lector no llegeix el codi|la còpia nocturna falla'),
  es: list('no se abre la exportación|la pantalla queda en blanco|el correo no llega|la impresora se para|se pierde la sesión|el informe sale duplicado|el lector no lee el código|la copia nocturna falla'),
  en: list('the export does not open|the screen stays blank|the mail does not arrive|the printer stops|the session is lost|the report comes out twice|the reader misses the code|the nightly copy fails'),
}

const fill = (s: string, v: Record<string, string | number>) =>
  s.replace(/\{(\w)\}/g, (_, k: string) => String(v[k] ?? ''))
const plain = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '')
const two = (n: number) => String(n).padStart(2, '0')

type Facts = Record<'t' | 'f' | 'd' | 's' | 'p' | 'm' | 'r' | 'k', string> & { n: number; lang: Lang }

function facts(kind: string, j: number): Facts {
  const lang = at(LANGS, j)
  const k = Math.floor(j / 3)
  const [t, f] = at(TOPICS[lang], k)
  return {
    lang,
    t,
    f,
    // Subject and site together never come twice in the policies of a language.
    d: at(DEPTS[lang], k + Math.floor(k / 40)),
    s: at(SITES, k * 7),
    p: pick(SUPPLIERS, kind, j, 'p'),
    m: `${1 + Math.floor(roll(kind, j, 'm') * 18)}.${String(Math.floor(roll(kind, j, 'mm') * 1000)).padStart(3, '0')},${two(Math.floor(roll(kind, j, 'c') * 100))}`,
    n: 5 + Math.floor(roll(kind, j, 'n') * 85),
    r: `${1 + Math.floor(j / 8)}/${2019 + (j % 8)}`,
    k: pick(NUMBERS, kind, j, 'k'),
  }
}

// Sentences around the page's own, about other subjects, sites and suppliers; one page in ten is long.
function around(kind: string, j: number, lang: Lang): string[] {
  const x = roll(kind, j, 'long')
  const n = x > 0.99 ? 120 : x > 0.9 ? 30 : 5 + Math.floor(roll(kind, j, 'len') * 6)
  return Array.from({ length: n }, (_, i) => {
    const o = facts('other', Math.floor(roll(kind, j, i, 'o') * 6000))
    const same = facts('other', LANGS.indexOf(lang) + 3 * Math.floor(roll(kind, j, i, 's') * 2000))
    return fill(pick(FILL[lang], kind, j, i), { ...same, r: o.r, k: o.k })
  })
}

const page = (address: string, type: string, title: string, body: string[], j: string): Page => ({
  address,
  type,
  title,
  summary: (body[0] ?? '').slice(0, 200),
  body: body.join('\n\n'),
  age: Math.floor(roll(address, j, 'age') * 2_000_000),
})

// Of twenty pages: twelve sections of policies, two contracts, two invoices, two tickets, one release, one minutes.
function policyPage(j: number): Page {
  const doc = Math.floor(j / 12)
  const s = j % 12
  const v = facts('policy', doc)
  const [name, says] = SECTIONS[v.lang][s] as [string, string, string]
  const t = L[v.lang]
  const no = NUMBERS[s] as string
  const title = `${t.section} ${no}. ${name} · ${fill(`${t.policy} · ${t.of}`, v)}`
  const [head, ...tail] = around('policy', j, v.lang)
  return page(
    `policies/p-${doc}/s-${s}`,
    'guide',
    title,
    [fill(says, v), `${no}.1. ${head}`, ...tail.map((x, i) => (i === 0 ? `${no}.2. ${x}` : x))],
    'policy',
  )
}
function contractPage(j: number): Page {
  const v = facts('contract', j)
  const t = L[v.lang]
  const more = around('contract', j, v.lang)
  return page(`contracts/c-${j}`, 'topic', fill(t.contract as string, v), [
    fill(t.clause as string, { ...v, k: '1' }),
    ...more.map((x, i) => `${2 + Math.floor(i / 3)}.${1 + (i % 3)}. ${x}`),
  ], 'contract')
}
const invoiceId = (j: number) => `INV-${2019 + (j % 8)}-${String(1 + Math.floor(j / 8)).padStart(4, '0')}`
function invoicePage(j: number): Page {
  const v = facts('invoice', j)
  const t = L[v.lang]
  return page(`invoices/i-${j}`, 'topic', fill(t.invoice as string, { ...v, i: invoiceId(j) }), [
    fill(t.concept as string, v),
    ...around('invoice', j, v.lang).slice(0, 6),
  ], 'invoice')
}
const ticketId = (j: number) => `TCK-${10_000 + j}`
function ticketPage(j: number): Page {
  const v = facts('ticket', j)
  const t = L[v.lang]
  const x = pick(TROUBLES[v.lang], 'trouble', j)
  const rare = j % 7 === 0 && j / 7 < RARE.length ? ` «${RARE[j / 7]}».` : ''
  return page(`tickets/t-${j}`, 'topic', fill(t.ticket as string, { ...v, i: ticketId(j), x }), [
    `${fill(`${x}. ${t.of}.`, v)}${rare} ${invoiceId(Math.floor(roll('ref', j) * 6000))}.`,
    ...around('ticket', j, v.lang),
  ], 'ticket')
}
const version = (j: number) => `v${Math.floor(j / 300)}.${Math.floor(j / 30) % 10}.${Math.floor(j / 10) % 3}`
function releasePage(j: number): Page {
  const v = facts('release', j)
  const t = L[v.lang]
  const o = at(PRODUCTS, j)
  const x = pick(TROUBLES[v.lang], 'fixed', j)
  return page(`releases/r-${j}`, 'topic', fill(t.release as string, { o, v: version(j) }), [
    fill(t.changes as string, { ...v, o, x, v: version(j) }),
    ...around('release', j, v.lang),
  ], 'release')
}
const day = (j: number) => `${2019 + (j % 8)}-${two(1 + (Math.floor(j / 8) % 12))}-${two(1 + (Math.floor(j / 96) % 28))}`
function minutesPage(j: number): Page {
  const v = facts('minutes', j)
  const t = L[v.lang]
  return page(`minutes/m-${j}`, 'topic', fill(t.minutes as string, { ...v, y: day(j) }), [
    fill(t.agreed as string, v),
    ...around('minutes', j, v.lang),
  ], 'minutes')
}

export function corpusPage(i: number): Page {
  const block = Math.floor(i / 20)
  const n = i % 20
  if (n < 12) return policyPage(block * 12 + n)
  if (n < 14) return contractPage(block * 2 + n - 12)
  if (n < 16) return invoicePage(block * 2 + n - 14)
  if (n < 18) return ticketPage(block * 2 + n - 16)
  return n === 18 ? releasePage(block) : minutesPage(block)
}

// The searches, each with the page it is for. All of them look for pages among the first SLICE.
export const SLICE = 3000
export function searches(): Search[] {
  const out: Search[] = []
  const add = (group: Group, q: string, expected: string) => out.push({ group, q, expected })
  // Policies by block (one each), so the subjects, sites and languages change from one search to the next.
  const policy = (block: number, s: number) => {
    const v = facts('policy', block)
    return { v, expected: `policies/p-${block}/s-${s}`, asked: fill((SECTIONS[v.lang][s] as string[])[2] as string, v) }
  }
  const NAMES = { ca: 'política', es: 'política', en: 'policy' }
  for (let i = 0; i < 40; i++) {
    const s = (i * 5) % 12
    // By number: a section of a policy, a contract, an invoice, a ticket, a release, the minutes of a day.
    const p = policy(3 + i * 3 + (i % 3), s)
    const no = NUMBERS[s] as string
    const word = (L[p.v.lang].section as string).toLowerCase()
    const c = facts('contract', 5 + i * 7)
    const j = 3 + i * 7
    const byNumber: [string, string][] = [
      [`${word} ${no} ${NAMES[p.v.lang]} ${p.v.r}`, p.expected],
      [`${(L[c.lang].contract as string).split(' ')[0]} ${c.r}`, `contracts/c-${5 + i * 7}`],
      [invoiceId(j), `invoices/i-${j}`],
      [ticketId(j).toLowerCase(), `tickets/t-${j}`],
      [`${at(PRODUCTS, j % 150)} ${version(j % 150)}`, `releases/r-${j % 150}`],
      [`${word} ${no}.1 ${NAMES[p.v.lang]} ${p.v.r.replace('/', ' ')}`, p.expected],
      [`${(L[c.lang].invoice as string).split(' ')[0]} ${invoiceId(j).replaceAll('-', ' ')}`, `invoices/i-${j}`],
      [`${facts('minutes', j % 150).d} ${day(j % 150)}`, `minutes/m-${j % 150}`],
    ]
    const [q, expected] = at(byNumber, i)
    add('number', q, expected)
    // By another form of the words of the title, with the site and the department.
    const f = policy(10 + i * 3 + (i % 2), (i * 7) % 12)
    const sect = (SECTIONS[f.v.lang][(i * 7) % 12] as string[])[0] as string
    add('form', `${sect.toLowerCase()} ${f.v.f} ${f.v.d} ${f.v.s}`, f.expected)
    // By a rare word among common ones.
    const rare = i % RARE.length
    const r = facts('ticket', rare * 7)
    const common = fill(at(FILL[r.lang], i * 3), { ...r, r: '', k: '' }).split(' ').slice(0, 7).join(' ')
    add('rare', i % 2 ? `${common} ${RARE[rare]}` : `${RARE[rare]} ${r.d} ${common}`, `tickets/t-${rare * 7}`)
    // By title, as it is, or most of it.
    const ti = policy(20 + i * 3 + (i % 3), (i * 11) % 12)
    const whole = corpusPage((20 + i * 3 + (i % 3)) * 20 + ((i * 11) % 12)).title
    add('title', i % 2 ? whole : whole.replace(/^.*?\. /, ''), ti.expected)
    // A question, as somebody asks it.
    const qu = policy(1 + i * 3 + (i % 3), (i * 7 + 2) % 12)
    add('question', qu.asked, qu.expected)
    // Without accents: Catalan and Spanish only.
    const pl = policy(6 + i * 3 + (i % 2), (i * 5 + 3) % 12)
    add('plain', plain(i % 2 ? pl.asked : `${pl.v.f} ${pl.v.d} ${pl.v.s} ${(SECTIONS[pl.v.lang][(i * 5 + 3) % 12] as string[])[0]}`).toLowerCase(), pl.expected)
    // Long: what somebody says around the question goes in too.
    const lo = policy(2 + i * 3 + (i % 3), (i * 11 + 5) % 12)
    const talk = [0, 1, 2].map((x) => fill(at(FILL[lo.v.lang], i + x * 5), { ...lo.v, p: pick(SUPPLIERS, 'talk', i, x), r: lo.v.r }))
    add('long', `${talk.slice(0, 2).join(' ')} ${lo.asked}? ${talk[2]}`, lo.expected)
  }
  return out
}

// Other sets, one for each seed, of the two ways people ask, to confirm on searches nothing was adjusted with: other pages,
// other words around the question, which comes first, last or between, with its question mark or without.
const OPENERS: Record<Lang, string[]> = {
  ca: list('Hola,|Bon dia, tinc un dubte:|Necessito saber|M’han demanat|Estic preparant un informe i no sé|Em pots dir'),
  es: list('Hola,|Buenos días, tengo una duda:|Necesito saber|Me han pedido|Estoy preparando un informe y no sé|Me puedes decir'),
  en: list('Hi,|Good morning, a quick one:|I need to know|I was asked|I am writing a report and I am not sure|Can you tell me'),
}
export function otherSearches(seed = 'other set'): Search[] {
  return Array.from({ length: 240 }, (_, i) => {
    const by = (x: string) => roll(seed, i, x)
    const block = Math.floor(by('block') * (SLICE / 20))
    const s = Math.floor(by('section') * 12)
    const v = facts('policy', block)
    const asked = fill((SECTIONS[v.lang][s] as string[])[2] as string, v)
    const expected = `policies/p-${block}/s-${s}`
    const whole = `${pick(OPENERS[v.lang], seed, 'opener', i)} ${asked}${by('mark') < 0.5 ? '?' : '.'}`
    if (i % 2) return { group: 'question', q: whole, expected }
    const talk = Array.from({ length: 1 + Math.floor(by('talk') * 3) }, (_, x) =>
      fill(pick(FILL[v.lang], seed, 'talk', i, x), { ...v, p: pick(SUPPLIERS, seed, 'supplier', i, x) }),
    )
    talk.splice(Math.floor(by('place') * (talk.length + 1)), 0, whole)
    return { group: 'long', q: talk.join(' '), expected }
  })
}
