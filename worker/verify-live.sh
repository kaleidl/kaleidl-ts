#!/bin/sh
# Post-deploy verification for the hosted kaleidl API + MCP Worker
# (kaleidl/kaleidl-ts#172; the deployment itself is owner-gated
# kaleidl/kaleidl-ts#164).
#
#   sh worker/verify-live.sh [--base URL]
#
# Sends live HTTP requests to a deployed Worker (default
# https://api.kaleidl.org) and checks the API contract end to end:
#
#   GET  /health          status ok, version = package.json's version
#   GET  /openapi.json    the OpenAPI 3.2 description with the Worker routes
#   GET  /mcp/server-card the MCP Server Card (SEP-2127): media type, name,
#                         version, CORS, cache and ETag headers
#   GET  /conventions     the 7 built-in conventions
#   GET  /flavors         the 36 built-in flavors
#   POST /label           clause labels under a small ISO-style profile
#   POST /lint-document   reports a dangling target in a content tree
#   POST /label-report    error-tolerant labeling report
#   POST /mcp             server/discover (2026-07-28 era) and
#                         tools/call label_document (2026-07-28 era)
#
# Requires curl and node (>= 22, the repository's runtime) for JSON.
# Exits 0 when every check passes, 1 with a readable report when any
# check fails (the base URL being unreachable aborts after /health), and
# 2 on a usage or environment error.
#
# Runnable against a local Worker (`cd worker && npx wrangler dev`):
#
#   sh worker/verify-live.sh --base http://localhost:8787
set -eu

usage() {
  cat <<'USAGE'
Usage: sh worker/verify-live.sh [--base URL]

Verifies a deployed kaleidl API Worker (default https://api.kaleidl.org).
Options:
  --base URL   base URL of the Worker (default: https://api.kaleidl.org)
  -h, --help   show this help
USAGE
}

BASE="https://api.kaleidl.org"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --base)
      if [ "$#" -lt 2 ]; then
        echo "verify-live: --base requires a URL" >&2
        exit 2
      fi
      BASE=$2
      shift 2
      ;;
    --base=*)
      BASE=${1#--base=}
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "verify-live: unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

case "$BASE" in
  http://*|https://*) ;;
  *)
    echo "verify-live: --base must be an http(s) URL, got: $BASE" >&2
    exit 2
    ;;
esac
# Trim trailing slashes so paths concatenate cleanly.
while [ "${BASE%/}" != "$BASE" ]; do
  BASE=${BASE%/}
done
case "$BASE" in
  http://*|https://*) ;;
  *)
    echo "verify-live: --base must name a host, got: $BASE" >&2
    exit 2
    ;;
esac

if ! command -v curl >/dev/null 2>&1; then
  echo "verify-live: curl is required" >&2
  exit 2
fi
if ! command -v node >/dev/null 2>&1; then
  echo "verify-live: node (>= 22) is required for JSON checks" >&2
  exit 2
fi

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PACKAGE_JSON="$SCRIPT_DIR/../package.json"
if [ ! -f "$PACKAGE_JSON" ]; then
  echo "verify-live: cannot find package.json at $PACKAGE_JSON" >&2
  exit 2
