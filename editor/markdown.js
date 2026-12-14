import { markdown, markdownLanguage } from '@codemirror/lang-markdown';

// Ayraç yazarken önceki paragrafın tümü başlığa (ve kalına) dönüşmesin.
export const noteMarkdown = (options = {}) => markdown({
  ...options,
  base: markdownLanguage,
  extensions: [{ remove: ['SetextHeading'] }],
});
