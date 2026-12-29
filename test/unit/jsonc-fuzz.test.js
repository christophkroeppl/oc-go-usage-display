import { test } from "node:test";
import assert from "node:assert/strict";
import { editTopLevelArrayText, parseJsonc, sanitizeJsonc } from "../../bin/jsonc.js";

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STRING_PIECES = ["plain", "with,commas", "brackets][}{", "emoji-\u{1F600}\u{1F680}", 'quote"inside', "back\\slash", "spec-\u{1F525}", ""];

function randomString(rand) {
  const count = 1 + Math.floor(rand() * 3);
  let out = "";
  for (let i = 0; i < count; i++) out += STRING_PIECES[Math.floor(rand() * STRING_PIECES.length)];
  return out;
}

function randomEntry(rand) {
  const kind = rand();
  if (kind < 0.55) return randomString(rand);
  if (kind < 0.8) return [randomString(rand), { sidebar: rand() < 0.5, note: randomString(rand) }];
  if (kind < 0.9) return [randomString(rand)];
  return [randomString(rand), { sidebar: true }, "extra"];
}

test("seeded fuzz: single-entry edits preserve comments, CRLF, BOM, emoji, and parse as intended", () => {
  const rand = mulberry32(0xc0ffee);
  for (let iter = 0; iter < 300; iter++) {
    const newline = rand() < 0.5 ? "\r\n" : "\n";
    const bom = rand() < 0.3 ? "\uFEFF" : "";
    const entryCount = Math.floor(rand() * 5);
    const entries = Array.from({ length: entryCount }, () => randomEntry(rand));
    const comments = [];
    let commentSeq = 0;
    const makeComment = () => {
      commentSeq += 1;
      const marker = `c${iter}-${commentSeq}-${"\u{1F600}"}`;
      comments.push(marker);
      return rand() < 0.5 ? `/* ${marker}, ] } */` : `// ${marker}, ] }`;
    };
    const spans = [];
    for (let i = 0; i < entryCount; i++) {
      spans.push({ before: rand() < 0.6 ? `${makeComment()}${newline}` : "", text: JSON.stringify(entries[i]) });
    }
    const tailComment = entryCount > 0 && rand() < 0.6 ? `${makeComment()}${newline}` : "";
    const trailingComma = rand() < 0.5 && entryCount > 0 ? "," : "";
    const otherKeys = [
      `"name": ${JSON.stringify(randomString(rand))}`,
      `"count": ${Math.floor(rand() * 100)}`,
      `"nested": {"emoji": ${JSON.stringify("\u{1F600}")}}`,
    ];
    const body = spans.map((span) => `    ${span.before}    ${span.text}`).join(`,${newline}`);
    const pluginText = `  "plugin": [${entryCount > 0 ? `${newline}${body}${trailingComma ? "," : ""}${newline}    ${tailComment}` : ""}  ]`;
    const text = `${bom}{${newline}    ${otherKeys.join(`,${newline}    `)},${newline}${pluginText}${newline}}${newline}`;

    assert.equal(sanitizeJsonc(text).length, text.length, `iter ${iter}: sanitiser must preserve UTF-16 length`);
    const parsedBefore = parseJsonc(text, "fuzz.jsonc");
    assert.deepEqual(parsedBefore.plugin, entries, `iter ${iter}: generated document must parse as intended`);

    const operations = ["append", "remove", "replace"];
    const operation = operations[Math.floor(rand() * operations.length)];
    const index = entryCount > 0 ? Math.floor(rand() * entryCount) : 0;
    const replacement = randomEntry(rand);
    const expected = [...entries];
    if (operation === "append") expected.push(replacement);
    else if (entryCount === 0) continue;
    else if (operation === "remove") expected.splice(index, 1);
    else expected[index] = replacement;

    const result = editTopLevelArrayText(text, "plugin", "fuzz.jsonc", (current) => {
      if (operation === "append") return [...current, replacement];
      if (operation === "remove") return current.filter((_, i) => i !== index);
      return current.map((entry, i) => (i === index ? replacement : entry));
    });

    const parsedAfter = parseJsonc(result.text, "fuzz.jsonc");
    assert.deepEqual(parsedAfter.plugin, expected, `iter ${iter} (${operation} @${index}): ${JSON.stringify(text)}`);
    assert.equal(parsedAfter.name, parsedBefore.name, `iter ${iter}: other keys unchanged`);
    assert.equal(parsedAfter.count, parsedBefore.count, `iter ${iter}: other keys unchanged`);
    assert.deepEqual(parsedAfter.nested, parsedBefore.nested, `iter ${iter}: other keys unchanged`);
    for (const marker of comments) {
      assert.ok(result.text.includes(marker), `iter ${iter} (${operation}): comment ${marker} must survive in ${JSON.stringify(result.text)}`);
    }
  }
});

test("the editor rejects comma errors and duplicate target keys without producing output", () => {
  for (const bad of ['{"plugin":[,]}', '{"plugin":[, "a"]}', '{"plugin":["a",,"b"]}', '{"plugin":["a",,]}']) {
    assert.throws(() => parseJsonc(bad, "bad.jsonc"), /cannot parse bad\.jsonc/, bad);
    assert.throws(() => editTopLevelArrayText(bad, "plugin", "bad.jsonc", (v) => v), /cannot parse bad\.jsonc/, bad);
  }
  assert.throws(
    () => editTopLevelArrayText('{"plugin":[],"a":1,"plugin":[]}', "plugin", "bad.jsonc", (v) => v),
    /duplicate top-level key "plugin"/,
  );
  const unrelated = editTopLevelArrayText('{"a":1,"a":2,"plugin":["x"]}', "plugin", "ok.jsonc", (v) => [...v, "y"]);
  assert.deepEqual(parseJsonc(unrelated.text, "ok.jsonc").plugin, ["x", "y"]);
});

test("replacing neighbouring entries keeps the comments between them", () => {
  const text = '{\n  "plugin": [\n    "a", // first\n    "b", /* mid */ "c", // last\n    "keep",\n  ],\n}\n';
  for (const next of [
    ["x", "y", "z", "keep"],
    ["x", "keep"],
    ["x", "y", "z", "w", "keep"],
    ["x", ["y", { sidebar: false }], "keep"],
  ]) {
    const result = editTopLevelArrayText(text, "plugin", "config.jsonc", () => next);
    assert.deepStrictEqual(parseJsonc(result.text, "config.jsonc").plugin, next);
    for (const comment of ["// first", "/* mid */", "// last"]) {
      assert.ok(result.text.includes(comment), `${comment} lost for ${JSON.stringify(next)}:\n${result.text}`);
    }
  }
});
