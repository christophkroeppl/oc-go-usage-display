import { fail } from "./cli-core.js";

export function sanitizeJsonc(text) {
  const chars = Array.from(text);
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
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch !== ",") continue;
    let j = i + 1;
    while (j < chars.length && /\s/.test(chars[j])) j++;
    if (chars[j] === "]" || chars[j] === "}") chars[i] = " ";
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
  while (i < arrayEnd) {
    i = skipWs(sanitized, i);
    if (i >= arrayEnd) break;
    if (sanitized[i] === ",") {
      i++;
      continue;
    }
    const start = i;
    const end = scanValue(sanitized, i);
    let value;
    try {
      value = JSON.parse(sanitized.slice(start, end));
    } catch {
      fail(`cannot parse ${filePath} as JSON/JSONC`);
    }
    elements.push({ start, end, value });
    i = end;
  }
  return elements;
}

export function locateTopLevelArray(text, key, filePath) {
  const sanitized = sanitizeJsonc(text);
  let i = skipWs(sanitized, 0);
  if (sanitized[i] !== "{") fail(`${filePath} is not an object`);
  const objectStart = i;
  i++;
  const seen = new Set();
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
    if (seen.has(name)) fail(`duplicate top-level key "${name}" in ${filePath}`);
    seen.add(name);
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
    return { text: text.slice(0, insertAt) + insertion + text.slice(insertAt), changed: true };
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
      edits.push({
        start: elements[oldSlice[0]].start,
        end: elements[oldSlice[oldSlice.length - 1]].end,
        replacement: joined,
      });
    } else if (oldSlice.length > 0) {
      if (oldPrev >= 0) {
        edits.push({
          start: elements[oldPrev].end,
          end: elements[oldSlice[oldSlice.length - 1]].end,
          replacement: "",
        });
      } else if (oldNext < oldValues.length) {
        edits.push({
          start: elements[oldSlice[0]].start,
          end: elements[oldNext].start,
          replacement: "",
        });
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
        const end = text[scan] === "," ? scan + 1 : lastEnd;
        edits.push({
          start: elements[oldSlice[0]].start,
          end,
          replacement: "",
        });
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
  return { text: result, changed: result !== text };
}
