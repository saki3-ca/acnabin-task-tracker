import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/index.css'
import './styles/mobile.css'
import App from './App.tsx'
import { startMobileTableLabels } from './lib/mobileTableLabels'

startMobileTableLabels()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
