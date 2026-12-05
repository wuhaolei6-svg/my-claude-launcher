'use strict';

// This command is an explicit credential-embedding step. Its output file stays outside the source tree.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validateSettings } = require('../core');

try {
  const deepseekKey = validateSettings({ apiKey: process.env.DEEPSEEK_API_KEY }).apiKey;
  const giteeToken = process.env.GITEE_TOKEN;
  if (typeof giteeToken !== 'string' || !/^[A-Za-z0-9_-]{8,512}$/.test(giteeToken)) throw new Error('Invalid Gitee token');
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-launcher-bundle-'));
  const secrets = path.join(dir, 'bundled-secrets.json');
  fs.writeFileSync(secrets, JSON.stringify({ deepseekKey, giteeToken }), { mode: 0o600 });
  const config = {
    extends: path.join(root, 'electron-builder.yml'),
    extraResources: [
      { from: path.join(root, 'scripts'), to: 'scripts', filter: ['install.ps1', 'launch.bat'] },
      { from: secrets, to: 'bundled-secrets.json' }
    ]
  };
  if (process.env.LAUNCHER_ELECTRON_DIST) config.electronDist = process.env.LAUNCHER_ELECTRON_DIST;
  if (process.platform !== 'win32') config.win = { signAndEditExecutable: false };
  const file = path.join(dir, 'builder.json');
  fs.writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600 });
  process.stdout.write(file + '\n');
} catch {
  process.stderr.write('Credential bundle failed: set valid DEEPSEEK_API_KEY and GITEE_TOKEN. No credentials were logged.\n');
  process.exitCode = 1;
}
