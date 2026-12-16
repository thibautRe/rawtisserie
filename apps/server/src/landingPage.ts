/**
 * The landing page, served without waiting on the API: a signed-out visit to `/` (no
 * session cookie, no search) on an instance that shows the landing page gets the app's
 * page marked `data-landing`, in the system's colour mode from the start. The app then
 * shows the landing page at once, instead of a spinner until it has asked the API who
 * the visitor is (`pages/HomePage.tsx`).
 */
// Nothing of the server's imported here: the web app's landing check uses it too.

/** The app's page (`index.html`, dark), as the landing page starts. */
export function landingHtml(index: string): string {
  const html = '<html lang="en" class="dark" style="color-scheme: dark">';
  if (!index.includes(html)) throw new Error('index.html: its <html> element changed, update landingHtml');
  // As `useDocumentLook(useEntryLook())` will set it, before anything is drawn: the entry
  // pages' look in the device's mode (its setting, else the system's): `dark deep` or `light paper`.
  const look =
    "<script>(function(){var a=null;try{a=localStorage.getItem('appearance')}catch(e){}var l=a==='light'||a==='dark'?a:matchMedia('(prefers-color-scheme: light)').matches?'light':'dark',h=document.documentElement;h.classList.add(l,l==='dark'?'deep':'paper');h.style.colorScheme=l})()</script>";
  return index.replace(html, '<html lang="en" data-landing>').replace('<head>', `<head>\n    ${look}`);
}

/** Whether a request for the app's page is a signed-out visit to the landing page. */
export const isLandingVisit = (url: string, hasSession: boolean, landingPage: boolean) =>
  landingPage && url === '/' && !hasSession;

/**
 * Whether a request no route took gets the app's page: a GET or a HEAD (link checkers,
 * uptime monitors: the same answer without its body), outside the API and the assets.
 */
export const isPageRequest = (method: string, url: string) =>
  (method === 'GET' || method === 'HEAD') && !url.startsWith('/api/') && !url.startsWith('/assets/');
