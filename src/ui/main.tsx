import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App';
import { Phone } from './Phone';

// /m is the Owner's page for a phone; everything else is Stockwell itself.
const phone = /^\/m\/?$/.test(location.pathname);
createRoot(document.getElementById('root')!).render(phone ? <Phone /> : <App />);
