import { createClient } from '@/lib/supabase/server'
import type {
  IOpportunityRepository,
  OpportunityRow,
  OpportunityWithRelations,
  OpportunityFilters,
  DashboardStats,
  ExecutiveDashboard,
  SalesByUnit,
  PipelineByOwner,
  ForecastByStage,
} from '@/lib/repositories/interfaces/IOpportunityRepository'
import type { BusinessUnit, OpportunityStage } from '@/lib/validations/opportunity'
import type { CreateOpportunityInput, UpdateOpportunityInput } from '@/lib/validations/opportunity'
import type { Database } from '@/lib/types/database'
import { businessMonthStartISO } from '@/lib/utils/date'

type OppInsert = Database['public']['Tables']['opportunities']['Insert']
type OppUpdate = Database['public']['Tables']['opportunities']['Update']

// Zod infers undefined for optional fields; Supabase Insert/Update expect null | undefined.
// This cast is the boundary between the validation layer and the persistence layer.
const toInsert = (d: CreateOpportunityInput): OppInsert => d as unknown as OppInsert
const toUpdate = (d: UpdateOpportunityInput): OppUpdate => d as unknown as OppUpdate

const WITH_RELATIONS = '*, company:companies(nombre), contact:contacts(nombre, apellido, email, telefono), owner:profiles!owner_id(full_name), closer:profiles!closed_by(full_name)'

// Búsqueda: se embebe empresa y contacto una segunda vez, filtrados por el término. PostgREST deja
// el embebido en null si no coincide, así que `or(..., company_match.not.is.null)` filtra al padre
// sin tocar `company`/`contact`, que siguen viniendo completos.
// Se filtra por los campos calculados *_busqueda (sin acentos, en minúsculas; migración
// 20261216120000), así que el término se normaliza igual en `toSearchTerm`.
const SEARCH_MATCHES = 'company_match:companies(id), contact_match:contacts(id)'
type SearchMatches = { company_match?: { id: string } | null; contact_match?: { id: string } | null }

// .or() parses commas/parens as filter delimiters — strip them from user input.
const toSearchTerm = (search: string) =>
  search
    .normalize('NFD').replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[,()]/g, ' ').replace(/\s+/g, ' ').trim()

// Etapas cerradas — excluidas del pipeline abierto (forecast, totales, conteos).
const CLOSED_STAGES: OpportunityStage[] = ['ganado', 'perdido', 'sin_respuesta']

export class OpportunityRepository implements IOpportunityRepository {
  async findById(id: string): Promise<OpportunityWithRelations | null> {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('opportunities')
      .select(WITH_RELATIONS)
      .eq('id', id)
      .maybeSingle()

    if (error) throw error
    return data as OpportunityWithRelations | null
  }

  async findAll(filters: OpportunityFilters = {}): Promise<OpportunityWithRelations[]> {
    const supabase = await createClient()
    const term = filters.search && toSearchTerm(filters.search)
    // string: el parser de select no tipa la unión; el resultado se castea abajo.
    const columns: string = term ? `${WITH_RELATIONS}, ${SEARCH_MATCHES}` : WITH_RELATIONS
    let query = supabase.from('opportunities').select(columns)

    if (term) {
      const like = `%${term}%`
      const [first, ...rest] = term.split(' ')
      const fullName = rest.length
        ? `,and(nombre_busqueda.ilike.%${first}%,apellido_busqueda.ilike.%${rest.join(' ')}%)`
        : ''
      query = query
        .ilike('company_match.nombre_busqueda', like)
        .or(`nombre_busqueda.ilike.${like},apellido_busqueda.ilike.${like}${fullName}`, { referencedTable: 'contact_match' })
        .or(`nombre_busqueda.ilike.${like},company_match.not.is.null,contact_match.not.is.null`)
    }

    if (filters.ownerId)      query = query.eq('owner_id', filters.ownerId)
    if (filters.sellerId)     query = query.eq('seller_id', filters.sellerId)
    if (filters.businessUnit) query = query.eq('business_unit', filters.businessUnit)
    if (filters.stage)        query = query.eq('etapa', filters.stage)
    if (filters.stale !== undefined) query = query.eq('stale', filters.stale)
    if (filters.stages)              query = query.in('etapa', filters.stages)
    if (filters.createdFrom)         query = query.gte('created_at', filters.createdFrom)
    if (filters.createdBefore)       query = query.lt('created_at', filters.createdBefore)
    if (filters.includeOpen && (filters.closedFrom || filters.closedBefore)) {
      const range = [
        filters.closedFrom   && `closed_at.gte.${filters.closedFrom}`,
        filters.closedBefore && `closed_at.lt.${filters.closedBefore}`,
      ].filter(Boolean).join(',')
      query = query.or(`closed_at.is.null,and(${range})`)
    } else {
      if (filters.closedFrom)        query = query.gte('closed_at', filters.closedFrom)
      if (filters.closedBefore)      query = query.lt('closed_at', filters.closedBefore)
    }
    if (filters.nextActivityMissing) query = query.is('next_activity_at', null)
    if (filters.nextActivityBefore)  query = query.lt('next_activity_at', filters.nextActivityBefore)

    query = query.order('updated_at', { ascending: false })

    const { data, error } = await query
    if (error) throw error
    // Los embebidos de búsqueda solo sirven para filtrar: no salen del repositorio.
    const opps = (data ?? []) as unknown as (OpportunityWithRelations & SearchMatches)[]
    return opps.map(({ company_match: _company, contact_match: _contact, ...opp }) => opp)
  }

