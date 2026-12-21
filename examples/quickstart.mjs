// Quickstart: load a profile, build a content tree, print its labels.
//
//   node examples/quickstart.mjs          (after `npm run build`)
//
// or, from an installed package: copy this file into your project after
// `npm install kaleidl`.
import { fileURLToPath } from "node:url";
import { Engine, Element } from "kaleidl";
import { loadProfileFile } from "kaleidl/node";

const profile = loadProfileFile(
  fileURLToPath(new URL("../vectors/profiles/iso_iec_label_style.yaml", import.meta.url)),
);

// An element carrying a `context` declares where a labeling scope
// starts; descendants inherit the nearest one.
const tree = new Element({
  type: "document",
  id: "doc",
  context: "DocumentContext",
  children: [
    new Element({
      type: "clause",
      id: "scope",
      context: "ClauseContext",
      children: [new Element({ type: "subclause", id: "general", context: "ClauseContext" })],
    }),
  ],
});

const labels = new Engine(profile).label(tree).result.labelsByElementId();
console.log(labels["scope"].value, "|", labels["scope"].reference);
console.log(labels["general"].value, "|", labels["general"].reference);
