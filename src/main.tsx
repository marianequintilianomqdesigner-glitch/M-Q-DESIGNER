import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';
import { bootstrapSupabaseClient } from './lib/supabase.ts';

// Registra o Service Worker do PWA para instalação nativa em iOS e Android
registerSW({ immediate: true });

const container = document.getElementById('root')!;
const root = createRoot(container);

// Carrega a configuração pública do Supabase no servidor antes de montar a
// interface, garantindo login/cadastro mesmo sem VITE_SUPABASE_* no build.
void bootstrapSupabaseClient()
  .catch(() => null)
  .finally(() => {
    root.render(<App />);
  });
