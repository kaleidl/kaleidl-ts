/**
 * The MN 112 sequences amendment (metanorma/docs#16, the enclosed
 * numeral sequences, and #17, the extended built-in numeral systems):
 * the fourteen built-ins the amended spec rules on — three enclosed
 * families, seven positional digit mappings, three letter-numeral
 * traditions and the Chinese ledger numerals — asserted against the
 * rules the spec states and against independent character data:
 *
 * * the positional and enclosed forms are the code points the spec
 *   names (zero code points for the digit mappings, the U+2460, U+2474,
 *   U+3251, U+32B1 and U+3280 runs for the enclosed forms);
 * * the Ethiopic numerals are the UCD numeric values of their
 *   characters (U+1369–U+137C all carry `Numeric_Value`);
 * * the Armenian and Georgian tables are cross-checked against CLDR's
 *   `%armenian-upper` and `%georgian` rule sets
 *   (common/rbnf/root.xml) — the Mkhedruli and Armenian capital
 *   letters carry no numeric property in the UCD, so the letter values
 *   come from the tradition as CLDR records it.
 *
 * Mirror of the core's tests/amended_sequences.rs: the same twelve
 * positions over the same fourteen formats, byte-exact.
 */
import { test } from "node:test";
import assert from "node:assert";
import {
  BUILTIN_SEQUENCE_SPECS,
  Formatters,
  lookupSequence,
  valueFor,
} from "../src/index.js";

// The fourteen amended formats with their rendering at the positions
// every family is asked about. Expectations follow the spec's stated
// ranges and the character data above.
const AMENDED: [string, [number, string][]][] = [
  [
    "thai",
    [
      [1, "๑"], [2, "๒"], [10, "๑๐"], [11, "๑๑"], [20, "๒๐"], [21, "๒๑"],
      [36, "๓๖"], [50, "๕๐"], [51, "๕๑"], [100, "๑๐๐"], [101, "๑๐๑"],
      [1000, "๑๐๐๐"],
    ],
  ],
  [
    "devanagari",
    [
      [1, "१"], [2, "२"], [10, "१०"], [11, "११"], [20, "२०"], [21, "२१"],
      [36, "३६"], [50, "५०"], [51, "५१"], [100, "१००"], [101, "१०१"],
      [1000, "१०००"],
    ],
  ],
  [
    "bengali",
    [
      [1, "১"], [2, "২"], [10, "১০"], [11, "১১"], [20, "২০"], [21, "২১"],
      [36, "৩৬"], [50, "৫০"], [51, "৫১"], [100, "১০০"], [101, "১০১"],
      [1000, "১০০০"],
    ],
  ],
  [
    "khmer",
    [
      [1, "១"], [2, "២"], [10, "១០"], [11, "១១"], [20, "២០"], [21, "២១"],
      [36, "៣៦"], [50, "៥០"], [51, "៥១"], [100, "១០០"], [101, "១០១"],
      [1000, "១០០០"],
    ],
  ],
  [
    "lao",
    [
      [1, "໑"], [2, "໒"], [10, "໑໐"], [11, "໑໑"], [20, "໒໐"], [21, "໒໑"],
      [36, "໓໖"], [50, "໕໐"], [51, "໕໑"], [100, "໑໐໐"], [101, "໑໐໑"],
      [1000, "໑໐໐໐"],
    ],
  ],
  [
    "myanmar",
    [
      [1, "၁"], [2, "၂"], [10, "၁၀"], [11, "၁၁"], [20, "၂၀"], [21, "၂၁"],
      [36, "၃၆"], [50, "၅၀"], [51, "၅၁"], [100, "၁၀၀"], [101, "၁၀၁"],
      [1000, "၁၀၀၀"],
    ],
  ],
  [
    "extended_arabic",
    [
      [1, "۱"], [2, "۲"], [10, "۱۰"], [11, "۱۱"], [20, "۲۰"], [21, "۲۱"],
      [36, "۳۶"], [50, "۵۰"], [51, "۵۱"], [100, "۱۰۰"], [101, "۱۰۱"],
      [1000, "۱۰۰۰"],
    ],
  ],
  [
    "circled",
    [
      [1, "①"], [2, "②"], [10, "⑩"], [11, "⑪"], [20, "⑳"], [21, "㉑"],
      [36, "㊱"], [50, "㊿"], [51, "51"], [100, "100"], [101, "101"],
      [1000, "1000"],
    ],
  ],
  [
    "parenthesized",
    [
      [1, "⑴"], [2, "⑵"], [10, "⑽"], [11, "⑾"], [20, "⒇"], [21, "(21)"],
      [36, "(36)"], [50, "(50)"], [51, "(51)"], [100, "(100)"],
      [101, "(101)"], [1000, "(1000)"],
    ],
  ],
  [
    "cjk_circled",
    [
      [1, "㊀"], [2, "㊁"], [10, "㊉"], [11, "十一"], [20, "二十"],
      [21, "二十一"], [36, "三十六"], [50, "五十"], [51, "五十一"],
      [100, "一百"], [101, "一百一"], [1000, "一千"],
    ],
  ],
  [
    "armenian",
    [
      [1, "Ա"], [2, "Բ"], [10, "Ժ"], [11, "ԺԱ"], [20, "Ի"], [21, "ԻԱ"],
      [36, "ԼԶ"], [50, "Ծ"], [51, "ԾԱ"], [100, "Ճ"], [101, "ՃԱ"],
      [1000, "Ռ"],
    ],
  ],
  [
    "georgian",
    [
      [1, "ა"], [2, "ბ"], [10, "ი"], [11, "ია"], [20, "კ"], [21, "კა"],
      [36, "ლვ"], [50, "ნ"], [51, "ნა"], [100, "რ"], [101, "რა"],
      [1000, "ჩ"],
    ],
  ],
  [
    "ethiopic",
    [
      [1, "፩"], [2, "፪"], [10, "፲"], [11, "፲፩"], [20, "፳"], [21, "፳፩"],
      [36, "፴፮"], [50, "፶"], [51, "፶፩"], [100, "፻"], [101, "፻፩"],
      [1000, "፲፻"],
    ],
  ],
  [
    "chinese_ledger",
    [
      [1, "壹"], [2, "贰"], [10, "拾"], [11, "拾壹"], [20, "贰拾"],
      [21, "贰拾壹"], [36, "叁拾陆"], [50, "伍拾"], [51, "伍拾壹"],
      [100, "壹佰"], [101, "壹佰壹"], [1000, "壹仟"],
    ],
  ],
];

