function fail(message) {
  throw new Error(message.startsWith("oc-go-usage-display: ") ? message : `oc-go-usage-display: ${message}`);
}


export function sanitizeJsonc(text) {
  const chars = text.split("");
  let inString = false;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const next = chars[i + 1];
    if (lineComment) {
      if (ch === "\n" || ch === "\r") lineComment = false;
      else chars[i] = " ";
      continue;
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        chars[i] = " ";
        chars[i + 1] = " ";
        i++;
        blockComment = false;
      } else if (ch !== "\n" && ch !== "\r") chars[i] = " ";
      continue;
    }
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === "\uFEFF") {
      chars[i] = " ";
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "/" && next === "/") {
      chars[i] = " ";
      chars[i + 1] = " ";
      i++;
      lineComment = true;
      continue;
    }
    if (ch === "/" && next === "*") {
      chars[i] = " ";
      chars[i + 1] = " ";
      i++;
      blockComment = true;
      continue;
    }
  }
  inString = false;
  escaped = false;
  let prevSignificant = null;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') {
        inString = false;
        prevSignificant = '"';
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (/\s/.test(ch)) continue;
    if (ch === ",") {
      const valueBefore =
        prevSignificant !== null &&
        prevSignificant !== "[" &&
        prevSignificant !== "{" &&
        prevSignificant !== "," &&
        prevSignificant !== ":";
      if (!valueBefore) throw new Error("cannot parse as JSON/JSONC: unexpected comma");
      let j = i + 1;
      while (j < chars.length && /\s/.test(chars[j])) j++;
      if (chars[j] === "]" || chars[j] === "}") chars[i] = " ";
      prevSignificant = ",";
      continue;
    }
    prevSignificant = ch;
  }
  return chars.join("");
}

export function parseJsonc(text, filePath) {
  try {
    return JSON.parse(sanitizeJsonc(text));
  } catch {
    fail(`cannot parse ${filePath} as JSON/JSONC`);
  }
}

function skipWs(text, i) {
  while (i < text.length && /\s/.test(text[i])) i++;
  return i;
}

function scanString(text, i) {
  let escaped = false;
  for (let j = i + 1; j < text.length; j++) {
    const ch = text[j];
    if (escaped) escaped = false;
    else if (ch === "\\") escaped = true;
    else if (ch === '"') return j + 1;
  }
  return text.length;
}

function scanValue(text, i) {
  const ch = text[i];
  if (ch === '"') return scanString(text, i);
  if (ch === "{" || ch === "[") {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let j = i; j < text.length; j++) {
      const c = text[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if (c === "{" || c === "[") depth++;
      else if (c === "}" || c === "]") {
        depth--;
        if (depth === 0) return j + 1;
      }
    }
    return text.length;
  }
  let j = i;
  while (j < text.length && !/[\s,\]}]/.test(text[j])) j++;
  return j;
}

function parseElements(sanitized, arrayStart, arrayEnd, filePath) {
  const elements = [];
  let i = arrayStart + 1;
  let expectingValue = true;
  while (i < arrayEnd) {
    i = skipWs(sanitized, i);
    if (i >= arrayEnd) break;
    if (sanitized[i] === ",") {
      if (expectingValue) fail(`cannot parse ${filePath} as JSON/JSONC`);
      expectingValue = true;
      i++;
      continue;
    }
    if (!expectingValue) fail(`cannot parse ${filePath} as JSON/JSONC`);
    const start = i;
    const end = scanValue(sanitized, i);
    let value;
    try {
      value = JSON.parse(sanitized.slice(start, end));
    } catch {
      fail(`cannot parse ${filePath} as JSON/JSONC`);
    }
    elements.push({ start, end, value });
    expectingValue = false;
    i = end;
  }
  return elements;
}

