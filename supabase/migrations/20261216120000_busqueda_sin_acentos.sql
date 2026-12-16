-- Migration: búsqueda de Oportunidades sin acentos ("lopez" encuentra "López")
-- Sprint: buscador de Oportunidades
--
-- Campos calculados de PostgREST (funciones sobre el tipo de fila) en lugar de columnas
-- generadas: las RPC de la integración THÖREN devuelven companies y contacts con
-- to_jsonb(fila), así que una columna nueva aparecería en su API. Un campo calculado no forma
-- parte de la fila: no cambia to_jsonb, ni select *, ni los tipos de las tablas.
--
-- Solo añade: no modifica tablas, datos ni RLS. Cada campo se evalúa sobre filas que el
-- usuario ya puede leer. El repositorio pasa el término ya sin acentos y en minúsculas.
--
-- Rollback:
--   drop function if exists public.apellido_busqueda(public.contacts);
--   drop function if exists public.nombre_busqueda(public.contacts);
--   drop function if exists public.nombre_busqueda(public.companies);
--   drop function if exists public.nombre_busqueda(public.opportunities);
--   drop function if exists public.immutable_unaccent(text);
--   (la extensión unaccent puede quedarse)

create extension if not exists unaccent with schema extensions;

-- unaccent() es STABLE porque depende del search_path para encontrar su diccionario. Con el
-- diccionario explícito el resultado solo depende de la entrada, así que es seguro declararla
-- IMMUTABLE (permite un índice de expresión si algún día hace falta).
create or replace function public.immutable_unaccent(text)
returns text
language sql
immutable parallel safe strict
set search_path = ''
as $$ select extensions.unaccent('extensions.unaccent'::regdictionary, $1) $$;

create or replace function public.nombre_busqueda(public.opportunities)
returns text
language sql
immutable parallel safe
set search_path = ''
as $$ select lower(public.immutable_unaccent($1.nombre)) $$;

create or replace function public.nombre_busqueda(public.companies)
returns text
language sql
immutable parallel safe
set search_path = ''
as $$ select lower(public.immutable_unaccent($1.nombre)) $$;

create or replace function public.nombre_busqueda(public.contacts)
returns text
language sql
immutable parallel safe
set search_path = ''
as $$ select lower(public.immutable_unaccent($1.nombre)) $$;

create or replace function public.apellido_busqueda(public.contacts)
returns text
language sql
immutable parallel safe
set search_path = ''
as $$ select lower(public.immutable_unaccent($1.apellido)) $$;
