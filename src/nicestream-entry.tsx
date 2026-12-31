import React from 'react';
import { createRoot } from 'react-dom/client';
import NiceStreamApp from './nicestream/NiceStreamApp';
import './nicestream/index.css';

const root = document.getElementById('root');
if (!root) throw new Error('Nice Stream root element is missing');
createRoot(root).render(<React.StrictMode><NiceStreamApp /></React.StrictMode>);
