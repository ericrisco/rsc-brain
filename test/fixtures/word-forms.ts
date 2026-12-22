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