// The fourteen registry classes, in the amendment's own grouping, each
// with the format it declares.
const REGISTRY: [string, string][] = [
  // Enclosed sequences.
  ["CircledNumericSequence", "circled"],
  ["ParenthesizedNumericSequence", "parenthesized"],
  ["CJKCircledNumericSequence", "cjk_circled"],
  // Positional numeral systems (extended).
  ["ThaiNumericSequence", "thai"],
  ["DevanagariNumericSequence", "devanagari"],
  ["BengaliNumericSequence", "bengali"],
  ["KhmerNumericSequence", "khmer"],
  ["LaoNumericSequence", "lao"],
  ["MyanmarNumericSequence", "myanmar"],
  ["ExtendedArabicNumericSequence", "extended_arabic"],
  // Letter-numeral traditions.
  ["ArmenianNumericSequence", "armenian"],
  ["GeorgianNumericSequence", "georgian"],
  ["EthiopicNumericSequence", "ethiopic"],
  // Ledger numerals.
  ["ChineseLedgerNumericSequence", "chinese_ledger"],
];

function render(fmt: string, number: number): string {
  return Formatters.format(fmt, number);
}

function codePoints(value: string): number[] {
  return [...value].map((c) => c.codePointAt(0)!);
}

// The UCD `Numeric_Value` of every Ethiopic number character.
const ETHIOPIC_UCD: [string, number][] = [
  ["፩", 1], ["፪", 2], ["፫", 3], ["፬", 4], ["፭", 5],
  ["፮", 6], ["፯", 7], ["፰", 8], ["፱", 9], ["፲", 10],
  ["፳", 20], ["፴", 30], ["፵", 40], ["፶", 50], ["፷", 60],
  ["፸", 70], ["፹", 80], ["፺", 90], ["፻", 100], ["፼", 10000],
];

