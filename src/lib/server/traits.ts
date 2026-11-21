import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  MINGLE_LAYERS,
  parseMingleRegistry,
  type MingleLayer,
  type MingleRegistry,
} from "@/lib/mingle-traits";

/**
 * Registro de capas leído del disco, no de la red: lo usa la validación de
 * subidas para comprobar que la capa y el valor existen de verdad. Si el
 * archivo faltara (build sin `public/`), la subida sigue funcionando con la
 * validación de forma: preferimos no bloquear el estudio por un JSON ausente.
 */
let cached: Promise<MingleRegistry | null> | null = null;

export function traitRegistry() {
  cached ??= readFile(
    path.join(process.cwd(), "public", "data", "mingles-traits.json"),
    "utf8",
  )
    .then((raw) => parseMingleRegistry(JSON.parse(raw)))
    .catch(() => null);
  return cached;
}

export function isMingleLayer(value: string): value is MingleLayer {
  return (MINGLE_LAYERS as readonly string[]).includes(value);
}

/** Valores de una capa según el registro, o `null` si el registro no cargó. */
export async function layeredTraitValues(layer: MingleLayer) {
  const registry = await traitRegistry();
  if (!registry) return null;
  return registry.traits[layer] ?? [];
}
