-- Estudio de traits del admin (pestaña «Traits»).
--
-- El bucket `traits` existe desde mayo de 2026 y es público de lectura: el sitio
-- compone el arte de cada Mingle pidiendo `<capa>/<valor sin acentos>.png`.
-- Reemplazar ese archivo cambia el arte de todos los Mingles que llevan el
-- valor, sin tocar metadata ni contrato.
--
-- Decisión de permisos: las escrituras NO se abren al cliente. La subida pasa
-- por `POST /api/lab/traits`, que exige sesión + `public.is_content_admin()` y
-- firma con la service role. Así no hay ninguna clave pública con `insert` sobre
-- arte de producción, y si mañana se quiere subir desde el navegador hay que
-- añadir la política a propósito (no por accidente).
--
-- Esta migración solo deja el bucket con límites explícitos y da lectura a los
-- admins para que el listado pueda hacerse también desde el cliente si hiciera
-- falta.
begin;

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values('traits', 'traits', true, 4194304, array['image/png'])
on conflict (id) do update
  set file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Content admins read trait art" on storage.objects;
create policy "Content admins read trait art" on storage.objects
  for select to authenticated
  using (bucket_id = 'traits' and public.is_content_admin());

commit;
