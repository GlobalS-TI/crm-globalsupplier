import type { IOpportunityRepository, OpportunityWithRelations, DashboardStats, OpportunityFilters, ExecutiveDashboard } from '@/lib/repositories/interfaces/IOpportunityRepository'
import type { StageTransitionInput } from '@/lib/validations/opportunity'
import { createOpportunitySchema, updateOpportunitySchema, stageTransitionSchema, opportunitySearchSchema } from '@/lib/validations/opportunity'

const CLOSED_STAGES = ['ganado', 'perdido', 'sin_respuesta'] as const

export class OpportunityService {
  constructor(private readonly repo: IOpportunityRepository) {}

  async getById(id: string): Promise<OpportunityWithRelations> {
    const opp = await this.repo.findById(id)
    if (!opp) throw new Error('Opportunity not found')
    return opp
  }

  async listPipeline(filters: OpportunityFilters = {}): Promise<OpportunityWithRelations[]> {
    const { search, ...rest } = filters
    const term = opportunitySearchSchema.parse(search)
    return this.repo.findAll(term ? { ...rest, search: term } : rest)
  }

  async listStale(): Promise<OpportunityWithRelations[]> {
    return this.repo.findStale()
  }

  async getDashboardStats(): Promise<DashboardStats> {
    return this.repo.getDashboardStats()
  }

  async getExecutiveDashboard(): Promise<ExecutiveDashboard> {
    return this.repo.getExecutiveDashboard()
  }

  async create(raw: unknown): Promise<OpportunityWithRelations> {
    const data = createOpportunitySchema.parse(raw)

    // Rule 2: ganado requires positive monto_final (Zod catches missing; service catches zero)
    if (data.etapa === 'ganado') {
      if (!data.monto_final || data.monto_final <= 0) {
        throw new Error('monto_final must be greater than 0 to mark an opportunity as ganado')
      }
    }

    const created = await this.repo.create(data)
    const full = await this.repo.findById(created.id)
    if (!full) throw new Error('Failed to retrieve created opportunity')
    return full
  }

  async update(id: string, raw: unknown): Promise<OpportunityWithRelations> {
    const existing = await this.getById(id)
    const data = updateOpportunitySchema.parse(raw)

    const nextStage = data.etapa ?? existing.etapa

    // Rule 7: leaving ganado for any other stage (perdido, sin_respuesta, or reopening to
    // an open stage) clears the stale monto_final, unless the caller supplies a fresh one
    // in the same request (e.g. re-marking as ganado is handled by the branch above).
    if (existing.etapa === 'ganado' && nextStage !== 'ganado' && data.monto_final === undefined) {
      data.monto_final = null
    }

    const nextMonto  = data.monto_final !== undefined ? data.monto_final : existing.monto_final
    const nextMoneda = data.moneda ?? existing.moneda

    // Rule 2: cannot save ganado without positive monto_final
    if (nextStage === 'ganado' && (!nextMonto || nextMonto <= 0)) {
      throw new Error('monto_final must be greater than 0 to mark an opportunity as ganado')
    }

    // Rule 3: cannot remove next_activity_at from an open opportunity
    const willBeOpen = !CLOSED_STAGES.includes(nextStage as typeof CLOSED_STAGES[number])
    if (willBeOpen && data.next_activity_at === null) {
      throw new Error('next_activity_at cannot be removed from an open opportunity')
    }

    // Rule 4: editing monto_final on a USD opportunity always requires a fresh tipo_cambio_final —
    // it is never carried over silently from the previous write. Does not apply when monto_final
    // is being cleared to null (Rule 7 or an explicit reopen) — there is nothing to convert.
    if (data.monto_final != null && nextMoneda === 'USD' && data.tipo_cambio_final === undefined) {
      throw new Error('tipo_cambio_final is required when editing monto_final on a USD opportunity')
    }

    // Rule 5: same discipline for monto_estimado
    if (data.monto_estimado !== undefined && nextMoneda === 'USD' && data.tipo_cambio_estimado === undefined) {
      throw new Error('tipo_cambio_estimado is required when editing monto_estimado on a USD opportunity')
    }

    // Rule 6: red de seguridad — la combinación FINAL de moneda + tipo_cambio_estimado/final
    // (existing + este request, sin importar qué campos cambiaron aquí) debe cumplir lo que
    // exige la DB (chk_opp_estimado_currency / chk_opp_final_currency). Rules 4/5 solo
    // disparan cuando se toca monto_estimado/monto_final directamente; esta regla cubre
    // además el caso de cambiar moneda sola (p.ej. MXN → USD sin tocar los montos en el
    // mismo request), para que el constraint nunca truene en crudo contra la DB.
    if (nextMoneda === 'MXN') {
      // La UI oculta los campos de tipo de cambio cuando la moneda es MXN — si la
      // oportunidad estaba en USD antes, nunca se debe arrastrar un valor viejo.
      data.tipo_cambio_estimado = null
      data.tipo_cambio_final    = null
    } else {
      const nextTipoCambioEstimado = data.tipo_cambio_estimado !== undefined
        ? data.tipo_cambio_estimado
        : existing.tipo_cambio_estimado
      if (!nextTipoCambioEstimado || nextTipoCambioEstimado <= 0) {
        throw new Error('tipo_cambio_estimado is required when moneda is USD')
      }

      const nextTipoCambioFinal = data.tipo_cambio_final !== undefined
        ? data.tipo_cambio_final
        : existing.tipo_cambio_final
      if (nextMonto && (!nextTipoCambioFinal || nextTipoCambioFinal <= 0)) {
        throw new Error('tipo_cambio_final is required when moneda is USD and monto_final is set')
      }
    }

    const updated = await this.repo.update(id, data)
    const full = await this.repo.findById(updated.id)
    if (!full) throw new Error('Failed to retrieve updated opportunity')
    return full
  }

  async moveToStage(id: string, raw: StageTransitionInput): Promise<OpportunityWithRelations> {
    const { etapa, monto_final, tipo_cambio_final, cotizacion_path, orden_compra_path } = stageTransitionSchema.parse(raw)
    return this.update(id, {
      etapa,
      ...(monto_final       !== undefined && { monto_final }),
      ...(tipo_cambio_final !== undefined && { tipo_cambio_final }),
      ...(cotizacion_path   !== undefined && { cotizacion_path }),
      ...(orden_compra_path !== undefined && { orden_compra_path }),
    })
  }

  async delete(id: string): Promise<void> {
    await this.getById(id) // verify existence and RLS access
    await this.repo.delete(id)
  }
}