fi
if ! EXPECTED_VERSION=$(node -e '
  const fs = require("node:fs");
  process.stdout.write(String(JSON.parse(fs.readFileSync(process.argv[1], "utf8")).version));
' "$PACKAGE_JSON"); then
  echo "verify-live: cannot read the expected version from $PACKAGE_JSON" >&2
  exit 2
fi

WORK=$(mktemp -d "${TMPDIR:-/tmp}/kaleidl-verify-live.XXXXXX")
trap 'rm -rf "$WORK"' EXIT HUP INT TERM

BODY="$WORK/body"
HEADERS="$WORK/headers"
CURL_ERR="$WORK/curl.err"
JSON_ERR="$WORK/json.err"
HTTP_STATUS="000"
JSON_VALUE=""
HEADER_VALUE=""

# The small ISO-style profile and document the POST checks label: clauses
# number %n and reference as "Clause %n" (the ISO first-level reference
# rule), and the document is the quickstart tree (a document with two
# top-level clauses and a subclause).
cat > "$WORK/profile.lml" <<'LML'
LabelStyle "ISOClauseStyle" {
  name = "ISO clause style"
  definition "A minimal ISO-style label style for the live verification probe."
  labellers = ["id:clause_labeller"]
  sequences = [DecimalNumericSequence]
  templates = [ClauseTemplate, ClauseReferenceTemplate]
  contexts = [DocumentContext]
}

LabelContext "DocumentContext" {
  name = "document"
  definition "Top-level document context"
}

NumericSequence "DecimalNumericSequence" {
  format = "decimal"
  definition "The clause counter"
}

LabelTemplate "ClauseTemplate" {
  pattern = "%n"
  direction = "ltr"
  definition "The bare clause value"
}

LabelTemplate "ClauseReferenceTemplate" {
  pattern = "Clause %n"
  direction = "ltr"
  definition "The clause reference form carries the term word"
}

Labeller "ClauseLabeller" {
  id = "clause_labeller"
  sequence = ref:(DecimalNumericSequence)
  context = ref:(DocumentContext)
  type = "clause"
  template = ref:(ClauseTemplate)
  global_template = ref:(ClauseReferenceTemplate)
  definition "Numbers top-level clauses"
}
LML

cat > "$WORK/document.json" <<'JSON'
{
  "root": {
    "type": "document",
    "id": "doc",
    "context": "DocumentContext",
    "children": [
      {
        "type": "clause",
        "id": "scope",
        "context": "ClauseContext",
        "children": [
          { "type": "subclause", "id": "general", "context": "ClauseContext" }
        ]
      },
      { "type": "clause", "id": "requirements", "context": "ClauseContext" }
    ]
  }
}
JSON

# Build every JSON request body once; node does the JSON escaping of the
# profile source and the document tree.
node -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const dir = process.argv[1];
  const write = (name, value) =>
    fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  const profile = fs.readFileSync(path.join(dir, "profile.lml"), "utf8");
  const document = JSON.parse(fs.readFileSync(path.join(dir, "document.json"), "utf8"));
  write("label-request.json", { profile, document });
  write("label-report-request.json", { profile, document });
  write("lint-document-request.json", {
    document: {
      root: {
        type: "document",
        id: "doc",
        children: [{ type: "clause", id: "c1", target: "ghost" }],
      },
    },
  });
  const meta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "kaleidl-verify-live", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  write("mcp-discover-request.json", {
    jsonrpc: "2.0",
    id: 1,
    method: "server/discover",
    params: { _meta: meta },
  });
  write("mcp-label-request.json", {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "label_document", arguments: { profile, document }, _meta: meta },
  });
' "$WORK"

# request METHOD PATH DATA_FILE [CURL_ARGS...]
# Sends a request to $BASE: the response body lands in $BODY, the response
# headers in $HEADERS, the status in $HTTP_STATUS, curl's stderr in
# $CURL_ERR. DATA_FILE "" sends no body; any remaining arguments are passed
# to curl (e.g. extra -H headers). Returns 1 when curl itself fails (DNS,
# connection, timeout).
request() {
  _method=$1
  _path=$2
  _data=$3
  shift 3
  : > "$CURL_ERR"
  : > "$JSON_ERR"
  : > "$HEADERS"
  if [ -n "$_data" ]; then
    HTTP_STATUS=$(curl -sS --connect-timeout 10 --max-time 30 \
      -D "$HEADERS" -o "$BODY" -w '%{http_code}' -X "$_method" \
      -H 'content-type: application/json' \
      "$@" --data-binary "@$_data" "$BASE$_path" 2>"$CURL_ERR") || {
      HTTP_STATUS="000"
      return 1
    }
  else
    HTTP_STATUS=$(curl -sS --connect-timeout 10 --max-time 30 \
      -D "$HEADERS" -o "$BODY" -w '%{http_code}' -X "$_method" \
      "$@" "$BASE$_path" 2>"$CURL_ERR") || {
      HTTP_STATUS="000"
      return 1
    }
  fi
  return 0
}