  async findStale(): Promise<OpportunityWithRelations[]> {
    return this.findAll({ stale: true })
  }

  async getDashboardStats(): Promise<DashboardStats> {
    const supabase = await createClient()

    const [oppsResult, activitiesResult] = await Promise.all([
      supabase.from('opportunities').select('*'),
      supabase.from('activities').select('*'),
    ])

    if (oppsResult.error)        throw oppsResult.error
    if (activitiesResult.error)  throw activitiesResult.error

    const opps  = oppsResult.data  ?? []
    const acts  = activitiesResult.data ?? []
    const now   = new Date()
    const monthStart = businessMonthStartISO(now)

    const openOpps = opps.filter(o => !CLOSED_STAGES.includes(o.etapa as OpportunityStage))

    const stats: DashboardStats = {
      openCount:        openOpps.length,
      wonCount:         opps.filter(o => o.etapa === 'ganado').length,
      lostCount:        opps.filter(o => o.etapa === 'perdido').length,
      staleCount:       opps.filter(o => o.stale).length,

      totalPipeline:    openOpps.reduce((s, o) => s + Number(o.monto_estimado_mxn), 0),

      wonThisMonth:     opps
        .filter(o => o.etapa === 'ganado' && o.closed_at !== null && o.closed_at >= monthStart)
        .reduce((s, o) => s + Number(o.monto_final_mxn ?? 0), 0),

      weightedForecast: openOpps.reduce(
        (s, o) => s + Number(o.monto_estimado_mxn) * (o.probabilidad / 100),
        0
      ),

      pendingActivities: acts.filter(a => a.estatus === 'pendiente').length,
      overdueActivities: acts.filter(
        a => a.estatus === 'pendiente' && new Date(a.fecha) < now
      ).length,
    }

    return stats
  }

