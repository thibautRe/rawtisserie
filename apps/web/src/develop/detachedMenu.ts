/**
 * A menu opened from another one (the developer's header menu on phones, roadmap 10.2),
 * without a trigger of its own: placed under `anchor`. Submenus would open beside their
 * menu, which a phone has no room for.
 */
export interface DetachedMenu {
  open: boolean;
  onClose: () => void;
  /** What it opens under (its right edge with the anchor's). */
  anchor: () => DOMRect | null;
}

export const detachedPositioning = (menu: DetachedMenu) => ({
  placement: 'bottom-end' as const,
  getAnchorRect: () => menu.anchor(),
});
