/**
 * The showcase's photos (`SHOWCASE` in `handoff.ts`): each one's version in
 * rawtisserie.com's library, in the share. Apart from `samples.ts`, which imports the
 * files, so that `scripts/landing-befores.ts` reads it in Node too.
 */
export const VERSIONS = {
  stockholm: '052225a6-9c60-41ce-b8ed-09a44b2c2e06',
  brooklyn: 'c9c8f896-a798-46cc-ab6f-fb0c3be819a4',
  cappadocia: 'abba21c9-e08e-4664-b0d5-0429451609bb',
  florence: '7c2d803f-4dc3-471a-b48d-0d48a0eecefe',
  beach: 'cc81950e-0d69-427b-9ed7-003818a3c201',
  camogli: '4cde99fc-bae8-4d31-b24d-707e674bbf13',
  carousel: '41c7773a-2252-4187-97a2-5080c08e98f8',
  bergamo: '2dec4055-2b91-4c08-bc46-256f5e8945b9',
  gate: '3f17f1bb-8815-4de1-aa19-190d76b45a1f',
} as const;

export type ShowcaseId = keyof typeof VERSIONS;
