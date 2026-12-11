import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/app.css';
import { holdWakeLockDuringCalls, initDesktop } from './lib/desktop';
import { initPwa } from './lib/pwa';

initDesktop();
initPwa();
holdWakeLockDuringCalls();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
