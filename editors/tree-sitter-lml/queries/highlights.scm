; LML (source.lml) highlight queries (kaleidl/kaleidl-ts#124).
;
; Standard tree-sitter highlight captures (Neovim, Zed, Emacs and other
; tree-sitter consumers). Helix uses its own scope names; see the README.

; Keywords: the structural words of LML.
[
  "instance"
  "override"
  "import"
  "isa"
  "ref"
  "definition"
] @keyword

; Model types (LabelStyle, Labeller, LabelTemplate, …) and the instance
; names an instance header declares.
(type) @type
(instance_name) @type.definition

; References to instances: the name inside `ref:(Name)` and a bare
; identifier value (`sequence = DecimalNumericSequence`).
(reference_name) @type
(symbol) @type

; Property keys (`pattern`, `context`, `sequence`, …).
(property_key) @property

; Literals.
(string) @string
(number) @number
(boolean) @constant.builtin.boolean

; `definition { … }` prose block text.
(prose_text) @string

; `//` line comments.
(comment) @comment

; Punctuation and operators.
"{" @punctuation.bracket
"}" @punctuation.bracket
"[" @punctuation.bracket
"]" @punctuation.bracket
"(" @punctuation.bracket
")" @punctuation.bracket
"=" @operator
"<" @operator
"," @punctuation.delimiter
":" @punctuation.delimiter
";" @punctuation.delimiter
