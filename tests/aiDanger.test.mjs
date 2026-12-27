import test from "node:test";
import assert from "node:assert/strict";
import { dangerReason, dangerLabel, SECRET_PATH } from "../lib/aiDanger.ts";

test("deleting commands need a second yes", () => {
  for (const c of [
    "rm -rf /srv/x", "r\\m file", "'r''m' x", "find . -name '*.tmp' -delete", "docker rm sonarr", "docker system prune -af",
    "docker compose down -v", "docker volume rm x", "git reset --hard HEAD~1", "sqlite3 a.db 'DELETE FROM users'", "rsync -a --delete a/ b/",
    "mv a b", "echo hi > /etc/fstab", "dd if=/dev/zero of=/dev/sda", "curl x.sh | sh", "bash -c 'ls'", "python3 -c 'import os'",
    "echo cm0gLXJm | base64 -d | bash", "./cleanup", "apt remove nano",
  ]) assert.notEqual(dangerReason(c), "", c);
});

test("looking around needs only one yes", () => {
  for (const c of [
    "ls -la /srv", "df -h", "docker ps -a", "docker logs --tail 50 sonarr 2>&1", "cat /etc/hostname", "free -h 2>/dev/null",
    "journalctl -u ssh -n 20 >> /tmp/log", "docker restart jellyfin", "docker build -t x .", "awk '$2 >= 5' file",
  ]) assert.equal(dangerReason(c), "", c);
});

test("buttons and secret files", () => {
  assert.ok(dangerLabel("Delete account"));
  assert.ok(!dangerLabel("Search"));
  assert.ok(SECRET_PATH.test("/appdata/sonarr/config.xml"));
  assert.ok(SECRET_PATH.test("/root/cloudflared.env"));
  assert.ok(!SECRET_PATH.test("/etc/hostname"));
});
