import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { bookingApi, mockServer } from './mocks/browser.ts';
import './style.css';

const root = document.getElementById('root');
if (!root) throw new Error('Application root not found');
createRoot(root).render(
  <StrictMode>
    <App api={bookingApi} arm={mockServer.arm} />
  </StrictMode>,
);
