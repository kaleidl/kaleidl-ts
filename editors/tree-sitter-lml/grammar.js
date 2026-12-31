/**
 * Tree-sitter grammar for LML — the MN 112 (LADL) labeling-profile
 * language (kaleidl/kaleidl-ts#124).
 *
 * LML is the textual realization of a labeling profile: `import "path"`
 * module directives followed by instance declarations. An instance header
 * names its model type one of three ways —
 *
 *   Type "Name" { … }                    (typed positional)
 *   instance Name [< Type] { … }         (draft form; `isa` in the body works too)
 *   instance "Name" { isa Type; … }      (body-statement form)
 *
 * — and its body is a list of `key = value` properties (quoted strings,
 * integers, booleans, `ref:(Name)` references, bare symbols, lists and
 * nested `{ … }` objects such as `condition = { type = … threshold = 1 }`),
 * plus the `definition "…"` shorthand and the `definition { … }` prose
 * block (whose text may carry balanced braces).
 *
 * The accepted spellings follow the sealed `ladl` grammar the engine parses
 * with (kaleidl-ts `src/lml-artifact.ts`) and the reference parser
 * (`kaleidl/lib/kaleidl/lml/parser.rb`). The tree-sitter grammar is a
 * superset in two places so real profiles never produce error nodes:
 * unknown instance types parse through the generic `instance` rule, and
 * arrays/objects accept any value (the engine restricts array items to
 * scalars and references). Identifiers are `[A-Za-z_][A-Za-z0-9_]*`; the
 * keywords are lowercase (the engine's `import`/`instance`/`override`/`isa`
 * are case-insensitive — profiles write them lowercase). Comments are
 * `//` line comments, as in the engine's grammar; LML has no block comment.
 */
module.exports = grammar({
  name: "lml",

  extras: ($) => [/\s/, $.comment],

  word: ($) => $.identifier,

  rules: {
    source_file: ($) => repeat($._statement),

    _statement: ($) => choice($.import_statement, $.instance),

    // `import "path"` — an LML module directive.
    import_statement: ($) => seq("import", $.string),

    // An instance declaration: `[override] header { body }`.
    instance: ($) => seq(optional("override"), $._header, $.block),

    _header: ($) =>
      choice(
        // Type "Name" { … }
        seq($.type, $.instance_name),
        // instance Name [< Type] { … }
        seq("instance", $.instance_name, optional(seq("<", $.type))),
        // Name { isa Type; … } — the generic lutaml-lml form
        $.instance_name,
      ),

    instance_name: ($) => choice($.identifier, alias($.string, $.quoted_name)),

    type: ($) => $.identifier,

    // The instance body: properties and `isa` statements.
    block: ($) => seq("{", repeat($._body_statement), "}"),

    _body_statement: ($) => choice($.isa_statement, $._attribute),

    // `isa Type;` — the body-statement spelling of inheritance.
    isa_statement: ($) => seq("isa", $.type, optional(";")),

    _attribute: ($) => choice($.definition_statement, $.property),

    // `definition { prose }` and the `definition "one line"` shorthand
    // (and, as the reference parser tolerates, `definition = value`).
    definition_statement: ($) =>
      choice(
        seq("definition", $.definition_block),
        seq("definition", $.string),
        seq("definition", "=", $.value),
      ),

    definition_block: ($) => seq("{", repeat(choice($.prose_text, $.prose_braces)), "}"),

    // Balanced braces inside prose (the engine's definition_text rule).
    prose_braces: ($) => seq("{", repeat(choice($.prose_text, $.prose_braces)), "}"),

    prose_text: ($) => /[^{}]+/,

    property: ($) => seq($.property_key, "=", $.value),

    property_key: ($) => $.identifier,

    value: ($) =>
      choice($.string, $.number, $.boolean, $.reference, $.symbol, $.list, $.object),

    // `ref:(Name)` — a reference to another instance.
    reference: ($) => seq("ref", ":", "(", $.reference_name, ")"),

    reference_name: ($) => $.identifier,

    // A bare identifier value: a symbol reference (`sequence = DecimalNumericSequence`).
    symbol: ($) => $.identifier,

    boolean: ($) => choice("true", "false"),

    number: ($) => /-?[0-9]+/,

    // `[ a, b, c ]`, commas between items, trailing comma allowed.
    list: ($) =>
      seq("[", optional(seq($.value, repeat(seq(",", $.value)), optional(","))), "]"),

    // A nested object value: `condition = { type = "…" threshold = 1 }`.
    object: ($) => seq("{", repeat($._attribute), "}"),

    identifier: ($) => /[A-Za-z_][A-Za-z0-9_]*/,

    // Quoted strings with backslash escapes (multiline strings accepted).
    string: ($) => /"(\\.|[^"\\])*"/,

    // `//` line comment to the end of the line.
    comment: ($) => token(seq("//", /[^\n\r]*/)),
  },
});
