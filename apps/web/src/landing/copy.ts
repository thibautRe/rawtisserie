/**
 * The landing page's headline, which its title repeats: in `index.html` too, as link
 * previews and search engines read it (the landing check compares them).
 */
export const HEADLINE = { lead: 'Tools for photographers', accent: 'with better things to do.' } as const;

/** The landing page's title (the headline, without its full stop). */
export const LANDING_TITLE = `RAWtisserie — ${HEADLINE.lead} ${HEADLINE.accent.replace(/\.$/, '')}`;

/** The app's title everywhere else. */
export const APP_TITLE = 'RAWtisserie';

/**
 * Where to ask for an account while the library is by invitation only (a Google form):
 * rawtisserie.com's, so shown only with its landing page (`AuthConfig.landingPage`).
 */
export const INVITATION_FORM = 'https://forms.gle/9QYkryvZgP6NBGjW7';
