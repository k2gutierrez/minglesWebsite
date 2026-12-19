import test from "node:test";
import assert from "node:assert/strict";
import {
  matchTraitFiles,
  sanitizeTraitName,
  traitImageUrl,
  traitStoragePath,
} from "../src/lib/mingle-traits.ts";

test("Los PNG de capa se guardan sin acentos, como los pide la metadata", () => {
  assert.equal(sanitizeTraitName("Añejo"), "Anejo");
  assert.equal(sanitizeTraitName("Catrín"), "Catrin");
  assert.equal(sanitizeTraitName("Big Cap Dark Wood"), "Big Cap Dark Wood");
  assert.equal(
    traitStoragePath("Cap", "Art Deco Bottle Añejo"),
    "Cap/Art Deco Bottle Anejo.png",
  );
});

test("La URL pública apunta al bucket traits en la ruta de la capa", () => {
  assert.equal(
    traitImageUrl("https://example.supabase.co/", "Tequila Worm", "Agave"),
    "https://example.supabase.co/storage/v1/object/public/traits/Tequila%20Worm/Agave.png",
  );
});

test("Subir varios PNG empareja por nombre y reporta lo que no encaja", () => {
  const { matched, unmatched } = matchTraitFiles(
    ["Añejo", "Cristalino", "Reposado"],
    ["Anejo.PNG", "cristalino.png", "Nope.png", "reposado.png"],
  );
  assert.deepEqual(matched, [
    { value: "Añejo", file: "Anejo.PNG" },
    { value: "Cristalino", file: "cristalino.png" },
    { value: "Reposado", file: "reposado.png" },
  ]);
  assert.deepEqual(unmatched, ["Nope.png"]);
});

test("Un archivo sin PNG al final también se empareja; uno repetido no rompe", () => {
  const first = matchTraitFiles(["Agave"], ["Agave"]);
  assert.deepEqual(first.matched, [{ value: "Agave", file: "Agave" }]);
  const twice = matchTraitFiles(["Agave"], ["Agave.png", "Agave.png"]);
  assert.equal(twice.matched.length, 2);
});

test("El orden de capas se valida: las seis, cada una una vez", async () => {
  const { DEFAULT_LAYER_ORDER, MINGLE_LAYERS, layerZIndex, parseLayerOrder } =
    await import("../src/lib/mingle-traits.ts");
  assert.deepEqual(DEFAULT_LAYER_ORDER, [...MINGLE_LAYERS]);
  const custom = [...MINGLE_LAYERS].reverse();
  assert.deepEqual(parseLayerOrder(custom), custom);
  assert.equal(parseLayerOrder([...MINGLE_LAYERS, "BG"]), null);
  assert.equal(parseLayerOrder(MINGLE_LAYERS.slice(0, 5)), null);
  assert.equal(parseLayerOrder([...MINGLE_LAYERS.slice(0, 5), "BG"]), null);
  assert.equal(parseLayerOrder([...MINGLE_LAYERS.slice(0, 5), "Extra"]), null);
  assert.equal(parseLayerOrder("BG"), null);
  // Por defecto BG queda abajo (0) y Cap arriba (50), como el mapa fijo viejo.
  assert.equal(layerZIndex(DEFAULT_LAYER_ORDER, "BG"), 0);
  assert.equal(layerZIndex(DEFAULT_LAYER_ORDER, "Cap"), 50);
  // Con el orden invertido, BG queda encima de todo.
  assert.equal(layerZIndex(custom, "BG"), 50);
  assert.equal(layerZIndex(custom, "Cap"), 0);
});
