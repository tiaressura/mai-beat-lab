// Electron main process: window, "Download beat" (saving WAVs) and
// "piano mode" voice/piano separation (Demucs via Python).
const { app, BrowserWindow, session, ipcMain, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const DEV_URL = process.env.VITE_DEV_SERVER_URL;

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'Mai Beat Lab',
    backgroundColor: '#0a1224',     // Frost night — no white flash on launch
    // Dev window icon (the built .exe gets build/icon.ico baked in by electron-builder)
    icon: fs.existsSync(path.join(__dirname, '..', 'build', 'icon.ico')) ? path.join(__dirname, '..', 'build', 'icon.ico') : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,  // keep audio timing steady when the window is in the background
    },
  });

  if (DEV_URL) {
    win.loadURL(DEV_URL);
  } else {
    // Built app: lock everything to local files.
    session.defaultSession.webRequest.onHeadersReceived((details, cb) => cb({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': ["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:"],
      },
    }));
    win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }
}

/* ==========================================================================
   Piano mode: separate the voice from the piano with Demucs (Python).
   The renderer decodes any format (incl. Telegram OGG/Opus) and sends a
   44.1 kHz WAV; Python only ever reads WAV. Results are cached by content
   hash, so loading the same take again is instant.
   ========================================================================== */

/** The "separator" folder lives in the project folder (Mai Beat Lab\separator),
 *  next to its private .venv. Paths are relative, so renaming the project
 *  folder keeps working. */
function findSeparatorDir() {
  const candidates = [
    path.join(__dirname, '..', 'separator'),                               // dev: Mai Beat Lab\electron\..
    path.join(process.resourcesPath || '', '..', '..', '..', 'separator'), // built: Mai Beat Lab\release\win-unpacked\resources
  ];
  return candidates.find((d) => fs.existsSync(path.join(d, 'separate.py'))) ?? null;
}

function separatorStatus() {
  const dir = findSeparatorDir();
  if (!dir) return { ready: false, reason: 'missing-folder' };
  const python = path.join(dir, '.venv', 'Scripts', 'python.exe');
  if (!fs.existsSync(python)) return { ready: false, reason: 'not-installed', dir };
  if (!fs.existsSync(path.join(dir, '.ready'))) return { ready: false, reason: 'setup-incomplete', dir };
  return { ready: true, dir, python, script: path.join(dir, 'separate.py') };
}

const cacheRoot = () => path.join(app.getPath('temp'), 'MaiBeatLab-separation');
const KEEP_CACHED = 12; // most recent separations kept on disk

function pruneCache() {
  try {
    const root = cacheRoot();
    fs.readdirSync(root)
      .map((n) => ({ p: path.join(root, n), t: fs.statSync(path.join(root, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
      .slice(KEEP_CACHED)
      .forEach((d) => fs.rmSync(d.p, { recursive: true, force: true }));
  } catch { /* the cache is optional */ }
}

let job = null; // { child, cancelled }

const readResults = (dir) => ({
  ok: true,
  vocals: fs.readFileSync(path.join(dir, 'vocals.wav')),
  accompaniment: fs.readFileSync(path.join(dir, 'accompaniment.wav')),
});

ipcMain.handle('separator:status', () => {
  const s = separatorStatus();
  return { ready: s.ready, reason: s.reason ?? null };
});

ipcMain.handle('separator:cancel', () => {
  if (job) { job.cancelled = true; job.child.kill(); }
  return true;
});

ipcMain.handle('separator:run', async (event, { wav }) => {
  const status = separatorStatus();
  if (!status.ready) return { ok: false, reason: status.reason };

  const input = Buffer.from(wav);
  const hash = crypto.createHash('sha1').update(input).digest('hex').slice(0, 16);
  const dir = path.join(cacheRoot(), hash);
  const send = (msg) => { if (!event.sender.isDestroyed()) event.sender.send('separator:progress', msg); };

  // Separated before? Return instantly.
  if (fs.existsSync(path.join(dir, 'vocals.wav')) && fs.existsSync(path.join(dir, 'accompaniment.wav'))) {
    fs.utimesSync(dir, new Date(), new Date());
    send({ stage: 'cached', value: 1 });
    return readResults(dir);
  }

  if (job) { job.cancelled = true; job.child.kill(); } // only one separation at a time
  fs.mkdirSync(dir, { recursive: true });
  const inPath = path.join(dir, 'input.wav');
  fs.writeFileSync(inPath, input);

  return new Promise((resolve) => {
    const child = spawn(status.python, [status.script, inPath, dir], {
      cwd: status.dir,
      windowsHide: true,
      env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' },
    });
    const me = { child, cancelled: false };
    job = me;
    let lastError = null;
    let stderrTail = '';
    let buf = '';

    // Python prints one "@@BEATLAB {json}" line per update
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('@@BEATLAB ')) continue;
        try {
          const msg = JSON.parse(line.slice(10));
          if (msg.type === 'progress') send({ stage: 'separating', value: msg.value });
          else if (msg.type === 'stage') send({ stage: msg.stage, value: null });
          else if (msg.type === 'error') lastError = msg.message;
        } catch { /* ignore a malformed line */ }
      }
    });
    child.stderr.on('data', (c) => { stderrTail = (stderrTail + c.toString('utf8')).slice(-2000); });

    child.on('close', (code) => {
      if (job === me) job = null;
      fs.rmSync(inPath, { force: true });
      if (me.cancelled) return resolve({ ok: false, reason: 'cancelled' });
      if (code === 0 && fs.existsSync(path.join(dir, 'vocals.wav'))) {
        pruneCache();
        return resolve(readResults(dir));
      }
      fs.rmSync(dir, { recursive: true, force: true });
      const detail = lastError || stderrTail.split('\n').filter(Boolean).pop() || `exit code ${code}`;
      console.error('[separator] failed:', detail);
      resolve({ ok: false, reason: 'failed', detail });
    });
    child.on('error', (err) => {
      if (job === me) job = null;
      resolve({ ok: false, reason: 'failed', detail: err.message });
    });
  });
});

/* ==========================================================================
   Download beat: pick a folder (remembered), then write the rendered WAVs
   into a new subfolder and open it in Explorer.
   ========================================================================== */
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const readSettings = () => { try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; } };
const writeSettings = (s) => { try { fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2)); } catch { /* optional */ } };
const safeName = (n) => String(n).replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120) || 'beat';