# header_value NAME — prints the value of response header NAME from the
# last response's $HEADERS (case-insensitive, trailing CR stripped); ""
# when the header is absent.
header_value() {
  HEADER_VALUE=""
  if [ ! -s "$HEADERS" ]; then
    return 0
  fi
  HEADER_VALUE=$(tr -d '\r' < "$HEADERS" | grep -i "^$1:" | tail -n 1 | sed 's/^[^:]*:[[:space:]]*//' || true)
  return 0
}

# json_get EXPR [EXPECTED] — evaluates the JavaScript expression EXPR over
# the parsed response body (`d`) and the expected package version
# (`expected`), printing the result ("" for null/undefined). Returns 1
# when the body is not JSON or the expression throws.
json_get() {
  JSON_VALUE=""
  if JSON_VALUE=$(node -e '
    const fs = require("node:fs");
    let d;
    try {
      d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    } catch (error) {
      console.error("invalid JSON: " + error.message);
      process.exit(1);
    }
    const value = new Function("d", "expected", "return (" + process.argv[2] + ");")(
      d,
      process.argv[3],
    );
    if (value !== undefined && value !== null) {
      process.stdout.write(typeof value === "string" ? value : JSON.stringify(value));
    }
  ' "$BODY" "$1" "${2:-}" 2>"$JSON_ERR"); then
    return 0
  fi
  JSON_VALUE=""
  return 1
}

CHECKS=0
FAILURES=0

pass() {
  CHECKS=$((CHECKS + 1))
  printf 'ok   %s\n' "$1"
}

fail() {
  CHECKS=$((CHECKS + 1))
  FAILURES=$((FAILURES + 1))
  printf 'FAIL %s\n' "$1"
  if [ "$#" -gt 1 ] && [ -n "$2" ]; then
    printf '     %s\n' "$2"
  fi
}

# response_detail — one-line description of the last response for a
# failure report: curl's error, the HTTP status, a body snippet and any
# JSON error.
response_detail() {
  _detail=""
  if [ -s "$CURL_ERR" ]; then
    _detail=$(tr '\n' ' ' < "$CURL_ERR")
  fi
  if [ "$HTTP_STATUS" != "000" ]; then
    _detail="${_detail:+$_detail; }HTTP $HTTP_STATUS"
  fi
  if [ -s "$BODY" ]; then
    _snippet=$(tr '\n' ' ' < "$BODY" | cut -c 1-300)
    _detail="${_detail:+$_detail; }body: $_snippet"
  fi
  if [ -s "$JSON_ERR" ]; then
    _detail="${_detail:+$_detail; }$(tr '\n' ' ' < "$JSON_ERR")"
  fi
  printf '%s' "${_detail:-no response}"
}

printf 'verify-live: checking %s (package version %s)\n' "$BASE" "$EXPECTED_VERSION"

# --- GET /health -----------------------------------------------------------
# The first request: an unreachable base aborts the run (nothing else can
# succeed), while a wrong answer is reported and the remaining checks run.
if ! request GET /health ""; then
  fail "GET /health" "$(response_detail)"
  printf '\nverify-live: %s is not reachable; aborting\n' "$BASE"
  printf '%d check(s), %d failure(s)\n' "$CHECKS" "$FAILURES"
  exit 1
fi
if [ "$HTTP_STATUS" != "200" ]; then
  fail "GET /health" "$(response_detail)"
elif ! json_get 'd !== null && typeof d === "object" && typeof d.status === "string" && typeof d.version === "string" ? d.status + "|" + d.version : ""' "$EXPECTED_VERSION"; then
  fail "GET /health" "not a JSON health object: $(response_detail)"
elif [ "$JSON_VALUE" != "ok|$EXPECTED_VERSION" ]; then
  fail "GET /health" "expected status ok and version $EXPECTED_VERSION, got \"$JSON_VALUE\": $(response_detail)"
else
  pass "GET /health — status ok, version $EXPECTED_VERSION"
fi

# --- GET /openapi.json -----------------------------------------------------
if ! request GET /openapi.json ""; then
  fail "GET /openapi.json" "$(response_detail)"
elif [ "$HTTP_STATUS" != "200" ]; then
  fail "GET /openapi.json" "$(response_detail)"
elif ! json_get 'd !== null && typeof d === "object" && typeof d.openapi === "string" ? d.openapi : ""'; then
  fail "GET /openapi.json" "not a JSON OpenAPI description: $(response_detail)"
elif [ "${JSON_VALUE#3.2.}" = "$JSON_VALUE" ]; then
  fail "GET /openapi.json" "expected an OpenAPI 3.2 document, got openapi \"$JSON_VALUE\""
elif ! json_get 'd !== null && typeof d === "object" && d.paths && typeof d.paths === "object" && d.paths["/label"] && d.paths["/mcp"] && d.paths["/mcp/server-card"] ? "routes" : "missing /label, /mcp or /mcp/server-card"'; then
  fail "GET /openapi.json" "$(response_detail)"
elif [ "$JSON_VALUE" != "routes" ]; then
  fail "GET /openapi.json" "the description is $JSON_VALUE"
else
  pass "GET /openapi.json — OpenAPI 3.2 description with the Worker routes"
fi

# --- GET /mcp/server-card --------------------------------------------------
if ! request GET /mcp/server-card ""; then
  fail "GET /mcp/server-card" "$(response_detail)"
elif [ "$HTTP_STATUS" != "200" ]; then
  fail "GET /mcp/server-card" "$(response_detail)"
elif ! json_get '(() => {
  if (!d || typeof d !== "object") return "not a JSON object";
  const remotes = Array.isArray(d.remotes) ? d.remotes : [];
  const first = remotes[0] || {};
  return [
    d.$schema,
    d.name,
    d.version,
    remotes.length,
    first.type,
    first.url,
  ].join("|");
})()'; then
  fail "GET /mcp/server-card" "not JSON: $(response_detail)"
