import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { syntaxTree, ensureSyntaxTree } from '@codemirror/language';
import { noteMarkdown } from '../editor/markdown.js';

test('ayraç yazmak çevredeki metni başlığa veya kalına dönüştürmez', () => {
  const before = "#### Prefill - Input'u işleme\n---\nDüz açıklama.\n\n**Compute-bound** ağırlıklı.\nPerformans metriği **TTFT**.\n\n#### Decode - Output'u üretme\n";
  for (const prefix of [before, 'Birinci satır\nikinci satır\n']) {
    let state = EditorState.create({ doc: prefix, extensions: [noteMarkdown()] });
    for (const char of '---\nDevam eden düz metin') {
      state = state.update({ changes: { from: state.doc.length, insert: char } }).state;
      ensureSyntaxTree(state, state.doc.length, 1000);
    }
    const headings = [], strong = [], rules = [];
    syntaxTree(state).iterate({ enter(node) {
      if (/Heading/.test(node.name)) headings.push(state.sliceDoc(node.from, node.to));
      if (node.name === 'StrongEmphasis') strong.push(state.sliceDoc(node.from, node.to));
      if (node.name === 'HorizontalRule') rules.push(state.sliceDoc(node.from, node.to));
      assert.ok(!node.name.startsWith('SetextHeading'));
    } });
    assert.deepEqual(headings, prefix === before ? ["#### Prefill - Input'u işleme", "#### Decode - Output'u üretme"] : []);
    assert.deepEqual(strong, prefix === before ? ['**Compute-bound**', '**TTFT**'] : []);
    assert.equal(rules.length, prefix === before ? 2 : 1);
  }
});
