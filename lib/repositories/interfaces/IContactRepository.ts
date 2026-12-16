import type { Database } from '@/lib/types/database'
import type { CreateContactInput, UpdateContactInput } from '@/lib/validations/contact'

// *_busqueda son campos calculados (solo filtros de búsqueda): select('*') no los devuelve.
export type ContactRow = Omit<Database['public']['Tables']['contacts']['Row'], 'nombre_busqueda' | 'apellido_busqueda'>

export type ContactWithCompany = ContactRow & {
  company: { id: string; nombre: string } | null
}

export interface IContactRepository {
  findById(id: string): Promise<ContactRow | null>
  findByIdWithCompany(id: string): Promise<ContactWithCompany | null>
  findByEmail(email: string): Promise<ContactRow | null>
  findAll(opts?: { search?: string; companyId?: string }): Promise<ContactWithCompany[]>
  findByCompany(companyId: string): Promise<ContactRow[]>
  create(data: CreateContactInput & { owner_id: string }): Promise<ContactRow>
  update(id: string, data: UpdateContactInput): Promise<ContactRow>
  delete(id: string): Promise<void>
}