elif [ "$JSON_VALUE" != "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json|io.github.kaleidl/kaleidl|$EXPECTED_VERSION|1|streamable-http|https://api.kaleidl.org/mcp" ]; then
  fail "GET /mcp/server-card" "expected the SEP-2127 card (schema, name io.github.kaleidl/kaleidl, version $EXPECTED_VERSION, one streamable-http remote at https://api.kaleidl.org/mcp), got $JSON_VALUE: $(response_detail)"
else
  header_value content-type
  _ct=$HEADER_VALUE
  header_value etag
  _etag=$HEADER_VALUE
  header_value access-control-allow-origin
  _acao=$HEADER_VALUE
  header_value access-control-expose-headers
  _expose=$HEADER_VALUE
  header_value cache-control
  _cache=$HEADER_VALUE
  if [ "$_ct" != "application/mcp-server-card+json" ]; then
    fail "GET /mcp/server-card" "expected Content-Type application/mcp-server-card+json, got \"$_ct\""
  elif [ -z "$_etag" ]; then
    fail "GET /mcp/server-card" "missing ETag header"
  elif [ "$_acao" != "*" ]; then
    fail "GET /mcp/server-card" "expected Access-Control-Allow-Origin *, got \"$_acao\""
  elif [ "$(printf '%s' "$_expose" | tr 'A-Z' 'a-z')" != "etag" ]; then
    fail "GET /mcp/server-card" "expected Access-Control-Expose-Headers ETag, got \"$_expose\""
  elif [ "$_cache" != "public, max-age=3600" ]; then
    fail "GET /mcp/server-card" "expected Cache-Control public, max-age=3600, got \"$_cache\""
  else
    pass "GET /mcp/server-card — SEP-2127 card, version $EXPECTED_VERSION, CORS/ETag headers"
  fi
fi

# --- GET /conventions ------------------------------------------------------
if ! request GET /conventions ""; then
  fail "GET /conventions" "$(response_detail)"
elif [ "$HTTP_STATUS" != "200" ]; then
  fail "GET /conventions" "$(response_detail)"
