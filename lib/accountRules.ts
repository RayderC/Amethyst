/** A username every app takes: 2–32 of a-z 0-9 . _ - (the strictest of them), so one name works everywhere. */
export function usernameProblem(name: unknown): string | null {
  return typeof name === "string" && /^[a-z0-9_.-]{2,32}$/.test(name) ? null : "Usernames are 2–32 lowercase letters, numbers, dots, dashes or underscores";
}
export function passwordProblem(p: unknown): string | null {
  // bcrypt ignores anything past 72 bytes.
  return typeof p === "string" && p.length >= 8 && Buffer.byteLength(p) <= 72 ? null : "Passwords are 8–72 characters";
}
