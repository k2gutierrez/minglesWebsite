import {
  ApiError,
  endpoint,
  json,
  requireContentAdmin,
} from "@/lib/server/http";
import { isMingleLayer, layeredTraitValues } from "@/lib/server/traits";
import {
  MINGLE_LAYERS,
  TRAITS_BUCKET,
  traitStoragePath,
  type MingleLayer,
} from "@/lib/mingle-traits";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * /api/lab/traits — arte de las capas de Mingles.
 *
 * GET  lista qué valores de cada capa ya tienen PNG en el bucket `traits`.
 * POST sube o reemplaza el PNG de un valor concreto.
 *
 * La escritura va por el servidor con la service role a propósito: el bucket es
 * de producción y no queremos dar `insert/update` a ninguna clave pública. La
 * puerta de entrada es `requireContentAdmin` (sesión de Supabase + `admin_roles`),
 * el mismo permiso que ya gobierna el contenido y `public-media`.
 *
 * El nombre del archivo se normaliza igual que en el sitio (`Añejo` → `Anejo.png`)
 * porque la metadata y el laboratorio piden esa ruta exacta.
 */
export const GET = endpoint(async (request) => {
  const { db } = await requireContentAdmin(request);
  const files: Record<string, string[]> = {};
  for (const layer of MINGLE_LAYERS) {
    const { data, error } = await db.storage
      .from(TRAITS_BUCKET)
      .list(layer, { limit: 1000 });
    if (error) throw new ApiError(502, `Could not list the ${layer} folder.`);
    files[layer] = (data ?? [])
      .filter((entry) => entry.name.toLowerCase().endsWith(".png"))
      .map((entry) => entry.name.replace(/\.png$/i, ""));
  }
  return json({ files });
});

/** Tope de subida. Las capas reales pesan menos de 2 MB; el margen es para arte nuevo. */
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export const POST = endpoint(async (request) => {
  const { user, db } = await requireContentAdmin(request);

  if (!request.headers.get("content-type")?.startsWith("multipart/form-data"))
    throw new ApiError(415, "Send the PNG as multipart/form-data.");

  // Si el cliente declara un tamaño imposible, se corta antes de leer el cuerpo.
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_UPLOAD_BYTES + 64 * 1024)
    throw new ApiError(413, "That PNG is larger than 4 MB.");

  const form = await request.formData().catch(() => {
    throw new ApiError(400, "The upload could not be read.");
  });

  const layer = form.get("layer");
  const value = form.get("value");
  const file = form.get("file");

  if (typeof layer !== "string" || !isMingleLayer(layer))
    throw new ApiError(400, "Pick one of the six layers.");
  if (typeof value !== "string" || !value.trim())
    throw new ApiError(400, "Missing the trait value.");

  // Si el registro de metadata no está disponible, la validación de valor se
  // salta: nunca bloquear el estudio por un JSON que falta en el build.
  const known = await layeredTraitValues(layer as MingleLayer);
  if (known && !known.includes(value))
    throw new ApiError(
      400,
      `“${value}” is not a ${layer} value in the metadata.`,
    );

  if (!(file instanceof Blob) || !file.size)
    throw new ApiError(400, "Attach a PNG file.");
  if (file.size > MAX_UPLOAD_BYTES)
    throw new ApiError(413, "That PNG is larger than 4 MB.");

  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.length < PNG_SIGNATURE.length)
    throw new ApiError(415, "That file is not a PNG.");
  for (const [index, byte] of PNG_SIGNATURE.entries()) {
    if (bytes[index] !== byte)
      throw new ApiError(415, "That file is not a PNG.");
  }

  const storagePath = traitStoragePath(layer, value);
  const { error } = await db.storage
    .from(TRAITS_BUCKET)
    .upload(storagePath, bytes, {
      contentType: "image/png",
      // Corto a propósito: el CDN de Storage cachea el PNG en su ruta pública y
      // reemplazar el archivo tiene que verse en segundos, no en horas.
      cacheControl: "1",
      upsert: true,
    });
  if (error)
    throw new ApiError(502, `Storage rejected the upload: ${error.message}`);

  // Rastro de auditoría, sin bloquear la subida si fallara.
  await db
    .from("admin_audit_log")
    .insert({
      admin_id: user.id,
      action: "upload_trait",
      entity: storagePath,
    })
    .then(({ error: auditError }) => {
      if (auditError)
        console.error("[lab] trait audit failed", auditError.message);
    });

  const { data } = db.storage.from(TRAITS_BUCKET).getPublicUrl(storagePath);
  return json({
    path: storagePath,
    url: data.publicUrl,
    layer,
    value,
    bytes: bytes.length,
  });
});
