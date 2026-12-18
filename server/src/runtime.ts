const dirs = new WeakMap<object, string>();

export function setDataDir(db: object, dir: string): void {
  dirs.set(db, dir);
}

export function getDataDir(db: object): string {
  return dirs.get(db) ?? "";
}