function ucdValue(character: string): number {
  const entry = ETHIOPIC_UCD.find(([c]) => c === character);
  if (!entry) throw new Error(`${character} is an Ethiopic number character`);
  return entry[1];
}

test("every amended format renders the spec positions", () => {
  for (const [fmt, cases] of AMENDED) {
    for (const [number, expected] of cases) {
      assert.strictEqual(render(fmt, number), expected, `${fmt} at ${number}`);
    }
  }
});

test("the registry classes declare their format", () => {
  for (const [name, fmt] of REGISTRY) {
    const sequence = lookupSequence(name);
    assert.ok(sequence, `${name} is a builtin`);
    assert.strictEqual(sequence.type, "NumericSequence", name);
    assert.strictEqual(sequence.name, name);
    assert.strictEqual(sequence.properties.format, fmt, name);
    // The registry sequence renders the format's own values: the
    // classes are the formats' public face.
    const cases = AMENDED.find(([f]) => f === fmt)![1];
    for (const [number, expected] of cases) {
      assert.strictEqual(valueFor(sequence, number), expected, `${name} at ${number}`);
    }
  }
});

test("the extended Arabic digits are a right-to-left sequence", () => {
  // The spec names the extended Arabic-Indic digits a right-to-left
  // sequence, as it does the Arabic-Indic ones.
  const extended = lookupSequence("ExtendedArabicNumericSequence")!;
  assert.strictEqual(extended.properties.char_direction, "rtl");
});

test("the positional systems map the decimal digits through their zero", () => {
  // Each system is the decimal positional system with its own zero
  // code point, so the digit shapes follow the decimal string.
  const ZEROS: [string, number][] = [
    ["arabic_indic", 0x0660],
    ["extended_arabic", 0x06f0],
    ["devanagari", 0x0966],
    ["bengali", 0x09e6],
    ["myanmar", 0x1040],
    ["thai", 0x0e50],
    ["lao", 0x0ed0],
    ["khmer", 0x17e0],
  ];
  for (const [fmt, zero] of ZEROS) {
    for (const [number, decimal] of [[1, "1"], [9, "9"], [10, "10"], [123, "123"]] as [number, string][]) {
      const expected = [...decimal].map((c) => zero + Number(c));
      assert.deepStrictEqual(codePoints(render(fmt, number)), expected, `${fmt} ${number}`);
    }
  }
});

test("the enclosed ranges end where the spec says", () => {
  // Primary circled forms U+2460–U+2473, the extended runs
  // U+3251–U+325F and U+32B1–U+32BF, then plain decimals.
  assert.deepStrictEqual(codePoints(render("circled", 1)), [0x2460]);
  assert.deepStrictEqual(codePoints(render("circled", 20)), [0x2473]);
  assert.deepStrictEqual(codePoints(render("circled", 21)), [0x3251]);
  assert.deepStrictEqual(codePoints(render("circled", 35)), [0x325f]);
  assert.deepStrictEqual(codePoints(render("circled", 36)), [0x32b1]);
  assert.deepStrictEqual(codePoints(render("circled", 50)), [0x32bf]);
  assert.strictEqual(render("circled", 51), "51");

  // Parenthesized forms U+2474–U+2487, then ordinary parentheses.
  assert.deepStrictEqual(codePoints(render("parenthesized", 1)), [0x2474]);
  assert.deepStrictEqual(codePoints(render("parenthesized", 20)), [0x2487]);
  assert.strictEqual(render("parenthesized", 21), "(21)");
  assert.strictEqual(render("parenthesized", 123), "(123)");

  // Circled CJK forms U+3280–U+3289, then the Chinese compounds —
  // including the grammar's unmarked internal zero (101).
  assert.deepStrictEqual(codePoints(render("cjk_circled", 1)), [0x3280]);
  assert.deepStrictEqual(codePoints(render("cjk_circled", 10)), [0x3289]);
  assert.strictEqual(render("cjk_circled", 11), "十一");
  assert.strictEqual(render("cjk_circled", 101), render("chinese", 101));
});

