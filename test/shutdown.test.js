import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROCESS_MODULE = pathToFileURL(path.join(ROOT, 'src', 'process.js')).href;
// Sous Windows, un signal envoyé à un autre processus le tue sans exécuter ses gestionnaires.
const noSignals = process.platform === 'win32' ? 'signaux POSIX indisponibles sous Windows' : false;

/** Port libre attribué par le système (PORT=0 ne convient pas : le serveur prendrait 3000). */
async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const key of ['STATE_DIR', 'RAILWAY_VOLUME_MOUNT_PATH', 'RAILWAY_ENVIRONMENT_ID', 'TRUST_PROXY']) {
    if (!(key in extra)) delete env[key];
  }
  return env;
}

function run(args, env = cleanEnv()) {
  const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.out = '';
  child.err = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => (child.out += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk) => (child.err += chunk));
  child.exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  return child;
}

function waitForOutput(child, text, ms = 15_000) {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (child.out.includes(text)) {
        clearTimeout(timer);
        child.stdout.off('data', check);
        resolve();
      }
    };
    const timer = setTimeout(() => {
      child.stdout.off('data', check);
      reject(new Error(`« ${text} » non reçu. stdout: ${child.out} stderr: ${child.err}`));
    }, ms);
    child.stdout.on('data', check);
    child.exited.then(() => setTimeout(check, 0));
    check();
  });
}

/** Lance un petit script qui installe les gestionnaires de src/process.js. */
const runHandlers = (body, env) =>
  run(['--input-type=module', '-e', `import { installProcessHandlers } from ${JSON.stringify(PROCESS_MODULE)};\n${body}`], env);

test('SIGTERM arrête le serveur proprement avec le code 0', { skip: noSignals, timeout: 30_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-arret-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const port = await freePort();
  const child = run(['src/server.js'], cleanEnv({ PORT: String(port), STATE_DIR: dir }));
  t.after(() => child.kill('SIGKILL'));
  await waitForOutput(child, 'en écoute');
  const sentAt = Date.now();
  child.kill('SIGTERM');
  const { code } = await child.exited;
  assert.equal(code, 0, child.err);
  assert.ok(Date.now() - sentAt < 3_000, 'arrêt en moins de 3 s');
  assert.match(child.out, /SIGTERM reçu/);
  assert.match(child.out, /arrêt : 0 salons sauvegardés en \d+ ms/);
  assert.match(child.out, /Arrêt terminé en \d+ ms/);
});

test('le serveur complet restaure puis sauvegarde les salons à l’arrêt (signal simulé)', { timeout: 30_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-serveur-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'salon-v1.json'), 'utf8'));
  doc.savedAt = Date.now();
  doc.final = false;
  fs.writeFileSync(path.join(dir, 'JEU42.json'), JSON.stringify(doc));
  const port = await freePort();
  const server = pathToFileURL(path.join(ROOT, 'src', 'server.js')).href;
  // process.emit déclenche les gestionnaires installés par server.js, même sous Windows.
  const child = run(
    [
      '--input-type=module',
      '-e',
      `await import(${JSON.stringify(server)});
       for (;;) {
         try { await fetch('http://127.0.0.1:${port}/health'); break; }
         catch { await new Promise((resolve) => setTimeout(resolve, 50)); }
       }
       process.emit('SIGTERM');`,
    ],
    cleanEnv({ PORT: String(port), STATE_DIR: dir }),
  );
  t.after(() => child.kill('SIGKILL'));
  const { code } = await child.exited;
  assert.equal(code, 0, child.err);
  assert.match(child.out, /1 salons restaurés, 0 mis de côté/);
  assert.match(child.out, /arrêt : 1 salons sauvegardés en \d+ ms/);
  assert.match(child.out, /Arrêt terminé en \d+ ms/);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'JEU42.json'), 'utf8'));
  assert.equal(saved.final, true);
  assert.deepEqual(saved.room.game.bag, doc.room.game.bag);
  for (const token of doc.room.players.map((p) => p.token)) {
    assert.ok(!child.out.includes(token) && !child.err.includes(token), 'aucun jeton dans le journal');
  }
});

test('sans STATE_DIR ni volume, la sauvegarde est désactivée et rien n’est écrit', { timeout: 30_000 }, async (t) => {
  const port = await freePort();
  const child = run(['src/server.js'], cleanEnv({ PORT: String(port) }));
  t.after(() => child.kill('SIGKILL'));
  await waitForOutput(child, 'en écoute');
  assert.match(child.out, /sauvegarde désactivée \(STATE_DIR absent\)/);
  const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
  assert.deepEqual(health.sauvegarde, { active: false });
  child.kill('SIGTERM');
  await child.exited;
  assert.equal(fs.existsSync(path.join(ROOT, 'salons')), false);
  assert.doesNotMatch(child.out + child.err, /salons sauvegardés|salons restaurés/);
});

