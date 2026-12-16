import { OpportunityRepository } from '@/lib/repositories/supabase/OpportunityRepository'

// ---------------------------------------------------------------------------
// Supabase mock — a chainable query builder that records every call
// ---------------------------------------------------------------------------

type Call = [method: string, ...args: unknown[]]

const calls: Call[] = []
let rows: Record<string, unknown>[] = []

function makeBuilder() {
  const builder: Record<string, unknown> = {
    then: (resolve: (v: unknown) => unknown) => resolve({ data: rows, error: null }),
  }
  for (const method of ['select', 'eq', 'in', 'gte', 'lt', 'is', 'or', 'ilike', 'order']) {
    builder[method] = (...args: unknown[]) => {
      calls.push([method, ...args])
      return builder
    }
  }
  return builder
}

// The builder is thenable, so createClient must not resolve to it directly.
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ from: () => makeBuilder() }),
}))

const callsTo = (method: string) => calls.filter(c => c[0] === method).map(c => c.slice(1))

beforeEach(() => {
  calls.length = 0
  rows = []
})

// ---------------------------------------------------------------------------
// findAll() — search
// ---------------------------------------------------------------------------

describe('OpportunityRepository.findAll() — search', () => {
  it('does not embed the match relations nor add search filters without a term', async () => {
    await new OpportunityRepository().findAll({ stage: 'contactado' })

    const [select] = callsTo('select')[0] as [string]
    expect(select).not.toContain('company_match')
    expect(callsTo('ilike')).toEqual([])
    expect(callsTo('or')).toEqual([])
  })

  it('matches opportunity name, company name and contact name', async () => {
    await new OpportunityRepository().findAll({ search: 'acme' })

    const [select] = callsTo('select')[0] as [string]
    expect(select).toContain('company_match:companies(id)')
    expect(select).toContain('contact_match:contacts(id)')
    expect(callsTo('ilike')).toEqual([['company_match.nombre_busqueda', '%acme%']])
    expect(callsTo('or')).toEqual([
      ['nombre_busqueda.ilike.%acme%,apellido_busqueda.ilike.%acme%', { referencedTable: 'contact_match' }],
      ['nombre_busqueda.ilike.%acme%,company_match.not.is.null,contact_match.not.is.null'],
    ])
  })

  it('removes accents and lowercases the term to match the *_busqueda computed fields', async () => {
    await new OpportunityRepository().findAll({ search: 'Cotización PEÑA Müller' })

    expect(callsTo('ilike')).toEqual([['company_match.nombre_busqueda', '%cotizacion pena muller%']])
  })

  it('matches a contact full name split across nombre and apellido', async () => {
    await new OpportunityRepository().findAll({ search: 'Ana López García' })

    expect(callsTo('or')[0]).toEqual([
      'nombre_busqueda.ilike.%ana lopez garcia%,apellido_busqueda.ilike.%ana lopez garcia%,'
        + 'and(nombre_busqueda.ilike.%ana%,apellido_busqueda.ilike.%lopez garcia%)',
      { referencedTable: 'contact_match' },
    ])
  })

  it('strips characters that PostgREST treats as filter delimiters', async () => {
    await new OpportunityRepository().findAll({ search: 'a,b(c)' })

    expect(callsTo('ilike')).toEqual([['company_match.nombre_busqueda', '%a b c%']])
  })

  it('skips the search when only delimiters were typed', async () => {
    await new OpportunityRepository().findAll({ search: ',()' })

    expect(callsTo('ilike')).toEqual([])
    expect(callsTo('or')).toEqual([])
  })

  it('combines the search with the existing filters', async () => {
    await new OpportunityRepository().findAll({
      search: 'acme', ownerId: 'u1', businessUnit: 'cotizia', stage: 'seguimiento', stale: true,
    })

    expect(callsTo('eq')).toEqual([
      ['owner_id', 'u1'],
      ['business_unit', 'cotizia'],
      ['etapa', 'seguimiento'],
      ['stale', true],
    ])
    expect(callsTo('or')).toHaveLength(2)
  })

  it('removes the helper match relations from the returned rows', async () => {
    rows = [{ id: 'opp-1', nombre: 'Acme', company_match: { id: 'c1' }, contact_match: null }]

    const result = await new OpportunityRepository().findAll({ search: 'acme' })

    expect(result).toEqual([{ id: 'opp-1', nombre: 'Acme' }])
  })
})
