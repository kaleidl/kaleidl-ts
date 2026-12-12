import { test } from "node:test";
import assert from "node:assert";
import {
  BUILTIN_SEQUENCE_SPECS,
  Formatters,
  lookupSequence,
  valueFor,
} from "../src/index.js";

const ORACLE: [number, string][] = [
  [1, "壹"],
  [9, "玖"],
  [10, "壹拾"],
  [11, "壹拾壹"],
  [19, "壹拾玖"],
  [20, "贰拾"],
  [21, "贰拾壹"],
  [99, "玖拾玖"],
  [100, "壹佰"],
  [101, "壹佰零壹"],
  [105, "壹佰零伍"],
  [110, "壹佰壹拾"],
  [111, "壹佰壹拾壹"],
  [120, "壹佰贰拾"],
  [1000, "壹仟"],
  [1001, "壹仟零壹"],
  [1010, "壹仟零壹拾"],
  [1100, "壹仟壹佰"],
  [10000, "壹万"],
  [10001, "壹万零壹"],
];

test("ChineseLedgerFinancialNumericSequence matches the 20 oracle positions", () => {
  assert.ok("ChineseLedgerFinancialNumericSequence" in BUILTIN_SEQUENCE_SPECS);
  const seq = lookupSequence("ChineseLedgerFinancialNumericSequence");
  for (const [pos, expected] of ORACLE) {
    assert.strictEqual(Formatters.format("chinese_ledger_financial", pos), expected, `format(${pos})`);
    assert.strictEqual(valueFor(seq, pos), expected, `valueFor(${pos})`);
  }
});

test("ChineseLedgerNumericSequence keeps the counter form (10=拾, 11=拾壹) and lifts >=10000", () => {
  assert.strictEqual(Formatters.format("chinese_ledger", 10), "拾");
  assert.strictEqual(Formatters.format("chinese_ledger", 11), "拾壹");
  assert.strictEqual(Formatters.format("chinese_ledger", 105), "壹佰伍");
  assert.strictEqual(Formatters.format("chinese_ledger", 10000), "壹万");
});