export function locateTopLevelArray(text, key, filePath) {
  let sanitized;
  try {
    sanitized = sanitizeJsonc(text);
  } catch {
    fail(`cannot parse ${filePath} as JSON/JSONC`);
  }
  let i = skipWs(sanitized, 0);
  if (sanitized[i] !== "{") fail(`${filePath} is not an object`);
  const objectStart = i;
  i++;
  let seenTarget = false;
  let lastValueEnd = null;
  let objectEnd = sanitized.length - 1;
  let empty = true;
  let found = null;
  while (true) {
    i = skipWs(sanitized, i);
    if (i >= sanitized.length) fail(`cannot parse ${filePath} as JSON/JSONC`);
    if (sanitized[i] === "}") {
      objectEnd = i;
      break;
    }
    if (sanitized[i] !== '"') fail(`cannot parse ${filePath} as JSON/JSONC`);
    const keyEnd = scanString(sanitized, i);
    let name;
    try {
      name = JSON.parse(sanitized.slice(i, keyEnd));
    } catch {
      fail(`cannot parse ${filePath} as JSON/JSONC`);
    }
    if (name === key && seenTarget) fail(`duplicate top-level key "${name}" in ${filePath}`);
    if (name === key) seenTarget = true;
    empty = false;
    i = skipWs(sanitized, keyEnd);
    if (sanitized[i] !== ":") fail(`cannot parse ${filePath} as JSON/JSONC`);
    i = skipWs(sanitized, i + 1);
    const valueStart = i;
    const valueEnd = scanValue(sanitized, i);
    if (name === key) {
      if (sanitized[valueStart] !== "[") fail(`"${key}" in ${filePath} is not an array`);
      const arrayEnd = valueEnd - 1;
      found = {
        found: true,
        sanitized,
        objectStart,
        objectEnd: findObjectEnd(sanitized, objectStart),
        arrayStart: valueStart,
        arrayEnd,
        elements: parseElements(sanitized, valueStart, arrayEnd, filePath),
      };
    }
    lastValueEnd = valueEnd;
    i = skipWs(sanitized, valueEnd);
    if (sanitized[i] === ",") {
      i++;
      continue;
    }
    if (sanitized[i] === "}") {
      objectEnd = i;
      break;
    }
    fail(`cannot parse ${filePath} as JSON/JSONC`);
  }
  if (found !== null) return found;
  return { found: false, sanitized, objectStart, objectEnd, lastValueEnd, empty };
}

function findObjectEnd(sanitized, objectStart) {
  return scanValue(sanitized, objectStart) - 1;
}

export function checkTopLevelArray(text, key, filePath) {
  const located = locateTopLevelArray(text, key, filePath);
  return located;
}

function serialized(value) {
  return JSON.stringify(value);
}

function sameArray(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (serialized(a[i]) !== serialized(b[i])) return false;
  }
  return true;
}

