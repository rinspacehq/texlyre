// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { Schema } from '@milkdown/kit/prose/model';
import { EditorState, NodeSelection, TextSelection } from '@milkdown/kit/prose/state';
import { quiverInsertionTransaction } from '../../extras/viewers/milkdown/QuiverProjectInsertion.ts';

const schema = new Schema({ nodes: {
  doc: { content: 'block+' },
  text: { group: 'inline' },
  heading: { content: 'inline*', group: 'block', attrs: { level: { default: 1 } } },
  paragraph: { content: 'inline*', group: 'block' },
  image: { inline: true, group: 'inline', attrs: { src: {}, alt: { default: '' }, title: { default: '' } } },
  bullet_list: { content: 'list_item+', group: 'block' },
  list_item: { content: 'paragraph block*' },
} });
const p = text => schema.nodes.paragraph.create(null, schema.text(text));
const heading = schema.nodes.heading.create({ level: 1 }, schema.text('Authored title'));
const source = 'assets/quiver/diagram.svg';
function insert(doc, selection) {
  const state = EditorState.create({ doc, selection });
  const next = state.apply(quiverInsertionTransaction(state, source));
  next.doc.check();
  assert.equal(next.selection.empty, true);
  return next.doc;
}
function checkImage(node) {
  assert.equal(node.type.name, 'paragraph');
  assert.equal(node.childCount, 1);
  assert.equal(node.firstChild.type.name, 'image');
  assert.deepEqual({ ...node.firstChild.attrs }, { src: source, alt: 'Quiver', title: '' });
}
for (const offset of [1, 5, heading.nodeSize - 1]) test(`diagram after heading at cursor ${offset} preserves the complete title`, () => {
  const doc = schema.nodes.doc.create(null, [heading, p('Body remains intact')]);
  const next = insert(doc, TextSelection.create(doc, offset));
  assert.equal(next.childCount, 3);
  assert.equal(next.firstChild.eq(heading), true);
  checkImage(next.child(1));
  assert.equal(next.lastChild.textContent, 'Body remains intact');
  assert.equal(doc.childCount, 2);
});
test('diagram insertion inside a body paragraph preserves all text and adds a separate block', () => {
  const body = p('Do not split or lose this paragraph');
  const doc = schema.nodes.doc.create(null, [heading, body]);
  const next = insert(doc, TextSelection.create(doc, heading.nodeSize + 5));
  assert.equal(next.child(1).eq(body), true);
  checkImage(next.lastChild);
});
test('diagram after a selected heading never produces an empty heading', () => {
  const doc = schema.nodes.doc.create(null, [heading, p('Body')]);
  const next = insert(doc, NodeSelection.create(doc, 0));
  assert.equal(next.firstChild.eq(heading), true);
  checkImage(next.child(1));
});
test('diagram inside a list item stays in that item and preserves its text', () => {
  const list = schema.nodes.bullet_list.create(null, schema.nodes.list_item.create(null, p('List item')));
  const doc = schema.nodes.doc.create(null, list);
  const next = insert(doc, TextSelection.create(doc, 4));
  assert.equal(next.childCount, 1);
  const item = next.firstChild.firstChild;
  assert.equal(item.childCount, 2);
  assert.equal(item.firstChild.textContent, 'List item');
  checkImage(item.lastChild);
});
