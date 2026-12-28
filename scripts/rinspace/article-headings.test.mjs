// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { Schema } from '@milkdown/kit/prose/model';
import { EditorState } from '@milkdown/kit/prose/state';
import { articleVisualHeadings } from '../../extras/viewers/milkdown/authorHeadings.ts';

test('pasted headings are limited without rewriting other headings in an article', async () => {
  const schema = new Schema({ nodes: {
    doc: { content: 'block+' },
    text: { group: 'inline' },
    heading: { content: 'inline*', group: 'block', attrs: { level: { default: 1 } } },
    paragraph: { content: 'inline*', group: 'block' },
  } });
  let plugins = [];
  const remove = await articleVisualHeadings({
    wait: async () => {},
    update: (_, update) => { plugins = update(plugins); },
  })();
  const heading = level => schema.nodes.heading.create({ level }, schema.text('Section'));
  const state = EditorState.create({ doc: schema.nodes.doc.create(null, heading(1)), plugins });
  const next = state.apply(state.tr.insert(state.doc.content.size, [1, 2, 3, 4, 5, 6].map(heading)));
  const levels = [];
  next.doc.forEach(node => levels.push(node.attrs.level));
  assert.deepEqual(levels, [1, 2, 2, 3, 3, 3, 3]);
  remove();
  assert.deepEqual(plugins, []);
});
