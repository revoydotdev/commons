import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
// Neutral --ph-* design tokens load before the component styles.
import './styles/tokens.css';
import './styles/app.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('Commons portal root element #root is missing.');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
