#!/usr/bin/env node
/**
 * Verifies the installed @smartspectra/node-sdk API surface that Say It's
 * Electron main process relies on. Needs no API key and no webcam.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond });
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  - ' + detail : ''));
}

const pkgPath = require.resolve('@smartspectra/node-sdk/package.json');
const pkgDir = path.dirname(pkgPath);
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
console.log('@smartspectra/node-sdk version: ' + pkg.version);
console.log('host: ' + process.platform + '-' + process.arch + ', node ' + process.version + '\n');

let sdk;
try {
  sdk = require('@smartspectra/node-sdk');
  check('require("@smartspectra/node-sdk") loads native runtime', true);
} catch (err) {
  check('require("@smartspectra/node-sdk") loads native runtime', false, err.message);
  process.exit(1);
}

check('exports SmartSpectraSDK class', typeof sdk.SmartSpectraSDK === 'function');
check('SmartSpectraSDK.version', typeof sdk.SmartSpectraSDK.version === 'string', String(sdk.SmartSpectraSDK.version));
for (const m of ['start', 'stop', 'stopAsync', 'reset', 'destroy', 'useCustomInput', 'useCamera', 'useFile', 'sendFrame', 'on']) {
  check('SmartSpectraSDK.prototype.' + m, typeof sdk.SmartSpectraSDK.prototype[m] === 'function');
}

const expectEnums = {
  PixelFormat: { kRGB: 0, kBGR: 1, kRGBA: 2, kBGRA: 3 },
  ProcessingStatus: { kIdle: 1, kRunning: 3, kError: 5 },
  MetricType: {
    CHEST_BREATHING: 0, ABDOMEN_BREATHING: 1, BREATHING_RATE: 2,
    BREATHING_AMPLITUDE: 3, APNEA: 4, RESPIRATORY_LINE_LENGTH: 5, BASELINE: 6, INHALE_EXHALE_RATIO: 7,
    BLINKING: 12, TALKING: 13, PULSE_RATE: 15,
  },
};
for (const [ename, vals] of Object.entries(expectEnums)) {
  for (const [k, v] of Object.entries(vals)) {
    check(ename + '.' + k + ' === ' + v, sdk[ename] && sdk[ename][k] === v, String(sdk[ename] && sdk[ename][k]));
  }
}
check('breathingMetrics = [0,1,2]', JSON.stringify([...sdk.breathingMetrics]) === '[0,1,2]', JSON.stringify([...sdk.breathingMetrics]));
check('cardioMetrics = [15,16,17] (includes arterial pressure + HRV)', JSON.stringify([...sdk.cardioMetrics]) === '[15,16,17]', JSON.stringify([...sdk.cardioMetrics]));
check('faceMetrics = [11,12,13,14] (includes landmarks + expressions)', JSON.stringify([...sdk.faceMetrics]) === '[11,12,13,14]', JSON.stringify([...sdk.faceMetrics]));

const dts = fs.readFileSync(path.join(pkgDir, 'js/index.d.ts'), 'utf8');
const optsBlock = dts.slice(dts.indexOf('interface SmartSpectraOptions'), dts.indexOf('interface VideoFileOptions'));
for (const opt of ['apiKey', 'requestedMetrics', 'enableTelemetry', 'enableAccumulatedOutput', 'logLevel']) {
  check('SmartSpectraOptions.' + opt + ' declared', new RegExp('\\b' + opt + '\\?\\s*:').test(optsBlock));
}
check('enableTelemetry documented as default true (must opt out)', optsBlock.includes('Defaults to `true`; set `false`'));
check('unavailable metrics documented to fail start()', optsBlock.includes('makes `start()` throw `kConfigurationFailed`'));
check('no "metrics" constructor option exists (only requestedMetrics)', !/\bmetrics\?\s*:/.test(optsBlock));

const mainEntry = require('@smartspectra/node-sdk/main');
check('@smartspectra/node-sdk/main exports bindSmartSpectraIpc', typeof mainEntry.bindSmartSpectraIpc === 'function');
const rendererEntry = require('@smartspectra/node-sdk/renderer');
check('@smartspectra/node-sdk/renderer exports SmartSpectraSDK', typeof rendererEntry.SmartSpectraSDK === 'function');
for (const m of ['start', 'stop', 'reset', 'destroy', 'useMediaStream', 'on']) {
  check('renderer SmartSpectraSDK.prototype.' + m, typeof rendererEntry.SmartSpectraSDK.prototype[m] === 'function');
}
check('@smartspectra/node-sdk/preload exists', fs.existsSync(require.resolve('@smartspectra/node-sdk/preload')));

const messages = require('@smartspectra/node-sdk/messages');
check('@smartspectra/node-sdk/messages decodeMetrics', typeof messages.decodeMetrics === 'function');
const M = messages.Metrics;
const sample = {
  breathing: {
    rate: [{ value: 14.5, stable: true, confidence: 80, timestamp: 1000 }],
    upperTrace: [{ value: 0.2, stable: true, timestamp: 1001 }],
    lowerTrace: [{ value: 0.1, stable: true, timestamp: 1001 }],
  },
  face: { talking: [{ detected: true, stable: true, timestamp: 1002 }], blinking: [{ detected: false, stable: true, timestamp: 1002 }] },
  cardio: { pulseRate: [{ value: 70, stable: true, confidence: 90, timestamp: 1003 }] },
};
const decoded = sdk.decodeMetrics(Buffer.from(M.encode(M.fromObject(sample)).finish()));
const toNum = (v) => (v && typeof v.toNumber === 'function' ? v.toNumber() : Number(v));
const br = decoded.breathing.rate.at(-1);
check('decoded.breathing.rate[last].value/stable/confidence', br.value === 14.5 && br.stable === true && br.confidence === 80);
check('decoded.breathing.upperTrace / lowerTrace present', decoded.breathing.upperTrace.length === 1 && decoded.breathing.lowerTrace.length === 1);
check('decoded.face.talking[last].detected', decoded.face.talking.at(-1).detected === true);
check('decoded.face.blinking[last].detected', decoded.face.blinking.at(-1).detected === false);
check('decoded.cardio.pulseRate[last].value', decoded.cardio.pulseRate.at(-1).value === 70);
check('metric timestamps decode (Long or number)', toNum(decoded.face.talking.at(-1).timestamp) === 1002);

const sayItRequested = ['CHEST_BREATHING', 'ABDOMEN_BREATHING', 'BREATHING_RATE', 'PULSE_RATE', 'TALKING', 'BLINKING'].map((n) => sdk.MetricType[n]);
const unavailable = [3, 4, 5, 6, 7];
check('Say It requestedMetrics avoid unavailable codes', sayItRequested.every((c) => !unavailable.includes(c)), JSON.stringify(sayItRequested));

const mainUrl = new URL('../electron/main.ts', import.meta.url);
// SDK lifecycle lives in the shared runner (used by Electron main and the phone web bridge).
const runnerUrl = new URL('../electron/sdkRunner.ts', import.meta.url);
const mainSrc = (fs.existsSync(mainUrl) ? fs.readFileSync(mainUrl, 'utf8') : '') + '\n' + (fs.existsSync(runnerUrl) ? fs.readFileSync(runnerUrl, 'utf8') : '');
check('electron/main.ts sets enableTelemetry: false', /enableTelemetry:\s*false/.test(mainSrc));
check('electron/main.ts uses useCustomInput()', /useCustomInput\(\)/.test(mainSrc));
check('electron/main.ts uses monotonic hrtime timestamps', /process\.hrtime\.bigint\(\)/.test(mainSrc));
const preloadUrl = new URL('../electron/preload.ts', import.meta.url);
const preloadSrc = fs.existsSync(preloadUrl) ? fs.readFileSync(preloadUrl, 'utf8') : '';
check("electron/preload.ts exposes window.sayIt", preloadSrc.includes("exposeInMainWorld('sayIt'"));

const failed = results.filter((r) => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed');
process.exit(failed.length ? 1 : 0);
