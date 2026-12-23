// Texts as long as the wiki takes (100 000 characters) of signs that are read as several words each: read in every way,
// they go over what PostgreSQL keeps of a text for searching.
const ideograph = (i: number) => String.fromCodePoint(0x4e00 + (i % 20_000))
const fill = (piece: (i: number) => string, max = 99_999) => {
  let out = ''
  for (let i = 0; ; i++) {
    const next = piece(i)
    if (out.length + next.length > max) return out
    out += next
  }
}
export const HEAVY = [
  fill((i) => `㌖${ideograph(i)} `),
  fill((i) => `㌖${ideograph(i)}${ideograph(i * 7 + 3)} `),
  fill((i) => `㋿ç${ideograph(i)} ﷺ${ideograph(i)} `),
  fill((i) => `ﬃ${i.toString(36)}½ ㎢${i}a -${i} `),
  fill((i) => `${ideograph(i)} `),
  fill((i) => String.fromCodePoint(0x20000 + (i % 40_000)) + ' '),
]

// Two forms of the same word that a search must take as one (spec rsc-brain-search-at-scale, CA3). The Catalan pairs are
// everyday words; the Spanish and English ones were already found by v0.11.0 and must go on being found.
const pairs = (s: string) => s.split(' ').map((x) => x.split('/') as [string, string])

export const CATALAN = pairs(
  'sanció/sancions infracció/infraccions llei/lleis pròrroga/pròrrogues contracte/contractes treballador/treballadors empresa/empreses factura/factures reunió/reunions decisió/decisions pressupost/pressupostos proveïdor/proveïdors servei/serveis pagament/pagaments termini/terminis imatge/imatges pàgina/pàgines política/polítiques botiga/botigues preu/preus mes/mesos país/països camió/camions jardí/jardins amic/amiga pregunta/preguntes assegurança/assegurances col·lecció/col·leccions aprovar/aprovat incidència/incidències',
)
export const SPANISH = pairs(
  'sanción/sanciones contrato/contratos factura/facturas reunión/reuniones trabajador/trabajadoras empresa/empresas plazo/plazos retener/retenemos claro/claras aprobar/aprobado política/políticas imagen/imágenes proveedor/proveedores servicio/servicios pago/pagos',
)
export const ENGLISH = pairs(
  'contract/contracts invoice/invoices meeting/meetings policy/policies approve/approved supplier/suppliers company/companies payment/payments voice/voices review/reviewing deadline/deadlines service/services release/released decision/decisions page/pages',
)
