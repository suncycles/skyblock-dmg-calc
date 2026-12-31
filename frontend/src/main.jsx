import './lib/storageShim';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import './index.css';
import { applyLowPerformance, initialLowPerformance } from './lib/lowPerformance';

// Before the first render, so nothing animates on load in low performance mode.
applyLowPerformance(initialLowPerformance());

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
