import { contextBridge, ipcRenderer } from 'electron';

import type { ShellBridge, ShellState } from '../shared/shell.ts';

const bridge: ShellBridge = {
  onState: (show) => {
    ipcRenderer.on('shell:state', (_event, state: ShellState) => {
      show(state);
    });
    ipcRenderer.send('shell:ready');
  },
  act: (action) => {
    ipcRenderer.send('shell:act', action);
  },
};

contextBridge.exposeInMainWorld('shell', bridge);
