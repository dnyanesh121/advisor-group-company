import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { apiCspPlugin } from './config/apiCsp.js'
import { siteOriginPlugin } from './config/siteOrigin.js'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), apiCspPlugin(), siteOriginPlugin()],
})
