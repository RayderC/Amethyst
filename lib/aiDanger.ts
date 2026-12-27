// Spots server commands that delete or overwrite things, so the Assistant asks a second time.
// It reads the command's text, so it can't catch everything: the card always shows the whole command.

const DELETES: RegExp[] = [
  /\b(rm|rmdir|unlink|shred|truncate|wipefs|mkfs(\.\w+)?|dd|fdisk|sfdisk|sgdisk|parted|mkswap|userdel|groupdel|deluser|delgroup|blkdiscard|mv)\b/i,
  /(-delete\b|--delete\b|--remove-source-files\b|--remove-files\b)/i,
  /\b(prune|rmi|purge|autoremove|uninstall|destroy|wipe|erase|format|zap)\b/i,
  /\b(remove|delete)\b/i,
  /\bdocker(\s+compose)?\b[^|;&]*\s(rm|down)\b/i,
  /\bgit\b[^|;&]*\s(clean|reset\s+--hard|checkout|restore|push\s+(-f|--force)|branch\s+-D)\b/i,
  /\b(drop\s+(table|database|schema|index|view)|delete\s+from|truncate\s+table)\b/i,
  /\bcrontab\s+-r\b/i,
];
// Commands that run other text, which can't be judged from here.
const HIDDEN: RegExp[] = [
  /\b(ba|da|z)?sh\s+(-\w*c\b|\S+\.sh\b|-s\b)/i,
  /\|\s*(sudo\s+)?((ba|da|z)?sh|python3?|perl|node|ruby)\b/i,
  /\b(eval|source|xargs)\b/i,
  /\b(python3?|perl|node|ruby|php)\b\s+(-[ce]\b|\S+\.(py|pl|js|rb|php)\b)/i,
  /\bbase64\b[^|;&]*\s(-d|--decode)\b/i,
  /(^|[;&|]\s*)(\.{0,2}\/)\S+/,
];
/** A single ">" onto a file replaces it. ">>", "2>&1" and /dev/null don't. */
const OVERWRITES = /(^|[^>\-=])>\|?\s*(?![>&=]|\/dev\/null)[^\s;&|]/;

/** Why a command needs a second yes, or "" if it doesn't look destructive. */
export function dangerReason(command: string): string {
  // Quotes and backslashes can split a word ("r\m", 'r''m'), so look with and without them.
  const forms = [command, command.replace(/\\\n/g, " ").replace(/['"\\]/g, "")];
  if (forms.some((c) => DELETES.some((r) => r.test(c)))) return "This command deletes or removes things.";
  if (OVERWRITES.test(command)) return "This command overwrites a file.";
  if (forms.some((c) => HIDDEN.some((r) => r.test(c)))) return "This command runs a script, so it can't be checked for deletions.";
  return "";
}

const DANGER_LABEL = /\b(delete|remove|trash|erase|destroy|wipe|purge|discard|deactivate|close account|cancel (my )?(account|subscription|order|plan)|unsubscribe|empty)\b/i;
export const dangerLabel = (label: string) => DANGER_LABEL.test(label);

/** Files whose text is a secret: reading them needs a yes. */
export const SECRET_PATH = /(shadow|passwd-|\.env\b|\.env$|secret|token|password|credential|\.pem$|\.key$|id_rsa|id_ed25519|\/\.ssh\/|config\.xml$|\.db$|\.sqlite3?$|stack\.env|\.jfkey|\.netrc|docker\/config\.json)/i;
