// Run once: node set-passcodes.js
const crypto = require('crypto');
const { STAFF, hashPasscode } = require('./security');
const hashes = {};
console.log('Give each passcode privately to its owner. It is shown only now.\n');
for (const id of Object.keys(STAFF)) {
  const pw = crypto.randomBytes(7).toString('hex').toUpperCase();
  hashes[id] = hashPasscode(pw);
  console.log(`${id}  ${pw}`);
}
console.log('\nAdd this to Render and backend/.env:\nSTAFF_PASSCODES=' + JSON.stringify(hashes));
