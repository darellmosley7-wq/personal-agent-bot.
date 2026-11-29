// The Muse SDK bundled the client. This standalone app builds it with Vite
// from client/build.mjs instead. The export stays so an old script that
// imports it fails with a clear message rather than a missing module.
export async function buildClient(): Promise<void> {
  throw new Error("Use `bun run build` — the client is bundled with Vite, not the Muse SDK.");
}