elif ! json_get '(() => {
  if (!d || !Array.isArray(d.conventions)) return "no conventions array";
  const bad = d.conventions.filter((c) => !c || typeof c.id !== "string" || c.id === "").length;
  if (bad > 0) return bad + " entr(ies) without an id";
  return String(d.conventions.length);
})()'; then
  fail "GET /conventions" "not JSON: $(response_detail)"
elif [ "$JSON_VALUE" != "7" ]; then
  fail "GET /conventions" "expected 7 conventions, got $JSON_VALUE: $(response_detail)"
else
  pass "GET /conventions — 7 conventions"
fi

# --- GET /flavors ----------------------------------------------------------
if ! request GET /flavors ""; then
  fail "GET /flavors" "$(response_detail)"
elif [ "$HTTP_STATUS" != "200" ]; then
  fail "GET /flavors" "$(response_detail)"
elif ! json_get '(() => {
  if (!d || !Array.isArray(d.flavors)) return "no flavors array";
  const bad = d.flavors.filter((f) => !f || typeof f.id !== "string" || f.id === "").length;
  if (bad > 0) return bad + " entr(ies) without an id";
  return String(d.flavors.length);
})()'; then
  fail "GET /flavors" "not JSON: $(response_detail)"
elif [ "$JSON_VALUE" != "36" ]; then
  fail "GET /flavors" "expected 36 flavors, got $JSON_VALUE: $(response_detail)"
else
  pass "GET /flavors — 36 flavors"
fi

# --- POST /label -----------------------------------------------------------
if ! request POST /label "$WORK/label-request.json"; then
  fail "POST /label" "$(response_detail)"
elif [ "$HTTP_STATUS" != "200" ]; then
  fail "POST /label" "$(response_detail)"
elif ! json_get '(() => {
  const labels = d && d.labels;
  if (!labels || typeof labels !== "object" || Array.isArray(labels)) return "no labels object";
  const ids = Object.keys(labels);
  if (ids.length === 0) return "labels are empty";
  const scope = labels.scope || {};
  const requirements = labels.requirements || {};
  const manifest = d.manifest && typeof d.manifest === "object" ? Object.keys(d.manifest).length : 0;
  return [ids.length, scope.assignment, scope.reference, requirements.assignment, requirements.reference, manifest].join("|");
})()'; then
  fail "POST /label" "not JSON: $(response_detail)"
elif [ "$JSON_VALUE" != "2|1|Clause 1|2|Clause 2|2" ]; then
  fail "POST /label" "expected scope 1/\"Clause 1\" and requirements 2/\"Clause 2\" with 2 manifest entries, got $JSON_VALUE: $(response_detail)"
else
  pass "POST /label — scope 1 (Clause 1), requirements 2 (Clause 2)"
fi

# --- POST /lint-document ---------------------------------------------------
if ! request POST /lint-document "$WORK/lint-document-request.json"; then
  fail "POST /lint-document" "$(response_detail)"
elif [ "$HTTP_STATUS" != "200" ]; then
  fail "POST /lint-document" "$(response_detail)"
elif ! json_get '(() => {
  if (!d || !Array.isArray(d.findings)) return "no findings array";
  const f = d.findings[0] || {};
  return [d.findings.length, f.code, f.severity, f.element].join("|");
})()'; then
  fail "POST /lint-document" "not JSON: $(response_detail)"
elif [ "$JSON_VALUE" != "1|dangling_target|error|c1" ]; then
  fail "POST /lint-document" "expected one dangling_target finding for c1, got $JSON_VALUE: $(response_detail)"
else
  pass "POST /lint-document — dangling_target reported for c1"
fi

# --- POST /label-report ----------------------------------------------------
if ! request POST /label-report "$WORK/label-report-request.json"; then
  fail "POST /label-report" "$(response_detail)"
elif [ "$HTTP_STATUS" != "200" ]; then
  fail "POST /label-report" "$(response_detail)"
elif ! json_get '(() => {
  const labels = d && d.labels;
  if (!labels || typeof labels !== "object" || Array.isArray(labels)) return "no labels object";
  if (!d.anchors || typeof d.anchors !== "object") return "no anchors object";
  if (!Array.isArray(d.errors)) return "no errors array";
  const scope = labels.scope || {};
  return [Object.keys(labels).length, scope.assignment, scope.reference, d.errors.length].join("|");
})()'; then
  fail "POST /label-report" "not JSON: $(response_detail)"
