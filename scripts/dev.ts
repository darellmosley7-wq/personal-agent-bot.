const server = Bun.spawn(["bun", "--watch", "server/src/index.ts"], {
  stdout: "inherit",
  stderr: "inherit",
  stdin: "inherit",
  env: { ...process.env, PORT: process.env.PORT ?? "4721" },
});
const vite = Bun.spawn(["bun", "x", "vite", "--host", "0.0.0.0", "--port", "4722"], {
  stdout: "inherit",
  stderr: "inherit",
  stdin: "inherit",
  env: process.env,
});

function stop() {
  server.kill();
  vite.kill();
}

process.on("SIGINT", () => {
  stop();
  process.exit(0);
});
process.on("SIGTERM", () => {
  stop();
  process.exit(0);
});

const which = await Promise.race([
  server.exited.then(() => "server" as const),
  vite.exited.then(() => "vite" as const),
]);
stop();
process.exit(which === "server" ? (server.exitCode ?? 1) : (vite.exitCode ?? 1));
