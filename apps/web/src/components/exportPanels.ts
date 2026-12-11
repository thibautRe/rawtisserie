/**
 * The export panels, for modal drawers to leave usable (`persistentElements`): a modal
 * sets `pointer-events: none` on the body, so taps on them went to the drawer below.
 */
export const exportPanels = () => document.querySelector('[data-export-panels]');