ipcMain.handle('beat:chooseFolder', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const s = readSettings();
  const defaultPath = s.lastExportDir && fs.existsSync(s.lastExportDir) ? s.lastExportDir : app.getPath('music');
  const r = await dialog.showOpenDialog(win, {
    title: 'Where should the beat be saved?',
    buttonLabel: 'Save here',
    defaultPath,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  writeSettings({ ...s, lastExportDir: r.filePaths[0] });
  return r.filePaths[0];
});

/* Saving one file at a time keeps every message small — a whole song's stems
   in one message can be several hundred MB, which is too much for one IPC call. */
const openSaveDirs = new Set();   // only folders created by beat:startSave may be written to

const uniqueDir = (folder, folderName) => {
  let dir = path.join(folder, safeName(folderName));
  for (let n = 2; fs.existsSync(dir); n++) dir = path.join(folder, `${safeName(folderName)} (${n})`); // never overwrite
  return dir;
};
const targetIn = (dir, fileName) => {
  // "Drum one-shots/Kick.wav" → subfolder; every part is cleaned, so no path can escape `dir`
  const parts = String(fileName).split('/').map((p) => (/^\.*$/.test(p.trim()) ? '_' : safeName(p)));
  return path.join(dir, ...parts);
};

ipcMain.handle('beat:startSave', async (_event, { folder, folderName }) => {
  try {
    if (!folder || !fs.existsSync(folder)) return { ok: false, detail: `The folder “${folder}” isn’t there any more.` };
    const dir = uniqueDir(folder, folderName);
    fs.mkdirSync(dir, { recursive: true });
    openSaveDirs.add(dir);
    return { ok: true, dir };
  } catch (err) {
    return { ok: false, detail: err.message };
  }
});

ipcMain.handle('beat:writeFile', async (_event, { dir, fileName, data }) => {
  try {
    if (!openSaveDirs.has(dir)) return { ok: false, detail: 'Save folder not prepared.' };
    const target = targetIn(dir, fileName);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, Buffer.from(data));
    return { ok: true };
  } catch (err) {
    return { ok: false, detail: err.message };
  }
});

ipcMain.handle('beat:finishSave', async (_event, { dir, open = true }) => {
  if (!openSaveDirs.has(dir)) return { ok: false };
  openSaveDirs.delete(dir);
  if (open) shell.openPath(dir);
  return { ok: true };
});

ipcMain.handle('beat:saveFiles', async (_event, { folder, folderName, files }) => {
  try {
    let dir = path.join(folder, safeName(folderName));
    for (let n = 2; fs.existsSync(dir); n++) dir = path.join(folder, `${safeName(folderName)} (${n})`); // never overwrite
    fs.mkdirSync(dir, { recursive: true });
    for (const f of files) {
      // "Drum one-shots/Kick.wav" → subfolder; every part is cleaned, so no path can escape `dir`
      const parts = String(f.fileName).split('/').map((p) => (/^\.*$/.test(p.trim()) ? '_' : safeName(p)));
      const target = path.join(dir, ...parts);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, Buffer.from(f.data));
    }
    shell.openPath(dir);
    return { ok: true, folder: dir, count: files.length };
  } catch (err) {
    return { ok: false, detail: err.message };
  }
});

// Let audio start without a click (Tone.start still runs on the first click).
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  if (job) job.child.kill();
  app.quit();
});