function lcsMatches(oldValues, newValues) {
  const n = oldValues.length;
  const m = newValues.length;
  const dp = Array.from({ length: n + 1 }, () => Array.from({ length: m + 1 }, () => 0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (serialized(oldValues[i]) === serialized(newValues[j])) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const matches = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (serialized(oldValues[i]) === serialized(newValues[j])) {
      matches.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return matches;
}

function indentOf(text) {
  const match = text.match(/\n([ \t]+)"/);
  return match ? match[1] : "  ";
}

function verifyEdited(originalText, resultText, key, nextValues, filePath) {
  let expected;
  let actual;
  try {
    expected = { ...parseJsonc(originalText, filePath), [key]: nextValues };
    actual = parseJsonc(resultText, filePath);
  } catch {
    fail(`edited ${filePath} failed verification; file left unchanged`);
  }
  if (serialized(actual) !== serialized(expected)) {
    fail(`edited ${filePath} failed verification; file left unchanged`);
  }
}

export function editTopLevelArrayText(text, key, filePath, updater) {
  const located = locateTopLevelArray(text, key, filePath);
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  if (!located.found) {
    const current = [];
    const next = updater(current);
    if (next === null || next === undefined || next.length === 0 || sameArray(current, next)) {
      return { text, changed: false };
    }
    const indent = indentOf(text);
    const entryText = `${JSON.stringify(key)}: ${JSON.stringify(next)}`;
    let insertAt;
    let insertion;
    if (located.empty || located.lastValueEnd === null) {
      insertAt = located.objectEnd;
      const interior = text.slice(located.objectStart + 1, located.objectEnd);
      insertion = interior.includes("\n") ? `${indent}${entryText}${newline}` : entryText;
    } else {
      insertAt = located.lastValueEnd;
      insertion = `,${newline}${indent}${entryText}`;
    }
    const resultText = text.slice(0, insertAt) + insertion + text.slice(insertAt);
    verifyEdited(text, resultText, key, next, filePath);
    return { text: resultText, changed: true };
  }
  const elements = located.elements;
  const oldValues = elements.map((element) => element.value);
  const nextValues = updater(oldValues);
  if (nextValues === null || nextValues === undefined || sameArray(oldValues, nextValues)) {
    return { text, changed: false };
  }
  const matches = lcsMatches(oldValues, nextValues);
  const edits = [];
  const boundaries = [[-1, -1], ...matches, [oldValues.length, nextValues.length]];
  for (let b = 0; b + 1 < boundaries.length; b++) {
    const [oldPrev, newPrev] = boundaries[b];
    const [oldNext, newNext] = boundaries[b + 1];
    const oldSlice = [];
    for (let k = oldPrev + 1; k < oldNext; k++) oldSlice.push(k);
    const newSlice = [];
    for (let k = newPrev + 1; k < newNext; k++) newSlice.push(nextValues[k]);
    if (oldSlice.length === 0 && newSlice.length === 0) continue;
    const joined = newSlice.map((value) => serialized(value)).join(", ");
    if (oldSlice.length > 0 && newSlice.length > 0) {
      // Replace entry by entry, never the whole span: the text between two
      // replaced entries can hold the user's comments.
      const paired = Math.min(oldSlice.length, newSlice.length);
      for (let k = 0; k < paired; k++) {
        const element = elements[oldSlice[k]];
        const values = k === paired - 1 ? newSlice.slice(k) : [newSlice[k]];
        edits.push({
          start: element.start,
          end: element.end,
          replacement: values.map((value) => serialized(value)).join(", "),
        });
      }
      for (let k = paired; k < oldSlice.length; k++) {
        const element = elements[oldSlice[k]];
        const comma = located.sanitized.indexOf(",", elements[oldSlice[k] - 1].end);
        edits.push({ start: comma, end: comma + 1, replacement: "" });
        edits.push({ start: element.start, end: element.end, replacement: "" });
      }
    } else if (oldSlice.length > 0) {
      const commaBetween = (from, to) => {
        const at = located.sanitized.indexOf(",", from);
        return at !== -1 && at < to ? at : null;
      };
      const removeCommaAt = (at) => {
        if (at !== null) edits.push({ start: at, end: at + 1, replacement: "" });
      };
      for (const idx of oldSlice) {
        edits.push({ start: elements[idx].start, end: elements[idx].end, replacement: "" });
      }
      for (let k = 0; k + 1 < oldSlice.length; k++) {
        removeCommaAt(commaBetween(elements[oldSlice[k]].end, elements[oldSlice[k + 1]].start));
      }
      if (oldPrev >= 0) {
        removeCommaAt(commaBetween(elements[oldPrev].end, elements[oldSlice[0]].start));
      } else if (oldNext < oldValues.length) {
        removeCommaAt(commaBetween(elements[oldSlice[oldSlice.length - 1]].end, elements[oldNext].start));
      } else {
        const lastEnd = elements[oldSlice[oldSlice.length - 1]].end;
        let scan = lastEnd;
        while (scan < located.arrayEnd) {
          if (/\s/.test(text[scan])) {
            scan++;
            continue;
          }
          if (text[scan] === "/" && text[scan + 1] === "/") {
            const nl = text.indexOf("\n", scan);
            scan = nl === -1 ? located.arrayEnd : nl;
            continue;
          }
          if (text[scan] === "/" && text[scan + 1] === "*") {
            const close = text.indexOf("*/", scan + 2);
            scan = close === -1 ? located.arrayEnd : close + 2;
            continue;
          }
          break;
        }
        if (text[scan] === ",") edits.push({ start: scan, end: scan + 1, replacement: "" });
      }
    } else if (oldPrev >= 0) {
      edits.push({
        start: elements[oldPrev].end,
        end: elements[oldPrev].end,
        replacement: `, ${joined}`,
      });
    } else if (oldNext < oldValues.length) {
      edits.push({
        start: elements[oldNext].start,
        end: elements[oldNext].start,
        replacement: `${joined}, `,
      });
    } else {
      edits.push({ start: located.arrayEnd, end: located.arrayEnd, replacement: joined });
    }
  }
  let result = text;
  edits.sort((a, b) => b.start - a.start);
  for (const edit of edits) {
    result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
  }
  verifyEdited(text, result, key, nextValues, filePath);
  return { text: result, changed: result !== text };
}
