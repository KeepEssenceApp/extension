/* What the options page says about how to save.

   With a keyboard shortcut the sentence names it. Without one (the browser did not give the key, for example
   because another extension holds it) the sentence does not mention a shortcut at all, and a small line below
   says where to set one (extension#24). */

export interface HowLines {
  /** the sentence at the top of the options page */
  lead: string;
  /** the small line under it; null when a shortcut is set */
  hint: string | null;
}

export function howLines(shortcut: string | undefined, t: (name: string, sub?: string) => string): HowLines {
  return shortcut ? { lead: t('opt_how', shortcut), hint: null } : { lead: t('opt_how_nokey'), hint: t('opt_how_nokey_hint') };
}
