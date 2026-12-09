// Prepare a family-scoped parent digit code for lobby settings.
//   SUDOKU_FAMILY_ENTRY_KEY=<key> node scripts/family-parent-code.mjs --family <family id>
//       Ask for the 6-digit parent code twice and print the SQL that stores its hash.
//   SUDOKU_PARENT_CODE_ADMIN_FAMILY_ID=<id> SUDOKU_FAMILY_ENTRY_KEY=<key> \
//     node scripts/family-parent-code.mjs --admin-initial --family <family id>
//       Same, but only for that one admin family; may store a household-chosen weak code.
//   node scripts/family-parent-code.mjs --unlock --family <family id>
//       Print SQL that clears the wrong-code lock.
//   node scripts/family-parent-code.mjs --disable --family <family id>
//       Print SQL that disables the parent digit gate for that family.
import { createInterface } from 'node:readline';
import { id } from '../private/events.js';
import { validEntryKey } from '../private/family-entry.js';
import {
  newParentCode, PARENT_CODE_LENGTH, validParentCode, weakParentCode,
} from '../private/family-parent-code.js';

const args = process.argv.slice(2);
const fail = message => {
  console.error(message);
  process.exit(1);
};

if (args[0] === '--disable' && args[1] === '--family' && args.length === 3 && id(args[2])) {
  console.log(`UPDATE family_direct.family_parent_codes SET enabled = false, generation = generation + 1 WHERE family_id = '${args[2]}';`);
  process.exit(0);
}
if (args[0] === '--unlock' && args[1] === '--family' && args.length === 3 && id(args[2])) {
  console.log(`UPDATE family_direct.family_parent_codes SET failures = 0, window_start = NULL, window_failures = 0, locked_until = NULL WHERE family_id = '${args[2]}';`);
  process.exit(0);
}
const piped = args.includes('--stdin');
const adminInitial = args.includes('--admin-initial');
const rest = args.filter(arg => arg !== '--stdin' && arg !== '--admin-initial');
if (rest.length !== 2 || rest[0] !== '--family' || !id(rest[1])) {
  fail('Usage: node scripts/family-parent-code.mjs [--admin-initial] --family <family id> [--stdin] | --disable|--unlock --family <id>');
}
const familyId = rest[1];
if (adminInitial) {
  const allowed = process.env.SUDOKU_PARENT_CODE_ADMIN_FAMILY_ID ?? '';
  if (!id(allowed) || allowed !== familyId) {
    fail('Admin-initial parent codes require SUDOKU_PARENT_CODE_ADMIN_FAMILY_ID to match --family (one family only).');
  }
}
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
if (!validEntryKey(key)) fail('The key must be 64 hex characters from family-entry-code --new-key.');
const code = await ask(`Parent code, ${PARENT_CODE_LENGTH} digits (not shown): `);
if (!validParentCode(code)) fail(`The parent code must be exactly ${PARENT_CODE_LENGTH} digits.`);
if (!adminInitial && weakParentCode(code)) {
  fail('Choose a code that is not one repeated digit or a run like 123456. For one admin family, use --admin-initial.');
}
if (await ask('Repeat the parent code (not shown): ') !== code) fail('The two codes differ.');

const { salt, code_hash: hash } = newParentCode(code, key, { allowWeak: adminInitial });
console.log(`INSERT INTO family_direct.family_parent_codes (family_id, salt, code_hash)
VALUES ('${familyId}', '${salt}', '${hash}')
ON CONFLICT (family_id) DO UPDATE SET salt = excluded.salt, code_hash = excluded.code_hash,
  enabled = true, generation = family_direct.family_parent_codes.generation + 1,
  failures = 0, window_start = NULL, window_failures = 0, locked_until = NULL;`);
process.exit(0);
