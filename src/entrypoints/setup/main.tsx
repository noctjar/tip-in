import { render } from 'preact';
import '@/ui/base.css';
import './setup.css';
import { Setup } from './Setup';

const root = document.getElementById('app');
if (root) render(<Setup />, root);
