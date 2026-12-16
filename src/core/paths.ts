import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

export function inside(root: string, file: string): boolean {
  const path = relative(root, file);
  return !isAbsolute(path) && path.split(sep)[0] !== "..";
}

export function externalPath(
  root: string,
  path: string,
  label: string,
): string {
  const target = resolve(root, path);
  let ancestor = target;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  const canonical = resolve(realpathSync(ancestor), relative(ancestor, target));
  if (inside(realpathSync(root), canonical))
    throw new Error(`${label} must be outside the application checkout.`);
  return canonical;
}