test("the Armenian letters carry the code points the spec names", () => {
  // Units Ա U+0531, decades Ժ U+053A, hundreds Ճ U+0543 and the
  // thousands starting at Ռ — which is U+054C (RA); U+0550 is Ր, the
  // 5000 letter. Each magnitude is a contiguous run, so the letters
  // between follow in order.
  assert.deepStrictEqual(codePoints(render("armenian", 1)), [0x0531]);
  assert.deepStrictEqual(codePoints(render("armenian", 9)), [0x0539]); // Թ
  assert.deepStrictEqual(codePoints(render("armenian", 10)), [0x053a]);
  assert.deepStrictEqual(codePoints(render("armenian", 90)), [0x0542]); // Ղ
  assert.deepStrictEqual(codePoints(render("armenian", 100)), [0x0543]);
  assert.deepStrictEqual(codePoints(render("armenian", 900)), [0x054b]); // Ջ
  assert.deepStrictEqual(codePoints(render("armenian", 1000)), [0x054c]);
  assert.deepStrictEqual(codePoints(render("armenian", 9000)), [0x0554]); // Ք
});

test("the letter-numeral traditions match CLDR", () => {
  // CLDR's `%armenian-upper`, `%georgian` and `%ethiopic` rule sets
  // (common/rbnf/root.xml) spell these values exactly so: the letter
  // values compose additively and descending in the two alphabetic
  // traditions, and the Ethiopic marks carry the count before them.
  const CLDR: [string, [number, string][]][] = [
    [
      "armenian",
      [[11, "ԺԱ"], [21, "ԻԱ"], [36, "ԼԶ"], [101, "ՃԱ"], [1000, "Ռ"], [9000, "Ք"]],
    ],
    [
      "georgian",
      [
        [8, "ჱ"], [11, "ია"], [21, "კა"], [60, "ჲ"], [36, "ლვ"], [101, "რა"],
        [1000, "ჩ"], [9000, "ჰ"], [10000, "ჵ"], [12345, "ჵცტმე"],
      ],
    ],
    [
      "ethiopic",
      [
        [11, "፲፩"], [21, "፳፩"], [36, "፴፮"], [100, "፻"], [101, "፻፩"],
        [111, "፻፲፩"], [200, "፪፻"], [1000, "፲፻"], [10000, "፼"],
        [10001, "፼፩"], [20000, "፪፼"], [12345, "፼፳፫፻፵፭"],
      ],
    ],
  ];
  for (const [fmt, cases] of CLDR) {
    for (const [number, expected] of cases) {
      assert.strictEqual(render(fmt, number), expected, `${fmt} at ${number}`);
    }
  }
});

test("the Ethiopic numerals are the UCD number characters", () => {
  // The units run ፩ U+1369 … ፱ U+1371, the tens run ፲ U+1372 … ፺
  // U+137A, the hundred mark ፻ U+137B and the ten-thousand mark ፼
  // U+137C — each character renders its own UCD Numeric_Value.
  assert.deepStrictEqual(codePoints(render("ethiopic", 1)), [0x1369]);
  assert.deepStrictEqual(codePoints(render("ethiopic", 9)), [0x1371]);
  assert.deepStrictEqual(codePoints(render("ethiopic", 10)), [0x1372]);
  assert.deepStrictEqual(codePoints(render("ethiopic", 90)), [0x137a]);
  assert.deepStrictEqual(codePoints(render("ethiopic", 100)), [0x137b]);
  assert.deepStrictEqual(codePoints(render("ethiopic", 10000)), [0x137c]);
  for (const [character, value] of ETHIOPIC_UCD) {
    assert.strictEqual(
      [...render("ethiopic", value)][0],
      character,
      `the Ethiopic numeral for ${value}`,
    );
  }
});

