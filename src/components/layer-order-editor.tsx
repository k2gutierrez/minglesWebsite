"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Loader2, RotateCcw, Save } from "lucide-react";
import {
  DEFAULT_LAYER_ORDER,
  parseLayerOrder,
  type MingleLayer,
} from "@/lib/mingle-traits";
import { getSupabase } from "@/lib/supabase";

/**
 * Orden de apilamiento de las seis capas para componer/descargar en el «Mingle
 * lab». El orden se guarda en `lab_settings.layer_order` (de abajo hacia
 * arriba), así que vale para todos los admins y sobrevive a recargar.
 *
 * En pantalla se muestra al revés (la de arriba primero), como cualquier
 * panel de capas: «up» acerca la capa al frente.
 */
async function sessionToken() {
  const db = getSupabase();
  if (!db) throw new Error("Supabase is not configured on this site.");
  const { data } = await db.auth.getSession();
  return data.session?.access_token ?? null;
}

type Props = {
  /** Avisa del orden vigente (de abajo hacia arriba) cada vez que cambia. */
  onChange?: (order: MingleLayer[]) => void;
  intro?: string;
};

export function LayerOrderEditor({ onChange, intro }: Props) {
  const [order, setOrder] = useState<MingleLayer[]>([...DEFAULT_LAYER_ORDER]);
  const [saved, setSaved] = useState<MingleLayer[]>([...DEFAULT_LAYER_ORDER]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const notify = useRef(onChange);
  notify.current = onChange;

  useEffect(() => {
    notify.current?.(order);
  }, [order]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const token = await sessionToken();
        if (!token)
          throw new Error(
            "Sign in to the studio to load the saved layer order.",
          );
        const response = await fetch("/api/lab/layer-order", {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        const payload = (await response.json().catch(() => null)) as {
          order?: unknown;
          error?: string;
        } | null;
        if (!response.ok)
          throw new Error(
            payload?.error ?? `The layer order failed (${response.status}).`,
          );
        const next = parseLayerOrder(payload?.order) ?? [
          ...DEFAULT_LAYER_ORDER,
        ];
        if (cancelled) return;
        setOrder(next);
        setSaved(next);
      } catch (e) {
        if (!cancelled)
          setError(
            e instanceof Error
              ? e.message
              : "The layer order could not be loaded.",
          );
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  /** La de arriba primero, como un panel de capas. */
  const display = [...order].reverse();
  const dirty = order.join("|") !== saved.join("|");

  function move(displayIndex: number, delta: -1 | 1) {
    const target = displayIndex + delta;
    if (target < 0 || target >= display.length) return;
    const next = [...display];
    [next[displayIndex], next[target]] = [next[target], next[displayIndex]];
    setOrder(next.reverse());
    setMessage("");
  }

  async function save() {
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const token = await sessionToken();
      if (!token) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/lab/layer-order", {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ order }),
      });
      const payload = (await response.json().catch(() => null)) as {
        order?: unknown;
        error?: string;
      } | null;
      if (!response.ok)
        throw new Error(
          payload?.error ?? `The layer order could not be saved (${response.status}).`,
        );
      const next = parseLayerOrder(payload?.order) ?? order;
      setOrder(next);
      setSaved(next);
      setMessage(
        "Saved. The Mingle lab now composes and downloads with this order.",
      );
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "The layer order could not be saved.",
      );
    } finally {
      setSaving(false);
    }
  }

  function resetToDefault() {
    setOrder([...DEFAULT_LAYER_ORDER]);
    setMessage("Default order restored in the editor. Press Save order to apply it.");
  }

  return (
    <section className="layer-order editor-card" aria-label="Layer stacking order">
      <div className="layer-order-head">
        <h3>Layer order</h3>
        {loading ? (
          <Loader2 size={14} className="lab-spin" />
        ) : (
          dirty && <span className="layer-order-flag">Unsaved changes</span>
        )}
      </div>
      <p className="editor-help">
        {intro ??
          "The order used to compose and download Mingles. Top is painted last and sits above the rest; bottom is the background. The ten 1-of-1 tokens use their own layers and are not affected."}
      </p>
      <ol className="layer-order-list">
        {display.map((layer, index) => (
          <li key={layer}>
            <span className="layer-order-pos">
              {index === 0 ? "TOP" : index === display.length - 1 ? "BOTTOM" : index + 1}
            </span>
            <span className="layer-order-name">{layer}</span>
            <button
              type="button"
              className="layer-order-move"
              aria-label={`Move ${layer} up`}
              title="Move up (closer to the front)"
              disabled={index === 0 || saving || loading}
              onClick={() => move(index, -1)}
            >
              <ArrowUp size={14} />
            </button>
            <button
              type="button"
              className="layer-order-move"
              aria-label={`Move ${layer} down`}
              title="Move down (closer to the background)"
              disabled={index === display.length - 1 || saving || loading}
              onClick={() => move(index, 1)}
            >
              <ArrowDown size={14} />
            </button>
          </li>
        ))}
      </ol>
      <div className="layer-order-actions">
        <button
          type="button"
          className="traits-tool-button"
          onClick={() => void save()}
          disabled={saving || loading || !dirty}
        >
          {saving ? (
            <Loader2 size={14} className="lab-spin" />
          ) : (
            <Save size={14} />
          )}
          Save order
        </button>
        <button
          type="button"
          className="traits-tool-button"
          onClick={resetToDefault}
          disabled={saving || loading || !dirty}
        >
          <RotateCcw size={14} />
          Reset to default
        </button>
      </div>
      {message && (
        <p className="message" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="message lab-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
