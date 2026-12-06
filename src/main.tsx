import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

// Registra o Service Worker do PWA para instalação nativa em iOS e Android
registerSW({ immediate: true });

createRoot(document.getElementById('root')!).render(<App />);