elif [ "$JSON_VALUE" != "2|1|Clause 1|0" ]; then
  fail "POST /label-report" "expected scope 1/\"Clause 1\", anchors and no errors, got $JSON_VALUE: $(response_detail)"
else
  pass "POST /label-report — scope 1 (Clause 1), anchors present, no errors"
fi

# --- POST /mcp server/discover (2026-07-28 era) ----------------------------
if ! request POST /mcp "$WORK/mcp-discover-request.json" \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: server/discover'; then
  fail "POST /mcp server/discover" "$(response_detail)"
elif [ "$HTTP_STATUS" != "200" ]; then
  fail "POST /mcp server/discover" "$(response_detail)"
elif ! json_get '(() => {
  const r = d && d.result;
  if (!r) return "no result";
  const versions = Array.isArray(r.supportedVersions) ? r.supportedVersions : [];
  const info = r._meta && r._meta["io.modelcontextprotocol/serverInfo"];
  return [
    d.jsonrpc === "2.0" ? "jsonrpc" : "no jsonrpc",
    r.resultType,
    versions.includes("2026-07-28") ? "2026-07-28" : "missing 2026-07-28",
    info && info.name === "kaleidl" ? "kaleidl" : "no serverInfo",
    info && info.version === expected ? "version " + expected : "version " + (info && info.version),
  ].join("|");
})()' "$EXPECTED_VERSION"; then
  fail "POST /mcp server/discover" "not JSON: $(response_detail)"
elif [ "$JSON_VALUE" != "jsonrpc|complete|2026-07-28|kaleidl|version $EXPECTED_VERSION" ]; then
  fail "POST /mcp server/discover" "expected resultType complete, 2026-07-28 supported and serverInfo kaleidl $EXPECTED_VERSION, got $JSON_VALUE: $(response_detail)"
else
  pass "POST /mcp server/discover — 2026-07-28 supported, serverInfo kaleidl $EXPECTED_VERSION"
fi

# --- POST /mcp tools/call label_document (2026-07-28 era) ------------------
if ! request POST /mcp "$WORK/mcp-label-request.json" \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: tools/call' \
  -H 'Mcp-Name: label_document'; then
  fail "POST /mcp tools/call label_document" "$(response_detail)"
elif [ "$HTTP_STATUS" != "200" ]; then
  fail "POST /mcp tools/call label_document" "$(response_detail)"
elif ! json_get '(() => {
  const r = d && d.result;
  if (!r) return "no result";
  if (r.isError) return "isError: " + ((r.content && r.content[0] && r.content[0].text) || "");
  const structured = r.structuredContent || {};
  const scope = structured.scope || {};
  const requirements = structured.requirements || {};
  let textScope = "unparsable text";
  try {
    textScope = JSON.parse(r.content[0].text).scope.assignment;
  } catch (error) {
    /* leave the failure marker */
  }
  return [
    d.jsonrpc === "2.0" ? "jsonrpc" : "no jsonrpc",
    r.resultType,
    scope.assignment,
    scope.reference,
    requirements.assignment,
    textScope,
  ].join("|");
})()'; then
  fail "POST /mcp tools/call label_document" "not JSON: $(response_detail)"
elif [ "$JSON_VALUE" != "jsonrpc|complete|1|Clause 1|2|1" ]; then
  fail "POST /mcp tools/call label_document" "expected structuredContent scope 1/\"Clause 1\", requirements 2 and matching text, got $JSON_VALUE: $(response_detail)"
else
  pass "POST /mcp tools/call label_document — scope 1 (Clause 1), requirements 2"
fi

printf '\n'
if [ "$FAILURES" -ne 0 ]; then
  printf 'verify-live: FAILED — %d of %d checks failed against %s\n' "$FAILURES" "$CHECKS" "$BASE"
  exit 1
fi
printf 'verify-live: all %d checks passed against %s\n' "$CHECKS" "$BASE"
