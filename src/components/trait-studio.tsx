"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  ImagePlus,
  Loader2,
  RefreshCw,
  UploadCloud,
} from "lucide-react";
import { Status } from "./ui";
import { LayerOrderEditor } from "./layer-order-editor";
import {
  MINGLE_LAYERS,
  TRAIT_REGISTRY_URL,
  matchTraitFiles,
  parseMingleRegistry,
  sanitizeTraitName,
  traitImageUrl,
  type MingleLayer,
} from "@/lib/mingle-traits";
import { getSupabase } from "@/lib/supabase";

/**
 * Estudio de traits: subir o reemplazar el PNG de cualquier valor de capa.
 *
 * Es la pestaña que faltaba del generador viejo (`Trait Studio`): los Mingles no
 * guardan su arte, lo componen en el sitio desde el bucket `traits` con la ruta
 * `<capa>/<valor sin acentos>.png`. Reemplazar ese archivo cambia el arte de
 * todos los Mingles que llevan ese valor, sin tocar metadata ni contrato.
 *
 * La subida va al servidor (`POST /api/lab/traits`) con la sesión del estudio:
 * el bucket es de producción y no se le da escritura a ninguna clave pública.
 */
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
/** Igual que el tope del servidor; si cambia uno, cambiar el otro. */
const MAX_UPLOAD_MB = 4;
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

type Existing = Partial<Record<MingleLayer, Set<string>>>;

