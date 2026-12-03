/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,html}'],
  darkMode: ['class', '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        surface: {
          DEFAULT: 'var(--bg-card)',
          raised: 'var(--bg-raised)',
          main: 'var(--bg-main)',
          sidebar: 'var(--bg-sidebar)',
          elevated: 'var(--bg-elevated)',
        },
        border: {
          DEFAULT: 'var(--border-default)',
          strong: 'var(--border-strong)',
        },
        ink: {
          DEFAULT: 'var(--text-primary)',
          secondary: 'var(--text-secondary)',
          muted: 'var(--text-muted)',
        },
        accent: {
          DEFAULT: 'var(--accent)',
          hover: 'var(--accent-hover)',
          soft: 'var(--accent-soft)',
          ink: 'var(--accent-ink)',
        },
        success: {
          DEFAULT: '#16A34A',
          hover: '#15803D',
          soft: 'var(--success-soft)',
        },
        danger: {
          DEFAULT: '#DC2626',
          hover: '#B91C1C',
          soft: 'var(--danger-soft)',
        },
        warning: {
          DEFAULT: '#F59E0B',
          hover: '#D97706',
          soft: 'var(--warning-soft)',
        },
        info: {
          DEFAULT: '#3B82F6',
          hover: '#2563EB',
          soft: 'var(--info-soft)',
        },
      },
      fontFamily: {
        display: ['Manrope', 'system-ui', 'sans-serif'],
        sans: ['Inter', 'system-ui', 'sans-serif'],
      },
      transitionTimingFunction: {
        ubuntu: 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
      boxShadow: {
        card: 'var(--shadow-card)',
        'card-hover': 'var(--shadow-card-hover)',
        modal: 'var(--shadow-modal)',
      },
    },
  },
  plugins: [],
};
