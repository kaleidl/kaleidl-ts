/**
 * CLDR cardinal plural categories in Fluent selector expressions
 * (MN 112 "Label catalog messages", metanorma/docs#28): the catalog
 * declares its language through the reserved `_locale` entry, and a
 * selector whose key matches no exact value classifies an integer into
 * its CLDR cardinal category — `zero`, `one`, `two`, `few`, `many` —
 * falling back to `*[default]` otherwise.
 *
 * Mirror of the core's tests/cldr_plurals.rs.
 */
import { test } from "node:test";
import assert from "node:assert";
import { render } from "../src/index.js";
import "../src/node.js";

function evalPattern(pattern: string, locale: string, n: string): string {
  return render("{msg}", {
    n,
    labels: { _locale: locale, msg: pattern },
  });
}

test("russian clauses classify into one, few and many", () => {
  const p = "{ $n -> [one] { $n } пункт [few] { $n } пункта *[many] { $n } пунктов }";
  assert.strictEqual(evalPattern(p, "ru", "1"), "1 пункт");
  assert.strictEqual(evalPattern(p, "ru", "2"), "2 пункта");
  assert.strictEqual(evalPattern(p, "ru", "5"), "5 пунктов");
  assert.strictEqual(evalPattern(p, "ru", "11"), "11 пунктов");
  assert.strictEqual(evalPattern(p, "ru", "21"), "21 пункт");
  assert.strictEqual(evalPattern(p, "ru", "22"), "22 пункта");
});

test("arabic classifies into all six CLDR categories", () => {
  const p = "{ $n -> [zero] z [one] o [two] t [few] { $n } f [many] { $n } m *[other] { $n } x }";
  assert.strictEqual(evalPattern(p, "ar", "0"), "z");
  assert.strictEqual(evalPattern(p, "ar", "1"), "o");
  assert.strictEqual(evalPattern(p, "ar", "2"), "t");
  assert.strictEqual(evalPattern(p, "ar", "10"), "10 f");
  assert.strictEqual(evalPattern(p, "ar", "11"), "11 m");
  assert.strictEqual(evalPattern(p, "ar", "99"), "99 m");
  assert.strictEqual(evalPattern(p, "ar", "100"), "100 x");
});

test("an exact key match precedes the plural category", () => {
  const p = "{ $n -> [1] first [one] { $n } item *[other] { $n } items }";
  assert.strictEqual(evalPattern(p, "ru", "1"), "first");
  assert.strictEqual(evalPattern(p, "ru", "21"), "21 item");
  assert.strictEqual(evalPattern(p, "ru", "5"), "5 items");
});

test("the locale defaults to en, category-free locales fall to default", () => {
  const p = "{ $n -> [one] { $n } clause *[other] { $n } clauses }";
  assert.strictEqual(evalPattern(p, "en", "1"), "1 clause");
  assert.strictEqual(evalPattern(p, "en", "2"), "2 clauses");
  // A category-free locale (ja) and a fractional value carry no
  // category: the default arm decides.
  assert.strictEqual(evalPattern(p, "ja", "1"), "1 clauses");
  assert.strictEqual(evalPattern(p, "en", "1.5"), "1.5 clauses");
});