  async getExecutiveDashboard(): Promise<ExecutiveDashboard> {
    const supabase = await createClient()

    const [oppsResult, profilesResult] = await Promise.all([
      supabase.from('opportunities').select('etapa, business_unit, moneda, monto_estimado, monto_estimado_mxn, monto_final_mxn, probabilidad, owner_id, created_at, closed_at'),
      supabase.from('profiles').select('id, full_name'),
    ])

    if (oppsResult.error)    throw oppsResult.error
    if (profilesResult.error) throw profilesResult.error

    const opps     = oppsResult.data    ?? []
    const profiles = profilesResult.data ?? []
    const profileMap = new Map(profiles.map(p => [p.id, p.full_name]))

    const now            = new Date()
    const monthStart     = businessMonthStartISO(now)
    const lastMonthStart = businessMonthStartISO(now, -1)

    const wonOpps  = opps.filter(o => o.etapa === 'ganado')
    const openOpps = opps.filter(o => !CLOSED_STAGES.includes(o.etapa as OpportunityStage))

    // KPIs
    // Fecha de venta = closed_at (antes updated_at, que se movía con cualquier edición).
    const wonThisMonth  = wonOpps.filter(o => o.closed_at !== null && o.closed_at >= monthStart).reduce((s, o) => s + Number(o.monto_final_mxn ?? 0), 0)
    const wonLastMonth  = wonOpps.filter(o => o.closed_at !== null && o.closed_at >= lastMonthStart && o.closed_at < monthStart).reduce((s, o) => s + Number(o.monto_final_mxn ?? 0), 0)
    const pipelineTotal = openOpps.reduce((s, o) => s + Number(o.monto_estimado_mxn ?? 0), 0)
    const pipelineTotalUSD = openOpps
      .filter(o => o.moneda === 'USD')
      .reduce((s, o) => s + Number(o.monto_estimado ?? 0), 0)
    const newThisMonth  = opps.filter(o => o.created_at >= monthStart).length

    // Sales by business unit (only won)
    const unitMap = new Map<BusinessUnit, number>()
    for (const o of wonOpps) {
      const unit = o.business_unit as BusinessUnit
      unitMap.set(unit, (unitMap.get(unit) ?? 0) + Number(o.monto_final_mxn ?? 0))
    }
    const salesByUnit: SalesByUnit[] = Array.from(unitMap.entries())
      .map(([unit, amount]) => ({ unit, amount }))
      .filter(x => x.amount > 0)
      .sort((a, b) => b.amount - a.amount)

    // Pipeline by owner (weighted, open opps only)
    const ownerMap = new Map<string, { amount: number; count: number; name: string }>()
    for (const o of openOpps) {
      const name    = profileMap.get(o.owner_id) ?? o.owner_id
      const weighted = Number(o.monto_estimado_mxn ?? 0) * ((o.probabilidad ?? 0) / 100)
      const prev    = ownerMap.get(o.owner_id) ?? { amount: 0, count: 0, name }
      ownerMap.set(o.owner_id, { amount: prev.amount + weighted, count: prev.count + 1, name })
    }
    const pipelineByOwner: PipelineByOwner[] = Array.from(ownerMap.values())
      .map(v => ({ ownerName: v.name, amount: v.amount, count: v.count }))
      .sort((a, b) => b.amount - a.amount)

    // Forecast by stage (open opps grouped by etapa)
    const stageMap = new Map<OpportunityStage, { amount: number; weighted: number; count: number }>()
    for (const o of openOpps) {
      const stage    = o.etapa as OpportunityStage
      const amount   = Number(o.monto_estimado_mxn ?? 0)
      const weighted = amount * ((o.probabilidad ?? 0) / 100)
      const prev     = stageMap.get(stage) ?? { amount: 0, weighted: 0, count: 0 }
      stageMap.set(stage, { amount: prev.amount + amount, weighted: prev.weighted + weighted, count: prev.count + 1 })
    }

    const STAGE_ORDER: OpportunityStage[] = [
      'nuevo_lead', 'contactado', 'diagnostico', 'cotizacion_enviada',
      'seguimiento', 'negociacion',
    ]
    const forecastByStage: ForecastByStage[] = STAGE_ORDER
      .filter(s => stageMap.has(s))
      .map(stage => ({ stage, ...stageMap.get(stage)! }))

    return {
      kpis: { wonThisMonth, wonLastMonth, pipelineTotal, pipelineTotalUSD, opportunitiesOpen: openOpps.length, newThisMonth },
      salesByUnit,
      pipelineByOwner,
      forecastByStage,
    }
  }

  async create(data: CreateOpportunityInput): Promise<OpportunityRow> {
    const supabase = await createClient()
    const { data: created, error } = await supabase
      .from('opportunities')
      .insert(toInsert(data))
      .select()
      .single()

    if (error) throw error
    return created
  }

  async update(id: string, data: UpdateOpportunityInput): Promise<OpportunityRow> {
    const supabase = await createClient()
    const { data: updated, error } = await supabase
      .from('opportunities')
      .update(toUpdate(data))
      .eq('id', id)
      .select()
      .single()

    if (error) throw error
    return updated
  }

  async delete(id: string): Promise<void> {
    const supabase = await createClient()
    const { error } = await supabase
      .from('opportunities')
      .delete()
      .eq('id', id)

    if (error) throw error
  }
}
