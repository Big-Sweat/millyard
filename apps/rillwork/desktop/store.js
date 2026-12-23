/* Small settings files in the program's data folder. */
'use strict';
const { app } = require('electron'),
  fs = require('fs'),
  path = require('path');
const data = (...p) => path.join(app.getPath('userData'), ...p);
const json = {
  read(f, or = {}) {
    try {
      return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch (e) {
      return or;
    }
  },
  write(f, o) {
    try {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f + '.new', JSON.stringify(o));
      fs.renameSync(f + '.new', f);
    } catch (e) {
      console.error('Could not write ' + f + ': ' + e.message);
    }
  },
};
let all = null;
const settings = {
  all: () => all || (all = json.read(data('settings.json'))),
  get: (k, or) => (settings.all()[k] === undefined ? or : settings.all()[k]),
  set(o) {
    all = { ...settings.all(), ...o };
    json.write(data('settings.json'), all);
    return all;
  },
};
// what happened, for looking into trouble later: the last run only, on this computer only
let log = null;
const note = t => {
  try {
    if (!log) {
      fs.mkdirSync(data(), { recursive: true });
      if (fs.existsSync(data('log.txt'))) fs.renameSync(data('log.txt'), data('log-before.txt'));
      log = fs.openSync(data('log.txt'), 'w');
    }
    fs.writeSync(log, new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' ') + '  ' + t + '\n');
  } catch (e) {
    /* a log is not worth stopping for */
  }
};
module.exports = { data, json, settings, note };
