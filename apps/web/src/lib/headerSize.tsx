/**
 * The size of the controls in a page's header (the library's, the developer's): big
 * enough for a finger on phones, small beside the rest of the UI.
 */
export const HEADER_SIZE = { base: 'sm', md: 'xs' } as const;

/**
 * A header button's text, after its icon: the developer's header leaves it out on phones
 * (`HIDE_HEADER_LABELS`), where the icon and the title have to do.
 */
export function HeaderLabel({ children }: { children: React.ReactNode }) {
  return <span data-header-label="">{children}</span>;
}

/** Hides the `HeaderLabel`s under it. */
export const HIDE_HEADER_LABELS = { '& [data-header-label]': { display: 'none' } } as const;
