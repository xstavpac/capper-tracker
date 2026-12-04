"use client";

import { createContext, useContext } from "react";
import type { Theme } from "@prisma/client";

// The theme context on its own, apart from ThemeProvider (theme-provider.tsx), which imports a server action:
// components that only read the theme (the team profile modal) stay loadable by the plain-Node tests.
export type ThemeContextValue = {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  isSaving: boolean;
  // The site typeface's class (themed-page.tsx SITE_FONT), handed in by the (app) layout.
  portalFontClass: string;
};

export const ThemeContext = createContext<ThemeContextValue | null>(null);

// For UI portalled to <body> (outside ThemeProvider's wrapper, so outside `.dark` and the page's typeface): the
// classes to put back on its own root - `dark` when the theme is dark, and the site font. Empty outside a
// ThemeProvider (marketing/auth pages are light only).
export function usePortalThemeClass(): string {
  const ctx = useContext(ThemeContext);
  if (!ctx) return "";
  return (ctx.theme === "DARK" ? "dark " : "") + ctx.portalFontClass;
}
