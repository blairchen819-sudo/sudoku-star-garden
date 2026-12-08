// Prepare the family digit code for the hosted family Edge. Nothing here talks to a server.
//   node scripts/family-entry-code.mjs --new-key
//       Print a fresh SUDOKU_FAMILY_ENTRY_KEY for the Edge secrets (changing it invalidates the stored code).
//   SUDOKU_FAMILY_ENTRY_KEY=<key> node scripts/family-entry-code.mjs --profile <profile id>
//       Ask for the code twice without echo and print the SQL that stores its hash for that profile.
//       Run the SQL in an operator session. A new code closes every grant issued under the old one.
//   node scripts/family-entry-code.mjs --disable
//       Print the SQL that closes the family entry and its grants.
//   node scripts/family-entry-code.mjs --unlock
//       Print the SQL that clears the wrong-code lock (the code and its grants stay).
// --stdin reads the key and code lines from a pipe instead of the terminal (for scripted checks).
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { id } from '../private/events.js';
import { FAMILY_CODE_LENGTH, newFamilyCode, validEntryKey, validFamilyCode, weakFamilyCode } from '../private/family-entry.js';

const args = process.argv.slice(2);
const fail = message => {
  console.error(message);
  process.exit(1);
};

if (args[0] === '--new-key' && args.length === 1) {
  console.log(randomBytes(32).toString('hex'));
  process.exit(0);
}
if (args[0] === '--disable' && args.length === 1) {
  console.log('UPDATE family_direct.family_entry SET enabled = false, generation = generation + 1 WHERE singleton = 1;');
  process.exit(0);
}
if (args[0] === '--unlock' && args.length === 1) {
  console.log('UPDATE family_direct.family_entry SET failures = 0, window_start = NULL, window_failures = 0, locked_until = NULL WHERE singleton = 1;');
  process.exit(0);
}
const piped = args.includes('--stdin');
const rest = args.filter(arg => arg !== '--stdin');
if (rest.length !== 2 || rest[0] !== '--profile' || !id(rest[1])) {
  fail('Usage: node scripts/family-entry-code.mjs --new-key | --disable | --profile <profile id> [--stdin]');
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

const { salt, code_hash: hash } = newFamilyCode(code, key);
console.log(`INSERT INTO family_direct.family_entry (singleton, profile_id, salt, code_hash)
VALUES (1, '${profile}', '${salt}', '${hash}')
ON CONFLICT (singleton) DO UPDATE SET profile_id = excluded.profile_id, salt = excluded.salt,
  code_hash = excluded.code_hash, enabled = true, generation = family_direct.family_entry.generation + 1,
  failures = 0, window_start = NULL, window_failures = 0, locked_until = NULL;`);
process.exit(0);
