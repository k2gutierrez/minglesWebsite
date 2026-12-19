import {
  ApiError,
  body,
  endpoint,
  json,
  requireContentAdmin,
  adminDb,
} from "@/lib/server/http";
import { DEFAULT_LAYER_ORDER, parseLayerOrder } from "@/lib/mingle-traits";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * /api/lab/layer-order — orden de apilamiento de las seis capas para componer
 * y descargar los Mingles en el laboratorio (admin → «Mingle lab»).
 *
 * GET  devuelve `{ order, updatedAt }`; si nunca se guardó, el de por defecto.
 * PUT  `{ order: ["BG", ...] }` (de abajo hacia arriba) guarda y devuelve el
 *      orden validado.
 *
 * Persistencia: un JSON en un bucket privado `lab-settings`
 * (`layer-order.json`), creado por el servidor la primera vez que se guarda.
 * Es un ajuste chico del estudio y no necesita migración de base de datos; la
 * escritura/lectura van con la service role y solo content admins (sesión +
 * admin_roles) llegan a esta ruta.
 */
const SETTINGS_BUCKET = "lab-settings";
const SETTINGS_FILE = "layer-order.json";

type SavedOrder = { order?: unknown; updatedAt?: string | null };

type LabDb = ReturnType<typeof adminDb>;

async function readSaved(db: LabDb) {
  const { data, error } = await db.storage
    .from(SETTINGS_BUCKET)
    .download(SETTINGS_FILE);
  // Sin bucket o sin archivo todavía: es la primera vez, no un fallo.
  if (error || !data) return null;
  try {
    const parsed = JSON.parse(await data.text()) as SavedOrder;
    return parsed.order !== undefined ? parsed : null;
  } catch {
    return null;
  }
}

async function ensureBucket(db: LabDb) {
  const { error } = await db.storage.createBucket(SETTINGS_BUCKET, {
    public: false,
  });
  // createBucket falla con 409 si ya existe: eso es lo esperado después de la
  // primera vez.
  if (error && !/already exists|exists/i.test(error.message))
    throw new ApiError(503, `The layer order bucket could not be opened: ${error.message}`);
}

export const GET = endpoint(async (request) => {
  const { db } = await requireContentAdmin(request);
  const saved = await readSaved(db);
  const order = saved ? parseLayerOrder(saved.order) : null;
  return json({
    order: order ?? [...DEFAULT_LAYER_ORDER],
    updatedAt: saved?.updatedAt ?? null,
  });
});

export const PUT = endpoint(async (request) => {
  const { user, db } = await requireContentAdmin(request);
  const input = await body(request);
  const order = parseLayerOrder(input.order);
  if (!order)
    throw new ApiError(
      400,
      "Send all six layers, each exactly once, from bottom to top.",
    );

  const previous = await readSaved(db);
  await ensureBucket(db);

  const updatedAt = new Date().toISOString();
  const payload = JSON.stringify({ order, updatedAt });
  const { error } = await db.storage
    .from(SETTINGS_BUCKET)
    .upload(SETTINGS_FILE, new Blob([payload], { type: "application/json" }), {
      contentType: "application/json",
      upsert: true,
      cacheControl: "1",
    });
  if (error)
    throw new ApiError(502, `The layer order could not be saved: ${error.message}`);

  // Rastro de auditoría, sin bloquear el guardado si fallara.
  const { error: auditError } = await db.from("admin_audit_log").insert({
    admin_id: user.id,
    action: "set_layer_order",
    entity: `lab-settings/${SETTINGS_FILE}`,
    before_document: { order: previous?.order ?? null },
    after_document: { order },
  });
  if (auditError)
    console.error("[lab] layer order audit failed", auditError.message);

  return json({ order, updatedAt });
});
