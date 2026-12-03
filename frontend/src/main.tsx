import React from 'react';
import ReactDOM from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { createAppBrowserRouter } from './app/AppRouter';
import './styles.css';

// The data router provides useBlocker for unsaved admin forms, including Back/Forward navigation.
const router = createAppBrowserRouter();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <RouterProvider router={router} />
  </React.StrictMode>
);
