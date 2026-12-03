// Generates the AGREEMENT file.
// Usage: node scripts/generate-agreement.js [outputFile]   (default: AGREEMENT)

const fs = require('fs');

fs.writeFileSync(
  process.argv[2] || 'AGREEMENT',
  Buffer.concat([fs.readFileSync('BASEAGREEMENT'), fs.readFileSync('LICENSES')]),
);