test("the Ethiopic composition arithmetizes as the UCD values read", () => {
  // Tens followed by units: for 11 through 99 the rendered characters'
  // UCD Numeric_Values sum to the number (፲፩ = 10 + 1 = 11).
  for (let number = 11; number <= 99; number += 1) {
    const rendered = render("ethiopic", number);
    const sum = [...rendered].map(ucdValue).reduce((a, b) => a + b, 0);
    assert.strictEqual(sum, number, `ethiopic ${number} renders ${rendered}`);
  }
  // A mark carries the count spelled before it and the remainder after
  // it, the bare mark standing for a count of one: the characters
  // before the mark sum to the count, the characters after it to the
  // remainder, so ፲፻ reads as 10 × 100 and ፻ as 100.
  const assertMark = (number: number, mark: string, scale: number) => {
    const rendered = render("ethiopic", number);
    const at = rendered.indexOf(mark);
    assert.ok(at >= 0, `ethiopic ${number} renders ${rendered} without ${mark}`);
    const before = rendered.slice(0, at);
    const after = rendered.slice(at + mark.length);
    const count = before === ""
      ? 1
      : [...before].map(ucdValue).reduce((a, b) => a + b, 0);
    const rest = [...after].map(ucdValue).reduce((a, b) => a + b, 0);
    assert.deepStrictEqual(
      [count, rest, count * scale + rest],
      [Math.floor(number / scale), number % scale, number],
      `ethiopic ${number} renders ${rendered}`,
    );
  };
  for (const number of [100, 200, 350, 999, 1000, 9000]) {
    assertMark(number, "፻", 100);
  }
  for (const number of [10000, 10001, 20000, 20099]) {
    assertMark(number, "፼", 10000);
  }
});

test("values above the traditions' tables compose additively", () => {
  // The spec rules on the tables' ranges; above them the greedy
  // additive algorithm keeps summing the letters it has, as the Roman
  // formatter repeats M above 3999. Armenian names no mark above its
  // thousands (CLDR uses a presentation form there), so 10000 reads as
  // 9000 + 1000; the Georgian table does carry ჵ = 10000.
  assert.strictEqual(render("armenian", 10000), "ՔՌ");
  assert.strictEqual(render("georgian", 20000), "ჵჵ");
  assert.strictEqual(render("chinese_ledger", 1260), "壹仟贰佰陆拾");
  assert.strictEqual(render("chinese", 1260), "一千二百六十");
});

test("the ledger numerals share the Chinese compound grammar", () => {
  // "Compounds follow the Chinese numeral grammar": the ledger table
  // drops the single unit before the tens marker (拾, not 壹拾) and
  // leaves internal zeros unmarked, exactly as the common numerals do.
  for (const [number, common, ledger] of [
    [10, "十", "拾"],
    [12, "十二", "拾贰"],
    [20, "二十", "贰拾"],
    [108, "一百八", "壹佰捌"],
    [1000, "一千", "壹仟"],
  ] as [number, string, string][]) {
    assert.strictEqual(render("chinese", number), common);
    assert.strictEqual(render("chinese_ledger", number), ledger);
  }
});

test("the amended formats reject non-positive values and unknown names", () => {
  for (const [fmt] of AMENDED) {
    assert.throws(() => Formatters.format(fmt, 0), `${fmt} rejects a non-positive value`);
  }
  assert.throws(() => Formatters.format("cyrillic_upper", 1));
  assert.strictEqual(lookupSequence("ThaiCharacterSequence"), null);
});

test("the registry carries the fourteen amended built-ins", () => {
  // The amendment's fourteen classes are in the default registry, and
  // the registry still holds the fifteen the published spec requires
  // alongside the national standards character sequences.
  assert.strictEqual(Object.keys(BUILTIN_SEQUENCE_SPECS).length, 34);
  for (const [name] of REGISTRY) {
    assert.ok(name in BUILTIN_SEQUENCE_SPECS, `${name} is registered`);
  }
});
