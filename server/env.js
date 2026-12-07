'use strict';
const fs = require('node:fs');

// Loads KEY=value lines from a .env file into process.env. Only the command-line entry points call this.
function loadDotEnv(file) {
  if (fs.existsSync(file)) process.loadEnvFile(file);
}

module.exports = {loadDotEnv};
