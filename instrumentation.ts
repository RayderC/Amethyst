// Runs once when the server starts: each hour, the nightly backup and the daily update check; every 3 minutes,
// the server-health check (apps answering, disk report).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const g = globalThis as unknown as { __amethystJobs?: boolean };
  if (g.__amethystJobs) return;
  g.__amethystJobs = true;
  const run = async () => {
    const [{ nightlyBackup }, { backupConfig }, { checkForUpdate }] = await Promise.all([import("./lib/backupCore"), import("./lib/backup"), import("./lib/updateCore")]);
    await nightlyBackup(backupConfig).catch(e => console.error("[backup] nightly copy failed", e));
    await checkForUpdate("rayderc/amethyst");
  };
  setTimeout(run, 60_000).unref();
  setInterval(run, 60 * 60 * 1000).unref();
  const health = async () => (await import("./lib/health")).runHealthCheck();
  setTimeout(health, 30_000).unref();
  setInterval(health, 3 * 60 * 1000).unref();
  // Accounts: links ones newly made in the apps, and sends changes that waited for an app that was down.
  const accounts = async () => { await (await import("./lib/appAccounts")).sync().catch(e => console.error("[accounts] sync failed", e)); };
  setTimeout(accounts, 45_000).unref();
  setInterval(accounts, 5 * 60 * 1000).unref();
}
