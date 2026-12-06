import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';

// A disposable copy of the local Supabase PostgreSQL image with a private Unix
// socket. No linked project, host port, Edge runtime or family HTTP requests.
const image = 'public.ecr.aws/supabase/postgres:17.6.1.075';
const container = 'sudoku-retention-check-' + randomUUID();
const pgBin = process.env.SUDOKU_RETENTION_TEST_PG_BIN && resolve(process.env.SUDOKU_RETENTION_TEST_PG_BIN);
const temp = pgBin && mkdtempSync('/tmp/sudoku-cron-');
const exec = (file, args, options = {}) => execFileSync(file, args, {
  encoding: 'utf8', timeout: 25000, ...options,
}).trim();
const docker = (args, options) => exec('docker', args, options);
const pg = (file, args, options) => exec(join(pgBin, file), args, options);
const sql = (input, user = 'postgres') => {
  const args = ['-h', temp || '/tmp', '-p', temp ? '54629' : '5432', '-U', user,
    '-d', 'postgres', '-XqAt', '-v', 'ON_ERROR_STOP=1'];
  return temp ? pg('psql', args, { input }) :
    docker(['exec', '-i', '-u', 'postgres', container, 'psql', ...args], { input });
};
const migrations = new URL('../supabase/migrations/', import.meta.url);
const schedule = readFileSync(new URL('../supabase/retention-cron.sql', import.meta.url), 'utf8');
const job = "SELECT jobid FROM cron.job WHERE jobname = 'sudoku-family-retention'";
const utc = value => `to_char((${value}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const summary = () => JSON.parse(sql(`
  SELECT jsonb_agg(s ORDER BY id) FROM (
    SELECT p.id, p.consent,
      (SELECT array_agg(round_id ORDER BY round_id) FROM family_direct.rounds WHERE profile_id = p.id) AS rounds,
      (SELECT array_agg(event_id ORDER BY event_id) FROM family_direct.events WHERE profile_id = p.id) AS events,
      (SELECT array_agg(round_id ORDER BY round_id) FROM family_direct.session_rounds WHERE profile_id = p.id) AS links,
      (SELECT snapshot::jsonb FROM family_direct.play_state WHERE profile_id = p.id) AS snapshot,
      (SELECT count(*) FROM family_direct.play_operations WHERE profile_id = p.id) AS operations,
      (SELECT count(*) FROM family_direct.play_rounds WHERE profile_id = p.id) AS play_rounds,
      (SELECT to_jsonb(l) - 'profile_id' FROM family_direct.game_limits l WHERE profile_id = p.id) AS limits,
      (SELECT count(*) FROM family_direct.observation_assignments WHERE profile_id = p.id) AS assignments,
      (SELECT count(*) FROM family_direct.dino_observation_seen WHERE profile_id = p.id) AS signatures
    FROM family_direct.profiles p
  ) s;