export function TraitStudio() {
  const [values, setValues] = useState<Partial<Record<MingleLayer, string[]>>>(
    {},
  );
  const [existing, setExisting] = useState<Existing>({});
  const [layer, setLayer] = useState<MingleLayer>("Cap");
  const [version, setVersion] = useState(() => Date.now());
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  /** Imagen que no cargó: se cae al marcador "No PNG yet". */
  const [broken, setBroken] = useState<Record<string, boolean>>({});
  /** Solo se sabe qué valores tienen arte si el listado del bucket respondió. */
  const [listed, setListed] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const bulkInput = useRef<HTMLInputElement>(null);

  const loadFiles = useCallback(async () => {
    const db = getSupabase();
    if (!db) throw new Error("Supabase is not configured on this site.");
    const { data } = await db.auth.getSession();
    const token = data.session?.access_token;
    if (!token)
      throw new Error(
        "Sign in to the Content studio with your admin account to see what is already uploaded.",
      );
    const response = await fetch("/api/lab/traits", {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    const payload = (await response.json().catch(() => null)) as {
      files?: Record<string, string[]>;
      error?: string;
    } | null;
    if (!response.ok)
      throw new Error(
        payload?.error ?? `The art list failed (${response.status}).`,
      );
    const next: Existing = {};
    for (const name of MINGLE_LAYERS) {
      next[name] = new Set(payload?.files?.[name] ?? []);
    }
    setExisting(next);
    setListed(true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const response = await fetch(TRAIT_REGISTRY_URL);
        if (!response.ok)
          throw new Error("The trait registry could not be loaded.");
        const registry = parseMingleRegistry(await response.json());
        if (!registry)
          throw new Error("The trait registry has an unexpected shape.");
        if (cancelled) return;
        setValues(registry.traits);
        await loadFiles();
        if (!cancelled) setLoading(false);
      } catch (e) {
        if (cancelled) return;
        setLoading(false);
        setError(
          e instanceof Error ? e.message : "The studio could not start.",
        );
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [loadFiles]);

  async function uploadOne(
    targetLayer: MingleLayer,
    value: string,
    file: File,
  ) {
    if (file.size > MAX_UPLOAD_BYTES)
      throw new Error(`“${file.name}” is larger than ${MAX_UPLOAD_MB} MB.`);
    if (file.type && file.type !== "image/png")
      throw new Error(`“${file.name}” is not a PNG.`);
    const db = getSupabase();
    if (!db) throw new Error("Supabase is not configured on this site.");
    const { data } = await db.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new Error("Your session expired. Sign in again.");

    const form = new FormData();
    form.append("layer", targetLayer);
    form.append("value", value);
    form.append("file", file, file.name);

    const response = await fetch("/api/lab/traits", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    const payload = (await response.json().catch(() => null)) as {
      path?: string;
      error?: string;
    } | null;
    if (!response.ok)
      throw new Error(
        payload?.error ?? `The upload failed (${response.status}).`,
      );
    return payload?.path ?? "";
  }

  /** Sube un archivo a un valor y deja el estado del estudio al día. */
  async function upload(targetLayer: MingleLayer, value: string, file: File) {
    const key = `${targetLayer}|${value}`;
    setBusy((prev) => ({ ...prev, [key]: true }));
    setMessage("");
    setError("");
    try {
      const path = await uploadOne(targetLayer, value, file);
      setExisting((prev) => {
        const next: Existing = { ...prev };
        next[targetLayer] = new Set(prev[targetLayer] ?? []);
        next[targetLayer]?.add(sanitizeTraitName(value));
        return next;
      });
      setVersion(Date.now());
      setMessage(
        `Uploaded ${path} — every Mingle with “${value}” now uses it.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "The upload failed.");
    } finally {
      setBusy((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }

  /**
   * Varios PNG a la vez: se emparejan por nombre con los valores de la capa y
   * los que no corresponden a ninguno se listan en vez de subirse a ciegas.
   */
  async function uploadMany(targetLayer: MingleLayer, files: File[]) {
    const layerValues = values[targetLayer] ?? [];
    const { matched, unmatched } = matchTraitFiles(
      layerValues,
      files.map((file) => file.name),
    );
    if (!matched.length) {
      setError(
        `None of those file names match a ${targetLayer} value${
          unmatched.length ? `: ${unmatched.slice(0, 4).join(", ")}` : "."
        }`,
      );
      return;
    }
    setError("");
    setMessage("");
    const byName = new Map(files.map((file) => [file.name, file]));
    let done = 0;
    const failed: string[] = [];
    for (const pair of matched) {
      const file = byName.get(pair.file);
      if (!file) continue;
      const key = `${targetLayer}|${pair.value}`;
      setBusy((prev) => ({ ...prev, [key]: true }));
      try {
        await uploadOne(targetLayer, pair.value, file);
        done += 1;
        setExisting((prev) => {
          const next: Existing = { ...prev };
          next[targetLayer] = new Set(prev[targetLayer] ?? []);
          next[targetLayer]?.add(sanitizeTraitName(pair.value));
          return next;
        });
      } catch {
        failed.push(pair.file);
      } finally {
        setBusy((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    }
    setVersion(Date.now());
    const parts = [`${done} of ${matched.length} uploaded`];
    if (failed.length) parts.push(`failed: ${failed.join(", ")}`);
    if (unmatched.length)
      parts.push(`no matching value: ${unmatched.join(", ")}`);
    if (failed.length) setError(parts.join(" · "));
    else setMessage(parts.join(" · "));
  }

  async function refresh() {
    setRefreshing(true);
    setError("");
    try {
      await loadFiles();
      setVersion(Date.now());
      setMessage("Art list refreshed from the bucket.");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "The art list could not be read.",
      );
    } finally {
      setRefreshing(false);
    }
  }

  const layerValues = values[layer] ?? [];
  const withArt = useMemo(
    () =>
      layerValues.filter((value) =>
        existing[layer]?.has(sanitizeTraitName(value)),
      ),
    [layerValues, existing, layer],
  );

  if (loading)
    return (
      <p className="editor-help" role="status">
        Loading the trait studio…
      </p>
    );

  return (
    <>
      <p className="editor-help">
        Every Mingle is six stacked layers served from the public{" "}
        <code>traits</code> bucket. Pick a layer, then upload or replace the PNG
        of any value — the file name is fixed (<code>Añejo</code> →{" "}
        <code>Anejo.png</code>), so the change reaches every Mingle that carries
        that trait. Nothing here touches metadata or the contract.
      </p>

      <p className="lab-summary">
        <Status>
          {withArt.length} of {layerValues.length} {layer} values have art
        </Status>
        <span className="muted">
          Drop several PNGs at once and they are matched by file name; unmatched
          names are reported, never uploaded.
        </span>
      </p>

      <LayerOrderEditor intro="Stacking order for the compositions generated in the Mingle lab. Top is painted last and sits above the rest; bottom is the background." />

      <div className="traits-layers" role="tablist" aria-label="Trait layers">
        {MINGLE_LAYERS.map((name) => {
          const total = values[name]?.length ?? 0;
          const ready = (values[name] ?? []).filter((value) =>
            existing[name]?.has(sanitizeTraitName(value)),
          ).length;
          return (
            <button
              key={name}
              role="tab"
              aria-selected={layer === name}
              aria-pressed={layer === name}
              className={
                layer === name ? "traits-chip is-active" : "traits-chip"
              }
              onClick={() => {
                setLayer(name);
                setMessage("");
                setError("");
              }}
            >
              {name}
              <span>
                {ready}/{total}
              </span>
            </button>
          );
        })}
      </div>

      <div className="traits-toolbar">
        <label className="traits-bulk">
          <UploadCloud size={16} />
          <span>Upload several PNGs for {layer}</span>
          <input
            ref={bulkInput}
            type="file"
            accept="image/png"
            multiple
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              if (files.length) void uploadMany(layer, files);
              if (bulkInput.current) bulkInput.current.value = "";
            }}
          />
        </label>
        <button
          className="traits-tool-button"
          onClick={() => void refresh()}
          disabled={refreshing}
        >
          <RefreshCw
            size={14}
            className={refreshing ? "lab-spin" : undefined}
          />
          Refresh from bucket
        </button>
      </div>

      {message && (
        <p className="message" role="status">
          <CheckCircle2 size={14} /> {message}
        </p>
      )}
      {error && (
        <p className="message lab-error" role="alert">
          {error}
        </p>
      )}

      {!SUPABASE_URL && (
        <p className="message lab-error" role="alert">
          Art needs NEXT_PUBLIC_SUPABASE_URL. Set it in .env.local and restart
          the server.
        </p>
      )}

      <div className="traits-grid">
        {layerValues.map((value) => {
          const key = `${layer}|${value}`;
          const uploading = Boolean(busy[key]);
          const hasArt = existing[layer]?.has(sanitizeTraitName(value));
          const showImage = !broken[key];
          return (
            <article
              className={uploading ? "traits-card is-busy" : "traits-card"}
              key={value}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const file = e.dataTransfer.files?.[0];
                if (file) void upload(layer, value, file);
              }}
            >
              <div className="traits-thumb">
                {showImage ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={`${traitImageUrl(SUPABASE_URL, layer, value)}?v=${version}`}
                    alt={`${layer}: ${value}`}
                    loading="lazy"
                    decoding="async"
                    onError={() =>
                      setBroken((prev) => ({ ...prev, [key]: true }))
                    }
                  />
                ) : (
                  <span className="traits-missing">
                    <ImagePlus size={18} />
                    No PNG yet
                  </span>
                )}
                {uploading && (
                  <span className="traits-overlay">
                    <Loader2 size={18} className="lab-spin" />
                  </span>
                )}
              </div>

              <div className="traits-meta">
                <h3 title={value}>{value}</h3>
                {listed && (
                  <span className={hasArt ? "traits-badge ok" : "traits-badge"}>
                    {hasArt ? "ART" : "MISSING"}
                  </span>
                )}
              </div>

              <div className="traits-actions">
                <label className="traits-upload">
                  {hasArt || showImage ? "Replace PNG" : "Upload PNG"}
                  <input
                    type="file"
                    accept="image/png"
                    disabled={uploading}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void upload(layer, value, file);
                      e.target.value = "";
                    }}
                  />
                </label>
                {showImage && (
                  <a
                    className="traits-open"
                    href={`${traitImageUrl(SUPABASE_URL, layer, value)}?v=${version}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Open ${value} PNG`}
                  >
                    <ExternalLink size={13} />
                  </a>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </>
  );
}
