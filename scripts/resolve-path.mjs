import { readlinkSync } from "node:fs";
import * as path from "node:path";

const MAX_SYMLINKS = 40;
const NOT_A_SYMLINK = new Set(["EINVAL", "ENOENT", "ENOTDIR"]);

function symlinkTarget(candidate) {
  try {
    return readlinkSync(candidate);
  } catch (error) {
    if (NOT_A_SYMLINK.has(error.code)) return null;
    throw error;
  }
}

function resolvePath(input, cwd) {
  if (typeof input !== "string" || input.length === 0) throw new Error("a path is required");
  const pending = (path.isAbsolute(input) ? input : `${cwd}/${input}`).split("/");
  let resolved = "/";
  let symlinks = 0;
  while (pending.length > 0) {
    const part = pending.shift();
    if (part === "" || part === ".") continue;
    if (part === "..") {
      resolved = path.dirname(resolved);
      continue;
    }
    const candidate = path.join(resolved, part);
    const target = symlinkTarget(candidate);
    if (target === null) {
      resolved = candidate;
      continue;
    }
    symlinks += 1;
    if (symlinks > MAX_SYMLINKS) throw new Error(`too many symlinks in ${input}`);
    if (path.isAbsolute(target)) resolved = "/";
    pending.unshift(...target.split("/"));
  }
  return resolved;
}

console.log(resolvePath(process.argv[2], process.cwd()));
