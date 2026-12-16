import { z } from 'zod'

// ----------------------------------------------------------------
// Enums (source of truth per ADR-004 — mirrors DB enums)
// ----------------------------------------------------------------
export const opportunityStageSchema = z.enum([
  'nuevo_lead', 'contactado', 'diagnostico', 'cotizacion_enviada',
  'seguimiento', 'negociacion', 'sin_respuesta', 'ganado', 'perdido',
])

export const leadSourceSchema = z.enum([
  'referido', 'meta', 'web', 'linkedin', 'llamada_en_frio', 'evento', 'alianza', 'otro',
])

export const businessUnitSchema = z.enum([
  'global_supplier_mty', 'cotizia', 'thunder_safety', 'thunder_led', 'got_fresh_breath',
  'gtx_systems', 'juno_promotional', 'fire_spot',
])

export const currencySchema = z.enum(['MXN', 'USD'])

// ----------------------------------------------------------------
// Create — business rules enforced here and in OpportunityService
// ----------------------------------------------------------------
const OPEN_STAGES = [
  'nuevo_lead', 'contactado', 'diagnostico',
  'cotizacion_enviada', 'seguimiento', 'negociacion',
] as const

// Base shape — used to derive updateOpportunitySchema (ZodObject needed for .omit/.partial)
const createOpportunityBase = z.object({
  nombre:               z.string().min(1).max(255),
  business_unit:        businessUnitSchema,
  fuente:               leadSourceSchema,
  owner_id:             z.string().uuid(),
  company_id:           z.string().uuid().optional(),
  contact_id:           z.string().uuid().optional(),
  etapa:                opportunityStageSchema.default('nuevo_lead'),
  moneda:               currencySchema.default('MXN'),
  monto_estimado:       z.number().min(0).default(0),
  monto_final:          z.number().min(0).optional(),
  tipo_cambio_estimado: z.number().positive().optional(),
  tipo_cambio_final:    z.number().positive().optional(),
  probabilidad:         z.number().int().min(0).max(100).default(0),
  fecha_cierre_estimada: z.string().date().optional(),
  next_activity_at:     z.preprocess(
    (v) => {
      if (typeof v !== 'string') return v
      // Normalize datetime-local format (no tz) → UTC ISO 8601
      if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(v)) {
        return v.length === 16 ? `${v}:00.000Z` : `${v}.000Z`
      }
      return v
    },
    z.string().datetime({ offset: true }),
  ).optional(),
  notas:                z.string().max(2000).optional(),
})

// Rule 3 enforced here (ADR-004): open stages require next_activity_at
export const createOpportunitySchema = createOpportunityBase.superRefine((d, ctx) => {
  if ((OPEN_STAGES as readonly string[]).includes(d.etapa) && !d.next_activity_at) {
    ctx.addIssue({
      code: 'custom',
      path: ['next_activity_at'],
      message: 'next_activity_at es requerido para etapas abiertas',
    })
  }

  // Divisa USD: el tipo de cambio se bloquea por separado para estimado y final
  if (d.moneda === 'USD' && d.tipo_cambio_estimado === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['tipo_cambio_estimado'],
      message: 'tipo_cambio_estimado es requerido cuando la moneda es USD',
    })
  }
  if (d.moneda === 'USD' && d.etapa === 'ganado' && d.tipo_cambio_final === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['tipo_cambio_final'],
      message: 'tipo_cambio_final es requerido cuando la moneda es USD',
    })
  }
})
// Service enforces: monto_final > 0 when etapa = ganado (rule 2)

// ----------------------------------------------------------------
// Update — all fields optional; service re-applies business rules
// ----------------------------------------------------------------
export const updateOpportunitySchema = createOpportunityBase
  .omit({ owner_id: true })
  .partial()
  .extend({
    monto_final:          z.number().min(0).nullable().optional(),
    tipo_cambio_estimado: z.number().positive().nullable().optional(),
    tipo_cambio_final:    z.number().positive().nullable().optional(),
    cotizacion_path:      z.string().optional(),
    orden_compra_path:    z.string().optional(),
  })

// ----------------------------------------------------------------
// Stage transition — used by Kanban move action
// ----------------------------------------------------------------
export const stageTransitionSchema = z.object({
  etapa:              opportunityStageSchema,
  monto_final:        z.number().min(0).optional(),
  tipo_cambio_final:  z.number().positive().optional(),
  cotizacion_path:    z.string().optional(),
  orden_compra_path:  z.string().optional(),
}).refine(
  (d) => d.etapa !== 'ganado' || (d.monto_final !== undefined && d.monto_final > 0),
  { message: 'monto_final must be > 0 when moving to ganado', path: ['monto_final'] }
).refine(
  (d) => d.etapa !== 'ganado' || (d.cotizacion_path && d.orden_compra_path),
  { message: 'Se requiere cotización y orden de compra para marcar como ganado', path: ['cotizacion_path'] }
)

// ----------------------------------------------------------------
// Search term (?q=) for the pipeline — blank becomes undefined; long input is cut, not rejected
// ----------------------------------------------------------------
export const opportunitySearchSchema = z
  .string()
  .optional()
  .transform((s) => s?.replace(/\s+/g, ' ').trim().slice(0, 100) || undefined)

// ----------------------------------------------------------------
// Inferred types (imported by services, components, and server actions)
// ----------------------------------------------------------------
export type CreateOpportunityInput = z.infer<typeof createOpportunitySchema>
export type UpdateOpportunityInput = z.infer<typeof updateOpportunitySchema>
export type StageTransitionInput   = z.infer<typeof stageTransitionSchema>
export type OpportunityStage       = z.infer<typeof opportunityStageSchema>
export type LeadSource             = z.infer<typeof leadSourceSchema>
export type BusinessUnit           = z.infer<typeof businessUnitSchema>
export type Currency               = z.infer<typeof currencySchema>