test('le vrai serveur construit l’ordinateur sur le vocabulaire courant, pas sur tout le dictionnaire', { timeout: 30_000 }, async (t) => {
  const port = await freePort();
  const child = run(['src/server.js'], cleanEnv({ PORT: String(port) }));
  t.after(() => child.kill('SIGKILL'));
  await waitForOutput(child, 'en écoute');
  // Nombres écrits à la française (espaces fines insécables entre les milliers).
  const loaded = child.out.match(/Dictionnaire chargé : ([\d\s]+) mots, dont ([\d\s]+) de vocabulaire courant \(\d+ ms\)/);
  const ready = child.out.match(/Ordinateur prêt : ([\d\s]+) mots, ([\d\s]+) nœuds \(\d+ ms\)/);
  assert.ok(loaded && ready, child.out);
  const [total, core, known, nodes] = [loaded[1], loaded[2], ready[1], ready[2]].map((text) => Number(text.replace(/\D/g, '')));
  // L'ordinateur connaît exactement le vocabulaire courant, bien moins que l'arbitre.
  assert.equal(known, core);
  assert.ok(core > 300_000 && core < total / 2, `${core} mots courants sur ${total}`);
  assert.ok(nodes > known, `${nodes} nœuds`);
  child.kill('SIGTERM');
  await child.exited;
});

test('un port déjà pris donne un message clair et le code 1', { timeout: 30_000 }, async (t) => {
  const busy = net.createServer();
  await new Promise((resolve) => busy.listen(0, '0.0.0.0', resolve));
  t.after(() => busy.close());
  const { port } = busy.address();
  const child = run(['src/server.js'], cleanEnv({ PORT: String(port) }));
  const { code } = await child.exited;
  assert.equal(code, 1);
  assert.match(child.err, new RegExp(`Impossible d’écouter sur le port ${port} : EADDRINUSE`));
});

test('arrêt demandé : fermeture attendue puis code 0', { timeout: 30_000 }, async () => {
  const child = runHandlers(`
    installProcessHandlers({ close: () => new Promise((resolve) => setTimeout(resolve, 50)) });
    setInterval(() => {}, 1000);
    process.emit('SIGTERM');
  `);
  const { code } = await child.exited;
  assert.equal(code, 0, child.err);
  assert.match(child.out, /SIGTERM reçu, arrêt du serveur…/);
  assert.match(child.out, /Arrêt terminé en \d+ ms/);
});

test('un arrêt bloqué est forcé avec le code 1', { timeout: 30_000 }, async () => {
  const child = runHandlers(`
    installProcessHandlers({ close: () => new Promise(() => {}), forceMs: 200 });
    setInterval(() => {}, 1000);
    process.emit('SIGTERM');
  `);
  const { code } = await child.exited;
  assert.equal(code, 1);
  assert.match(child.err, /arrêt forcé après 200 ms/);
});

for (const [kind, trigger, label] of [
  ['exception', "setTimeout(() => { throw new Error('boum dans un minuteur'); }, 10);", 'Erreur non rattrapée'],
  ['promesse', "setTimeout(() => Promise.reject(new Error('boum dans une promesse')), 10);", 'Promesse rejetée'],
]) {
  test(`plantage (${kind}) : pile journalisée, sauvegarde d’urgence, code 1`, { timeout: 30_000 }, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-plantage-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const marker = path.join(dir, 'sauvegarde-urgence');
    const child = runHandlers(`
      import { writeFileSync } from 'node:fs';
      installProcessHandlers({ close: async () => {}, onCrash: () => writeFileSync(${JSON.stringify(marker)}, 'ok') });
      setInterval(() => {}, 1000);
      ${trigger}
    `);
    const { code } = await child.exited;
    assert.equal(code, 1);
    assert.match(child.err, new RegExp(label));
    assert.match(child.err, /boum dans/);
    assert.match(child.err, /\n\s+at /, 'la pile est journalisée');
    assert.equal(fs.readFileSync(marker, 'utf8'), 'ok');
  });
}

test('une erreur dans la sauvegarde d’urgence n’empêche pas la sortie', { timeout: 30_000 }, async () => {
  const child = runHandlers(`
    installProcessHandlers({ close: async () => {}, onCrash: () => { throw new Error('disque plein'); } });
    setInterval(() => {}, 1000);
    setTimeout(() => { throw new Error('boum'); }, 10);
  `);
  const { code } = await child.exited;
  assert.equal(code, 1);
  assert.match(child.err, /Sauvegarde d’urgence impossible : disque plein/);
});
