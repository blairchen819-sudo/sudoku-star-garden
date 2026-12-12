// Prepare a per-profile digit code for the hosted family Edge. Nothing here talks to a server.
//   node scripts/family-entry-code.mjs --new-key
//       Print a fresh SUDOKU_FAMILY_ENTRY_KEY for the Edge secrets (changing it invalidates stored codes).
//   SUDOKU_FAMILY_ENTRY_KEY=<key> node scripts/family-entry-code.mjs --profile <profile id>
//       Ask for the code twice without echo and print the SQL that stores its hash for that profile.
//       Run the SQL in an operator session. A new code closes every grant issued under the old one.
//   node scripts/family-entry-code.mjs --disable --public-id <public id>
//       Print the SQL that closes that entry and its grants.
//   node scripts/family-entry-code.mjs --unlock --public-id <public id>
//       Print the SQL that clears the wrong-code lock (the code and its grants stay).
// --stdin reads the key and code lines from a pipe instead of the terminal (for scripted checks).
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { id } from '../private/events.js';
import {
  FAMILY_CODE_LENGTH, newFamilyCode, validEntryKey, validEntryPublicId, validFamilyCode, weakFamilyCode,
} from '../private/family-entry.js';

const args = process.argv.slice(2);
const fail = message => {
  console.error(message);
  process.exit(1);
};

if (args[0] === '--new-key' && args.length === 1) {
  console.log(randomBytes(32).toString('hex'));
  process.exit(0);
}
if (args[0] === '--disable' && args[1] === '--public-id' && args.length === 3 && validEntryPublicId(args[2])) {
  console.log(`UPDATE family_direct.family_code_entries SET enabled = false, generation = generation + 1 WHERE public_id = '${args[2]}';`);
  process.exit(0);
}
if (args[0] === '--unlock' && args[1] === '--public-id' && args.length === 3 && validEntryPublicId(args[2])) {
  console.log(`UPDATE family_direct.family_code_entries SET failures = 0, window_start = NULL, window_failures = 0, locked_until = NULL WHERE public_id = '${args[2]}';`);
  process.exit(0);
}
const piped = args.includes('--stdin');
const rest = args.filter(arg => arg !== '--stdin');
if (rest.length !== 2 || rest[0] !== '--profile' || !id(rest[1])) {
  fail('Usage: node scripts/family-entry-code.mjs --new-key | --disable|--unlock --public-id <id> | --profile <profile id> [--stdin]');
}
const profile = rest[1];

const lines = piped ? createInterface({ input: process.stdin })[Symbol.asyncIterator]() : null;
async function ask(prompt) {
  if (piped) return (await lines.next()).value?.trim() ?? '';
  if (!process.stdin.isTTY) fail('Run in a terminal, or pass --stdin.');
  process.stderr.write(prompt);
  return new Promise(resolve => {
    let value = '';
    const done = () => {
      process.stdin.off('data', read);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stderr.write('\n');
    };
    function read(chunk) {
      for (const char of chunk.toString('utf8')) {
        if (char === '\u0003') {
          done();
          fail('Cancelled.');
        }
        if (char === '\r' || char === '\n') {
          done();
          return resolve(value);
        }
        value = char === '\u007f' || char === '\b' ? value.slice(0, -1) : value + char;
      }
    }
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', read);
  });
}

const key = process.env.SUDOKU_FAMILY_ENTRY_KEY ?? await ask('SUDOKU_FAMILY_ENTRY_KEY (not shown): ');
if (!validEntryKey(key)) fail('The key must be the 64 hex characters printed by --new-key.');
const code = await ask(`Family code, ${FAMILY_CODE_LENGTH} digits (not shown): `);
if (!validFamilyCode(code)) fail(`The family code must be exactly ${FAMILY_CODE_LENGTH} digits.`);
if (weakFamilyCode(code)) fail('Choose a code that is not one repeated digit or a run like 123456.');
if (await ask('Repeat the family code (not shown): ') !== code) fail('The two codes differ.');

const { salt, code_hash: hash, public_id: publicId } = newFamilyCode(code, key);
// public_id is used only on first insert. Re-keying the same profile keeps the
// existing public_id so /join/?e= and site config do not need to change.
console.log(`INSERT INTO family_direct.family_code_entries (public_id, profile_id, salt, code_hash)
VALUES ('${publicId}', '${profile}', '${salt}', '${hash}')
ON CONFLICT (profile_id) DO UPDATE SET salt = excluded.salt, code_hash = excluded.code_hash,
  enabled = true, generation = family_direct.family_code_entries.generation + 1,
  failures = 0, window_start = NULL, window_failures = 0, locked_until = NULL;
-- First insert uses public_id ${publicId}. After re-key, confirm the live id:
-- SELECT public_id FROM family_direct.family_code_entries WHERE profile_id = '${profile}';`);
process.exit(0);