`));

async function runAfter(jobId, runId) {
  const stop = Date.now() + 25000;
  while (Date.now() < stop) {
    const result = sql(`SELECT row_to_json(d) FROM (
      SELECT jobid, runid, status, return_message, start_time, end_time
      FROM cron.job_run_details WHERE jobid = ${jobId} AND runid > ${runId} AND end_time IS NOT NULL
      ORDER BY runid DESC LIMIT 1
    ) d;`);
    if (result) {
      const run = JSON.parse(result);
      assert.equal(run.status, 'succeeded', JSON.stringify(run));
      return run;
    }
    await setTimeout(750);
  }
  assert.fail('No completed pg_cron run within 25 seconds');
}

let started = false;
try {
  if (temp) {
    pg('initdb', ['-D', join(temp, 'db'), '-U', 'supabase_admin', '-A', 'trust', '--no-sync']);
    pg('pg_ctl', ['-D', join(temp, 'db'), '-l', join(temp, 'postgres.log'), '-w', 'start', '-o',
      `-p 54629 -c shared_preload_libraries=pg_cron -c cron.host=${temp} -c listen_addresses='' -c unix_socket_directories=${temp}`]);
  } else {
    docker(['run', '--pull=never', '--detach', '--network', 'none', '--name', container, '--user', 'postgres',
      '--entrypoint', '/bin/sh', image, '-ec',
      "initdb -D /tmp/retention-db -U supabase_admin -A trust --no-sync && " +
      "exec postgres -D /tmp/retention-db -c shared_preload_libraries=pg_cron -c cron.host=/tmp " +
      "-c listen_addresses='' -c unix_socket_directories=/tmp"]);
  }
  started = true;
  const readyBy = Date.now() + 30000;
  for (;;) {
    try { sql('SELECT 1;', 'supabase_admin'); break; }
    catch (error) {
      if (Date.now() >= readyBy) throw error;
      await setTimeout(750);
    }
  }
  sql(`
    CREATE ROLE postgres LOGIN CREATEROLE;
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE authenticator;
    CREATE ROLE service_role;
    GRANT CREATE ON DATABASE postgres TO postgres;
    CREATE SCHEMA auth AUTHORIZATION postgres;
    CREATE EXTENSION pg_cron;
    GRANT USAGE ON SCHEMA cron TO postgres;
  `, 'supabase_admin');
  sql('CREATE TABLE auth.users (id uuid PRIMARY KEY);');
  const migrationFiles = readdirSync(migrations).filter(name => name.endsWith('.sql')).sort();
  for (const file of migrationFiles) sql(readFileSync(new URL(file, migrations), 'utf8'));
  sql(readFileSync(new URL(migrationFiles.at(-1), migrations), 'utf8'));
  console.log('Applied migrations and reran retention migration:', migrationFiles.join(', '));
  const version = sql("SELECT extversion FROM pg_extension WHERE extname = 'pg_cron';");
  assert.equal(version, temp ? '1.6' : '1.6.4');
  console.log('PostgreSQL:', sql('SHOW server_version;'),
    'pg_cron extension SQL version:', version, temp ? '(locally supplied build)' : '(Supabase image)');

  const permissions = sql(`
    SELECT role, has_schema_privilege(role, 'family_direct', 'USAGE'),
      has_table_privilege(role, 'family_direct.events', 'SELECT'),
      has_function_privilege(role, 'family_direct.prune_expired_family_data()', 'EXECUTE')
    FROM unnest(ARRAY['anon','authenticated','authenticator','service_role','sudoku_family_edge','postgres']) AS role;
  `);
  assert.equal(permissions, ['anon|f|f|f', 'authenticated|f|f|f', 'authenticator|f|f|f',
    'service_role|f|f|f', 'sudoku_family_edge|t|t|f', 'postgres|t|t|t'].join('\n'));
  console.log('Role ACL (schema, event reads, prune execute):\n' + permissions);

  sql(`
    SET search_path TO family_direct, pg_catalog;
    BEGIN;
    INSERT INTO families VALUES ('f1','f1','',''), ('f2','f2','','');
    INSERT INTO profiles VALUES ('p1','f1',1,1), ('p2','f2',1,1);
    INSERT INTO rounds (profile_id,round_id,game,mode,started_at_utc,start_shanghai_date,epoch)
      SELECT p.id, labels.round_id, 'dino-ten', 'observation', ${utc('now() - labels.age')},
        ((now() - labels.age) AT TIME ZONE 'Asia/Shanghai')::date::text, p.epoch
      FROM profiles p CROSS JOIN (VALUES ('old', interval '9 days'), ('valid', interval '1 day')) labels(round_id, age);
    INSERT INTO events (profile_id,round_id,event_id,seq,game,mode,phase,category,bank_version,
        shanghai_date,received_at_utc,time_source,event_type,schema_version)
      SELECT profile_id,round_id,round_id,1,game,mode,'formal','observation','fixture-v1',
        start_shanghai_date,${utc('now()')},'missing','start',1 FROM rounds;
    INSERT INTO sessions (token_hash,family_id,profile_id,epoch,expires_at)
      SELECT 'grant-'||id,family_id,id,epoch,${utc("now() + interval '1 day'")} FROM profiles;
    INSERT INTO session_rounds SELECT 'grant-'||profile_id,profile_id,round_id FROM rounds;
    INSERT INTO observation_assignments (profile_id,game,difficulty,round_id,item_id,started_shanghai_date,condition,plan)
      SELECT profile_id,'sudoku','easy','expired-sudoku','fixture-item',start_shanghai_date,'frozen-board','{}'
      FROM rounds WHERE round_id = 'old';
    INSERT INTO dino_observation_seen SELECT id,'1+2+3+4+5+6+7','old' FROM profiles;
    INSERT INTO game_limits SELECT id,'sudoku',3,1,0 FROM profiles;
    INSERT INTO play_state SELECT id,2,'{"score":75,"progress":{"sudoku":"fixture"}}',NULL FROM profiles;
    INSERT INTO play_operations SELECT id,'fixture-op','fixture-hash',2 FROM profiles;
    INSERT INTO play_rounds SELECT id,'ordinary-play','sudoku',CURRENT_DATE::text,${utc('now()')},NULL,0 FROM profiles;
    COMMIT;
  `);
  const before = summary();
  assert.deepEqual(before.map(row => row.consent), [1, 1]);
  assert.ok(before.every(row => row.events.join(',') === 'old,valid'));
  assert.equal(sql('SELECT count(*) FROM family_direct.retention_policy;'), '0');
  const jobId = Number(sql(schedule));
  assert.ok(Number.isSafeInteger(jobId) && jobId > 0);
  assert.equal(Number(sql(schedule)), jobId);
  assert.equal(Number(sql(job + ';')), jobId);
  assert.equal(sql(`SELECT schedule || '|' || active || '|' || username FROM cron.job WHERE jobid = ${jobId};`),
    '17 * * * *|true|postgres');
  console.log('Repeated scheduling left one active job with ID', jobId);

  assert.equal(Number(sql(schedule.replace('17 * * * *', '4 seconds'))), jobId);
  const unapproved = await runAfter(jobId, 0);
  assert.deepEqual(summary(), before);
  console.log('Unapproved run retained both households unchanged:', JSON.stringify(unapproved));

  // The midway round is still valid for 20 seconds after approval. Its recent
  // receipt deliberately does not determine the retention window.
  const expires = sql(`
    SET search_path TO family_direct, pg_catalog;
    BEGIN;
    UPDATE profiles SET consent = 0, epoch = epoch + 1 WHERE id = 'p1';
    INSERT INTO retention_policy VALUES (1,8);
    INSERT INTO rounds (profile_id,round_id,game,mode,started_at_utc,start_shanghai_date,epoch)
      SELECT id,'midway','dino-ten','observation',${utc("now() - interval '8 days' + interval '20 seconds'")},
        ((now() - interval '8 days' + interval '20 seconds') AT TIME ZONE 'Asia/Shanghai')::date::text,epoch FROM profiles;
    INSERT INTO events (profile_id,round_id,event_id,seq,game,mode,phase,category,bank_version,
        shanghai_date,received_at_utc,time_source,event_type,schema_version)
      SELECT profile_id,round_id,round_id,1,game,mode,'formal','observation','fixture-v1',
        start_shanghai_date,${utc('now()')},'missing','start',1 FROM rounds WHERE round_id = 'midway';
    INSERT INTO session_rounds SELECT 'grant-'||profile_id,profile_id,round_id FROM rounds WHERE round_id = 'midway';
    SELECT ${utc("now() + interval '20 seconds'")};
    COMMIT;
  `);
  const afterCleanup = labels => before.map(row => ({
    ...row, consent: Number(row.id === 'p2'), rounds: labels, events: labels, links: labels,
  }));
  let run = await runAfter(jobId, unapproved.runid);
  const firstRead = summary();
  assert.deepEqual(firstRead, afterCleanup(['midway', 'valid']));
  console.log('Approved run deleted old rows for both households:', JSON.stringify(run));

  while (Date.parse(run.start_time) <= Date.parse(expires)) run = await runAfter(jobId, run.runid);
  const after = summary();
  assert.deepEqual(after, afterCleanup(['valid']));
  console.log('Later real cron run deleted just-expired rows:', JSON.stringify(run));
  console.log('Expiry to successful completion (ms):', Date.parse(run.end_time) - Date.parse(expires));
  console.log('Before and after:', JSON.stringify({ before, after }));
  assert.equal(sql('SELECT family_direct.prune_expired_family_data();'), '0');
  assert.equal(Number(sql(schedule)), jobId);
  assert.equal(Number(sql(job + ';')), jobId);
  assert.deepEqual(summary(), after);
  console.log('Manual idempotency check returned zero after the periodic run; deployment still had one job.');
  assert.equal(sql("SELECT cron.unschedule('sudoku-family-retention');"), 't');
  assert.equal(sql(job + ';'), '');
  const resumedJob = Number(sql(schedule));
  assert.ok(resumedJob > jobId);
  assert.equal(Number(sql(schedule)), resumedJob);
  assert.equal(Number(sql(job + ';')), resumedJob);
  console.log('Pause and re-registration left one scheduled job with ID', resumedJob);

  sql("DELETE FROM family_direct.profiles WHERE id = 'p1';");
  assert.deepEqual(summary(), [after[1]]);
  for (const table of ['observation_assignments', 'dino_observation_seen']) {
    assert.equal(sql(`SELECT count(*) FROM family_direct.${table} WHERE profile_id = 'p1';`), '0');
  }
  console.log('Profile deletion cascaded both retained dedup markers for p1 only.');
} finally {
  if (temp) {
    if (started) pg('pg_ctl', ['-D', join(temp, 'db'), '-w', 'stop', '-m', 'fast']);
    else if (existsSync(join(temp, 'postgres.log'))) console.error(readFileSync(join(temp, 'postgres.log'), 'utf8'));
    rmSync(temp, { recursive: true });
  } else if (started) {
    docker(['rm', '-fv', container]);
  }
}
