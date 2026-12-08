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
  // As `useDocumentLook(useSystemLook())` will set it, before anything is drawn.
  const look =
    "<script>(function(){var l=matchMedia('(prefers-color-scheme: light)').matches?'light':'dark',h=document.documentElement;h.classList.add(l);h.style.colorScheme=l})()</script>";
  return index.replace(html, '<html lang="en" data-landing>').replace('<head>', `<head>\n    ${look}`);
}

/** Whether a request for the app's page is a signed-out visit to the landing page. */
export const isLandingVisit = (url: string, hasSession: boolean, landingPage: boolean) =>
  landingPage && url === '/' && !hasSession;
