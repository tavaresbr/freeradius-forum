/** @type {import('tailwindcss').Config} */
export default {
  // dark: segue o botao de tema do painel (data-theme), nao o tema do sistema operacional
  darkMode: ['selector', '[data-theme="escuro"]'],
  content: [
    "./index.html",
    "./src/**/*.{js,jsx,ts,tsx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Inter Variable"', 'Inter', 'system-ui', 'sans-serif'],
        display: ['"Inter Variable"', 'Inter', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono Variable"', '"JetBrains Mono"', 'ui-monospace', 'monospace'],
      },
      borderRadius: { painel: '18px', controle: '10px' },
      colors: {
        tinta: { DEFAULT: '#0F2533', 2: '#3C5565', mute: '#7A8E9B' },
        nevoa: { DEFAULT: '#EDF2F5', linha: '#D9E2E8' },
        aovivo: { DEFAULT: '#00A28F', bg: '#DDF5F1', texto: '#006B5E' },
        sinal: { DEFAULT: '#0B6BFF', bg: '#E4EEFF', texto: '#0845A8' },
        ambar: { DEFAULT: '#FF8A1F', bg: '#FFEBD6', texto: '#8A4300' },
        alerta: { DEFAULT: '#D9423B', bg: '#FCE3E1', texto: '#8F1F1A' },
        apex: {
          50: "#f0f9ff", 100: "#e0f2fe", 200: "#bae6fd", 400: "#38bdf8",
          500: "#0ea5e9", 600: "#0284c7", 700: "#0369a1", 900: "#0c4a6e",
        },
      },
    },
  },
  plugins: [],
};

