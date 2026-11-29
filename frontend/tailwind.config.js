/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: Object.fromEntries([
        'bg', 'surface', 'raised', 'text', 'text-muted', 'accent', 'on-accent', 'accent-hover',
        'focus', 'action-solid', 'action-solid-hover', 'danger-solid', 'on-solid', 'success',
        'warning', 'danger', 'line', 'control-boundary', 'disabled-text', 'progress-track',
        'track-outline', 'selected-bg'
      ].map(name => [name, `rgb(var(--${name}) / <alpha-value>)`])),
      borderRadius: { control: '8px', panel: '12px', media: '16px' },
      fontSize: {
        body: ['1rem', '1.5'],
        metadata: ['0.875rem', '1.5'],
        section: ['1.5rem', '1.25'],
        page: ['clamp(2.25rem, 4vw, 3rem)', '1.2'],
        hero: ['clamp(2.75rem, 5vw, 3.75rem)', '1.2']
      }
    }
  },
  plugins: []
};
