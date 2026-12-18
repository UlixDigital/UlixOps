/**
 * Spread onto inputs that aren't login fields: keeps 1Password, LastPass and Bitwarden from
 * adding their icons (LastPass's injected element also breaks React hydration in dev).
 */
export const NO_PASSWORD_MANAGER = {
  "data-1p-ignore": true,
  "data-lpignore": "true",
  "data-bwignore": true,
  "data-form-type": "other",
} as const;
