/**
 * Who runs rawtisserie.com, as the terms and the privacy policy name them ({{name}},
 * {{country}}, {{email}} in `terms.md` and `privacy.md`), and when they last changed
 * ({{updated}}: change it with them).
 */
export const OPERATOR = {
  name: 'Thibaut Remy',
  country: 'Switzerland',
  email: 'thibaut@thibaut.re',
} as const;

export const LEGAL_UPDATED = '12 December 2026';

/** `text` with the operator's details in place of its {{placeholders}}. */
export const withOperator = (text: string) =>
  text.replace(/\{\{(name|country|email|updated)\}\}/g, (_, key: keyof typeof OPERATOR | 'updated') =>
    key === 'updated' ? LEGAL_UPDATED : OPERATOR[key],
  );
