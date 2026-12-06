# 关闭采集时的普通开局与同步档案回读

使用 PostgreSQL 16 一次性数据库和当前仓库的 Supabase 迁移。数据库仅监听临时目录内的 Unix socket。合成家庭为 `synthetic-state-family`，档案为 `synthetic-state-profile`，逐档同意保留默认值 `0`，没有写入采集激活策略。普通数独开局为上海日 2026-12-06，未导入。同步档案为游戏序列化生成的空白档案，修订号为 1，无导入哈希。家庭表的必填认证字段使用空字符串，没有创建 Auth 用户。

在仓库根目录执行以下命令。

```bash
set -euo pipefail
PRIVATE_TEST_PG_BIN=/opt/homebrew/opt/postgresql@16/bin
state_tmp=$(mktemp -d /tmp/sudoku-state-read.XXXXXX)
trap '"$PRIVATE_TEST_PG_BIN/pg_ctl" -D "$state_tmp/data" -m fast -w stop >/dev/null 2>&1 || true; rm -rf "$state_tmp"' EXIT
"$PRIVATE_TEST_PG_BIN/initdb" -D "$state_tmp/data" -U postgres --auth-local=trust --auth-host=reject >/dev/null
"$PRIVATE_TEST_PG_BIN/pg_ctl" -D "$state_tmp/data" -l "$state_tmp/postgres.log" \
  -o "-c listen_addresses='' -k $state_tmp -p 55432" -w start >/dev/null
psql_state() {
  "$PRIVATE_TEST_PG_BIN/psql" -X -h "$state_tmp" -p 55432 -U postgres -v ON_ERROR_STOP=1 "$@"
}
psql_state -d postgres -q -c 'CREATE DATABASE sudoku_private_synthetic_state'
psql_state -d sudoku_private_synthetic_state -q -c '
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE authenticator; CREATE ROLE service_role;
  CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY);'
for migration in supabase/migrations/*.sql; do
  psql_state -d sudoku_private_synthetic_state -q -f "$migration"
done

node --input-type=module -e '
  import { exportPlaySave, readFamily } from "./dist/family.js";
  process.stdout.write(JSON.stringify(JSON.parse(exportPlaySave(readFamily(null, true), { includeOnline: true })).save));
' > "$state_tmp/snapshot.json"
psql_state -d sudoku_private_synthetic_state -v snapshot="$(cat "$state_tmp/snapshot.json")" <<'SQL'
INSERT INTO family_direct.families (id, username, salt, password_hash)
VALUES ('synthetic-state-family', 'synthetic-state-family', '', '');
INSERT INTO family_direct.profiles (id, family_id)
VALUES ('synthetic-state-profile', 'synthetic-state-family');
INSERT INTO family_direct.play_rounds
  (profile_id, round_id, game, day, started_at_utc, deadline_utc, imported)
VALUES ('synthetic-state-profile', 'ui-synthetic-state-round', 'sudoku', '2026-12-06',
        '2026-12-05T16:05:00.000Z', NULL, 0);
INSERT INTO family_direct.play_state (profile_id, revision, snapshot, import_hash)
VALUES ('synthetic-state-profile', 1, :'snapshot', NULL);
SQL

sed -e 's/REPLACE_WITH_AUTHORIZED_PROFILE_ID/synthetic-state-profile/g' \
  -e "s/NULL::text AS game/'sudoku'::text AS game/" docs/account-state-read.sql |
  psql_state -d sudoku_private_synthetic_state -P null='NULL' -A
psql_state -d sudoku_private_synthetic_state -A -c 'BEGIN READ ONLY;
  SELECT count(*) AS events_count FROM family_direct.events;
  SELECT count(*) AS active_collection_policies FROM family_direct.retention_policy
  WHERE collection_activation IS NOT NULL;
  SELECT consent FROM family_direct.profiles WHERE id = '\''synthetic-state-profile'\'';
  ROLLBACK;'
```

实际回读输出如下。同步档案摘要显示 673 个字符、积分 0、存档格式版本 4。

```text
BEGIN
profile_id|round_id|game|day|started_at_utc|deadline_utc|imported
synthetic-state-profile|ui-synthetic-state-round|sudoku|2026-12-06|2026-12-05T16:05:00.000Z|NULL|0
(1 row)
profile_id|revision|import_hash|snapshot_length|score|save_version
synthetic-state-profile|1|NULL|673|0|4
(1 row)
ROLLBACK
BEGIN
events_count
0
(1 row)
active_collection_policies
0
(1 row)
consent
0
(1 row)
ROLLBACK
```

同一库里 `events` 有 0 行。该合成开局只写入普通玩法表，采集保持关闭，没有明细事件可供 `account-event-read.sql` 查询。
