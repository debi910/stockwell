import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App';
import { Phone } from './Phone';
import { ApiError } from './api';

// A screen still loading when its login ends (switched off, or a new password set elsewhere) has nothing to show:
// the login box comes up over it (api.ts), so the refusal is not an error of the page.
window.addEventListener('unhandledrejection', (e) => { if (e.reason instanceof ApiError && e.reason.status === 401) e.preventDefault(); });

// /m is the Owner's page for a phone; everything else is Stockwell itself.
const phone = /^\/m\/?$/.test(location.pathname);
createRoot(document.getElementById('root')!).render(phone ? <Phone /> : <App />);
