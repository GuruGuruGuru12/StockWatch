import { defineTheme } from "@astryxdesign/core/theme";

// Mismos colores que :root en styles.css. Ocre para precios y acciones; rojo solo para avisos.
const fijo = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => ["--color-" + k, [v, v]]));
export const colorModes = ["dark"];
export const temaHighMarket = defineTheme({
  name: "high-market",
  typography: {
    scale: { base: 15, ratio: 1.15 },
    body: { family: "Poppins", fallbacks: "system-ui, sans-serif" },
    heading: { family: "Poppins", fallbacks: "system-ui, sans-serif" },
  },
  tokens: { "--size-element-md": "40px", "--size-element-sm": "36px", ...fijo({  // botones cómodos para el dedo
    "accent": "#dda15e", "on-accent": "#1a1408", "accent-muted": "#dda15e33", "text-accent": "#dda15e", "icon-accent": "#dda15e",
    "background-body": "#0b0b0c", "background-surface": "#161618", "background-card": "#161618", "background-popover": "#212124",
    "background-muted": "#212124", "neutral": "#2f2f34",
    "text-primary": "#f6ecd9", "text-secondary": "#b8b4ab", "icon-primary": "#f6ecd9", "icon-secondary": "#b8b4ab",
    "border": "#3b3b40", "border-emphasized": "#3b3b40", "border-control": "#77747a",
    "success": "#1f4a30", "on-success": "#a9e8c0",
    "error": "#c8402f", "on-error": "#ffffff", "error-muted": "#5a2a22", "on-error-muted": "#ffd9cc", "text-error": "#f0a59b",
  }) },
});
