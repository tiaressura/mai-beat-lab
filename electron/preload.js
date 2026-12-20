// Preload bridge: the only things the renderer may ask the main process to do.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bard', {
  version: '0.1.0',

  /** Download beat: pick a folder, then save rendered WAVs into a new subfolder there. */
  beat: {
    /** → chosen folder path, or null if cancelled (last folder is remembered) */
    chooseFolder: () => ipcRenderer.invoke('beat:chooseFolder'),
    /** files: [{ fileName, data: ArrayBuffer }] → { ok, folder?, count?, detail? } */
    saveFiles: (folder, folderName, files) => ipcRenderer.invoke('beat:saveFiles', { folder, folderName, files }),
    /** one file at a time (for big renders): startSave → writeFile × n → finishSave */
    startSave: (folder, folderName) => ipcRenderer.invoke('beat:startSave', { folder, folderName }),
    writeFile: (dir, fileName, data) => ipcRenderer.invoke('beat:writeFile', { dir, fileName, data }),
    finishSave: (dir, open = true) => ipcRenderer.invoke('beat:finishSave', { dir, open }),
  },

  /** Piano mode: separate a recording into voice + piano (Demucs, offline). */
  separator: {
    /** → { ready: boolean, reason: null|'missing-folder'|'not-installed'|'setup-incomplete' } */
    status: () => ipcRenderer.invoke('separator:status'),
    /** wav: ArrayBuffer (44.1 kHz WAV) → { ok, vocals?: Uint8Array, accompaniment?: Uint8Array, reason?, detail? } */
    run: (wav) => ipcRenderer.invoke('separator:run', { wav }),
    cancel: () => ipcRenderer.invoke('separator:cancel'),
    /** cb({ stage, value }) — value 0–1 while separating; returns an unsubscribe function */
    onProgress: (cb) => {
      const handler = (_e, msg) => cb(msg);
      ipcRenderer.on('separator:progress', handler);
      return () => ipcRenderer.removeListener('separator:progress', handler);
    },
  },
});
